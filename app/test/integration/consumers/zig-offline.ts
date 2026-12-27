import type { VerifiedWorkbenchPackage } from "../../../src/core/artifacts/package-verify.js";
import { findSelectedTool } from "../../../src/core/toolchains/tool-execution.js";
import type { ConsumerCache } from "./consumer-environment.js";
import { type ConsumerCommands, consumerCommandDiagnostics } from "./consumer-integration-runner.js";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdirSync, createReadStream } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";
import { createZigVerifier } from "../../../src/core/toolchains/acquisition/zig-signature.js";
import { assetFor } from "../../../src/core/toolchains/native/native-assets.js";
import { toolDownloadPath } from "../../../src/core/toolchains/tool-downloads.js";
import { required } from "../../../src/core/runtime/invariants.js";

type Invoke = (label: string, args: string[], cwd: string, expectedFailure?: boolean) => Promise<string>;

// A real installation supplies the large signed fixture without adding a binary to Git.
async function verifyZigArchive(distribution: string, application: string, cache: string) {
  const version = required(
    /^zig\s+(\S+)/m.exec(readFileSync(join(application, ".tool-versions"), "utf8"))?.[1],
    "Zig starter pin",
  );
  const asset = required(
    assetFor(distribution, { name: "zig", version, source: ".tool-versions" }),
    "Zig native distribution",
  );
  const proof = required(asset.minisign, "Zig publisher proof");
  const verifier = createZigVerifier(proof);
  for await (const chunk of createReadStream(toolDownloadPath(asset, cache))) verifier.update(chunk as Buffer);
  verifier.verify();
}

async function archive(files: Record<string, string>) {
  const pack = tar.pack();
  const bytes = buffer(pack);
  for (const [name, contents] of Object.entries(files)) pack.entry({ name: "package/" + name }, contents);
  pack.finalize();
  return gzipSync(await bytes);
}

// The graph is separate from the dependency-free starter. Let the selected compiler
// calculate package identities, then close the only source before the offline build.
async function qualifyZigGraph(root: string, starter: string, invoke: Invoke) {
  const sources = new Map<string, Buffer>();
  const requests = new Set<string>();
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    const source = sources.get(path);
    if (!source) {
      res.writeHead(404).end();
      return;
    }
    requests.add(path);
    res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": source.length }).end(source);
  });
  const manifest = readFileSync(join(starter, "build.zig.zon"), "utf8");
  const project = join(root, "offline graph");
  const child = join(project, "local");
  mkdirSync(child, { recursive: true });
  const zon = (deps: string) =>
    manifest.replace(".dependencies = .{}", ".dependencies = .{" + deps + "}").replace('"src",', '"marker",');
  const build = (body: string) => 'const std = @import("std");\npub fn build(b: *std.Build) void { ' + body + " }\n";
  const file = join(child, "build.zig.zon");
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const dependency = async (name: string, files: Record<string, string>, lazy = false) => {
      const route = "/" + name + ".tar.gz";
      sources.set(route, await archive(files));
      const url = "http://127.0.0.1:" + String(address.port) + route;
      const hash = (await invoke(name, ["fetch", url], root)).trim();
      assert.match(hash, /^[a-zA-Z0-9_.+-]+$/);
      return "." + name + ' = .{ .url = "' + url + '", .hash = "' + hash + '"' + (lazy ? ", .lazy = true" : "") + " }";
    };
    const leaf = await dependency("leaf", { marker: "retained transitive package" });
    const middle = await dependency("middle", {
      "build.zig.zon": zon(leaf),
      "build.zig": build("_ = b;"),
      marker: "middle",
    });
    const lazy = await dependency("lazy", { marker: "lazy package" }, true);
    writeFileSync(join(project, "build.zig.zon"), zon('.local = .{.path="local"}'));
    writeFileSync(
      join(project, "build.zig"),
      build('_ = b.dependency("local", .{}); b.installFile("marker","root-marker");'),
    );
    writeFileSync(join(project, "marker"), "root");
    writeFileSync(file, zon(middle + "," + lazy));
    writeFileSync(join(child, "build.zig"), build('_ = b.dependency("middle",.{}); _ = b.lazyDependency("lazy",.{});'));
    writeFileSync(join(child, "marker"), "child");
    requests.clear();
    await invoke("prepare", ["prepare"], project);
    assert.deepEqual([...requests].sort(), [...sources.keys()].sort());
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
      server.closeAllConnections();
    });
  }
  await invoke("reuse", ["prepare"], project);
  await invoke("offline", ["build"], project);
  assert.equal(readFileSync(join(root, "build", "zig-out", "root-marker"), "utf8"), "root");
  const original = readFileSync(file);
  writeFileSync(file, "invalid");
  try {
    assert.match(await invoke("changed", ["build"], project, true), /verified Zig packages/i);
  } finally {
    writeFileSync(file, original);
  }
  await invoke("restored", ["build"], project);
}

export async function qualifyInstalledZig(
  installed: VerifiedWorkbenchPackage,
  project: string,
  application: string,
  cache: ConsumerCache,
  commands: ConsumerCommands,
  env: NodeJS.ProcessEnv,
) {
  const source = join(project, application);
  if (!cache.preparedToolchain) await verifyZigArchive(installed.directory, source, cache.tools);
  const home = join(installed.temporary, "zig-qualification");
  const launcher = [process.execPath, installed.launcher];
  // Select exactly the same compiler as the installed starter, including in prepared images.
  const selectedPath = await commands.capture(
    "zig-selected-path",
    [
      ...launcher,
      "shell",
      "--path",
      application,
      "--environment",
      "native",
      "--",
      process.execPath,
      "-p",
      "process.env.PATH",
    ],
    project,
    env,
  );
  const environment = {
    ...env,
    WORKBENCH_PROJECT_ROOT: project,
    WORKBENCH_BUILD_DIR: join(home, "build"),
    WORKBENCH_PACKAGE_DEPENDENCIES_DIR: join(home, "packages"),
    PATH: selectedPath.trim(),
  };
  const compiler = required(findSelectedTool("zig", environment), "Installed starter compiler");
  mkdirSync(environment.WORKBENCH_BUILD_DIR, { recursive: true });
  await qualifyZigGraph(home, source, async (label, args, cwd, failure = false) => {
    const name = "zig-graph-" + label;
    if (args[0] === "fetch")
      return commands.capture(name, [compiler, ...args], source, {
        ...environment,
        ZIG_GLOBAL_CACHE_DIR: join(home, "hash-cache"),
        ZIG_LOCAL_CACHE_DIR: join(home, "local-cache"),
      });
    const result = await commands.run(name, [...launcher, "zig-build-exec", ...args], cwd, environment, failure);
    return consumerCommandDiagnostics(result).stderr;
  });
}
