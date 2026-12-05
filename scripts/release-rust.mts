import { acquireCommand } from "../app/src/core/toolchains/acquisition/network-command.mts";
import { homedir } from "node:os";
import { readAcquiredCIImage } from "../app/src/core/execution/ci/support/ci-image-contract.mjs";
import { capturedText, record, string, isRecord, isStringArray } from "../app/src/core/runtime/values.mjs";

import { runOwnedChild, captureOwnedChild, processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { describeError, settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { cpuBudget } from "../app/src/core/execution/checks/cpu-budget.mjs";
import { rustDoctestSelection } from "./rust-doctests.mjs";

const { values } = parseArgs({ options: { target: { type: "string" }, "image-profile": { type: "string" } } });
const root = process.cwd();
const output = resolve(process.env.WORKBENCH_RELEASE_OUTPUT ?? process.env.WORKBENCH_DIST_DIR ?? "dist");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  CARGO_BUILD_JOBS: String(cpuBudget()),
  RUST_TEST_THREADS: String(cpuBudget()),
};
const cancellation = processCancellation();
async function run(command: string, args: string[], capture = false) {
  const options = {
    cwd: root,
    env,
    signal: cancellation.signal,
    // Cargo has joined its tests when it exits. MSVC's vctip can otherwise keep the Windows job alive for 15 minutes.
    stopDescendantsOnExit: process.platform === "win32" && command === "cargo" && args[0] === "test",
  };
  if (capture) {
    const result = await captureOwnedChild(command, args, options, 16 * 1024 * 1024);
    if (result.stderr) process.stderr.write(result.stderr);
    const failure = processFailure(`Rust release: ${command} ${args[0] ?? ""}`, result, result);
    if (failure) throw failure;
    return capturedText(result.stdout);
  }
  const result = await runOwnedChild(command, args, options);
  const failure = processFailure(`Rust release: ${command} ${args[0] ?? ""}`, result);
  if (failure) throw failure;
  return "";
}

// Keep diagnostics separate from Cargo's machine-readable build events.
async function timed<T>(phase: string, operation: () => T | Promise<T>): Promise<T> {
  console.error(`Rust release: starting ${phase}`);
  const start = performance.now();
  let outcome = "failed";
  try {
    const result = await operation();
    outcome = "finished";
    return result;
  } finally {
    const seconds = ((performance.now() - start) / 1000).toFixed(1);
    console.error(`Rust release: ${outcome} ${phase} (${seconds}s)`);
  }
}

let runner = "cargo";
let imageDirectory: string | undefined;
let failure: unknown;
try {
  const compiler = await timed("rustc probe", () => run("rustc", ["-vV"], true));
  const host = /^host: (.+)$/m.exec(compiler)?.[1];
  const compilerVersion = /^rustc (\d+\.\d+\.\d+)\b/.exec(compiler)?.[1];
  if (!host || !compilerVersion) throw new Error("Rust release: rustc did not report its version and host target");
  delete env.CARGO_BUILD_TARGET;
  const target = values.target ?? host;
  const toolchain = `+${compilerVersion}`;
  let recipe:
    { targets: Record<string, Record<string, unknown>>; cross_version: string; cross_revision: string } | undefined;
  if (values.target) {
    const value = record(JSON.parse(readFileSync(join(root, "release-musl.json"), "utf8")), "Invalid musl recipe");
    recipe = {
      targets: Object.fromEntries(
        Object.entries(record(value.targets, "Missing musl targets")).map(([key, target]) => [
          key,
          record(target, "Invalid musl target"),
        ]),
      ),
      cross_version: string(value.cross_version, "Missing cross version"),
      cross_revision: string(value.cross_revision, "Missing cross revision"),
    };
    const selected = recipe.targets[target];
    if (selected?.platform !== `${process.platform}-${process.arch}`)
      throw new Error(`Rust release: ${target} requires its native Linux architecture builder; no emulation`);
    if (process.env.WORKBENCH_SHELL_ENVIRONMENT && process.env.WORKBENCH_SHELL_ENVIRONMENT !== "native")
      throw new Error(
        "Rust release: musl profiles require the native builder; managed releases retain their own tool authority",
      );
    // Portable recipes must not inherit host-specific optimization or linker settings.
    const buildOptions = env.CROSS_BUILD_OPTS;
    for (const name of Object.keys(env))
      if (
        /^(?:RUSTFLAGS|CARGO_ENCODED_RUSTFLAGS|CARGO_BUILD_RUSTFLAGS|CARGO_TARGET_.*_(?:LINKER|RUNNER|RUSTFLAGS)|CC|CXX|AR|CFLAGS|CXXFLAGS|LDFLAGS|CROSS_.*)$/.test(
          name,
        )
      )
        Reflect.deleteProperty(env, name);
    // Keep cross's explicit Docker build transport options (for example local host networking).
    if (buildOptions) env.CROSS_BUILD_OPTS = buildOptions;
    env.CROSS_CONTAINER_ENGINE = "docker";
    const enginePlatform = (
      await run("docker", ["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"], true)
    ).trim();
    if (enginePlatform !== `linux/${process.arch === "x64" ? "amd64" : "arm64"}`)
      throw new Error(`Rust release: Docker engine ${enginePlatform} requires emulation`);
    if (!/^[a-f0-9]{40}$/.test(recipe.cross_revision))
      throw new Error("Rust release: cross must pin a complete Git revision");
    const storage = env.WORKBENCH_DEPENDENCIES_DIR ?? env.CARGO_HOME ?? join(homedir(), ".cargo");
    const installation = join(storage, "cross", recipe.cross_revision);
    runner = join(installation, "bin", "cross");
    if (!existsSync(runner)) {
      await acquireCommand(
        "Acquire pinned cross driver",
        "cargo",
        [
          "install",
          "--git",
          "https://github.com/cross-rs/cross",
          "--rev",
          recipe.cross_revision,
          "--locked",
          "--root",
          installation,
          "--bin",
          "cross",
          "cross",
        ],
        { cwd: root, env, signal: cancellation.signal },
      );
    }
    const reported = /^cross (\S+)(?: \(([0-9a-f]{7,40}) [^)]+\))?/m.exec(
      await run(runner, [toolchain, "--version"], true),
    );
    const version = reported?.[1];
    if (version !== recipe.cross_version)
      throw new Error(`Rust release: expected cross ${recipe.cross_version}, found ${version ?? "unknown"}`);
    if (!reported?.[2] || !recipe.cross_revision.startsWith(reported[2]))
      throw new Error(
        `Rust release: expected cross revision ${recipe.cross_revision}, found ${reported?.[2] ?? "unknown"}`,
      );
    env.RUSTFLAGS = `-Ctarget-cpu=${process.arch === "x64" ? "x86-64" : "generic"} -Ctarget-feature=+crt-static`;
    if (values["image-profile"]) {
      mkdirSync(dirname(output), { recursive: true });
      imageDirectory = mkdtempSync(join(dirname(output), ".musl-image-"));
      const metadata = join(imageDirectory, "image.json");
      await run(process.execPath, [
        resolve(import.meta.dirname, "../bin/workbench.mjs"),
        "ci-image-acquire",
        values["image-profile"],
        "--output",
        metadata,
      ]);
      const image = readAcquiredCIImage(JSON.parse(readFileSync(metadata, "utf8")));
      if (image.platform !== `linux-${process.arch}` || image.profile !== values["image-profile"])
        throw new Error("Rust release: prepared image belongs to another platform or profile");
      await run("docker", ["run", "--rm", "--network=none", image.published, "musl-gcc", "--version"]);
      const configuration = join(imageDirectory, "Cross.toml");
      writeFileSync(
        configuration,
        `[build.env]\npassthrough = ["CARGO_BUILD_JOBS", "RUST_TEST_THREADS"]\n` +
          `[target.${target}]\nrunner = "native"\nimage.name = ${JSON.stringify(image.published)}\n` +
          `image.toolchain = [${JSON.stringify(host)}]\n`,
      );
      env.CROSS_CONFIG = configuration;
    }
  }
  const prefix = values.target ? [toolchain] : [];
  const build = resolve(process.env.CARGO_TARGET_DIR ?? join(process.env.WORKBENCH_BUILD_DIR ?? root, "target"));
  const selection = ["--release", "--locked", "--target", target, "--target-dir", build];
  await timed("workspace tests", () =>
    run(runner, [...prefix, "test", "--workspace", "--all-targets", "--no-fail-fast", ...selection]),
  );
  const doctests = await timed("Cargo metadata", rustDoctestSelection);
  if (doctests.length)
    await timed("doctests", () => run(runner, [...prefix, "test", "--doc", ...doctests, ...selection]));
  const messages = await timed("binary build", () =>
    run(
      runner,
      [...prefix, "build", "--workspace", "--bins", "--message-format=json-render-diagnostics", ...selection],
      true,
    ),
  );
  const binaries = new Set<string>();
  for (const line of messages.split("\n").filter(Boolean)) {
    if (!line.startsWith("{")) {
      console.log(line);
      continue;
    }
    const event = record(JSON.parse(line), "Invalid Rust build event");
    if (event.reason === "compiler-message" && isRecord(event.message) && typeof event.message.rendered === "string")
      process.stderr.write(event.message.rendered);
    if (
      event.reason === "compiler-artifact" &&
      isRecord(event.target) &&
      isStringArray(event.target.kind) &&
      event.target.kind.includes("bin") &&
      typeof event.executable === "string"
    )
      binaries.add(basename(event.executable));
  }
  if (!binaries.size) throw new Error("Rust release: no executable artifacts were produced");

  mkdirSync(dirname(output), { recursive: true });
  const staging = mkdtempSync(join(dirname(output), ".rust-release-"));
  try {
    for (const name of binaries) copyFileSync(join(build, target, "release", name), join(staging, name));
    if (existsSync(join(root, "LICENSE"))) copyFileSync(join(root, "LICENSE"), join(staging, "LICENSE"));
    writeFileSync(
      join(staging, "rust-release.json"),
      JSON.stringify(
        {
          target,
          binaries: [...binaries].sort(),
          ...(recipe
            ? { ...recipe.targets[target], cross_version: recipe.cross_version, cross_revision: recipe.cross_revision }
            : {}),
        },
        null,
        2,
      ) + "\n",
    );
    await timed("executable verification", () =>
      run(process.execPath, [join(root, "scripts/release-verify.mjs"), staging, root]),
    );
    mkdirSync(output, { recursive: true });
    // Verification finishes before any accepted file is replaced. Each replacement is an atomic rename.
    for (const name of readdirSync(staging)) renameSync(join(staging, name), join(output, name));
    console.log(`Prepared verified Rust release (${target}): ${output}`);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
} catch (error) {
  failure = error;
} finally {
  try {
    await settleCleanup(
      [
        () => {
          if (imageDirectory) rmSync(imageDirectory, { recursive: true, force: true });
        },
        () => {
          cancellation.close();
        },
      ],
      failure,
    );
  } catch (error) {
    console.error(describeError(error));
    process.exitCode = 1;
  }
}
