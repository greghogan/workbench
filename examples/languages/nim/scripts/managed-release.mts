import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import {
  frozenNimbleInputs,
  frozenNimbleTree,
  hasControlCharacter,
} from "../../../../app/src/core/toolchains/nimble-inputs.mts";

const inputs = process.env.WORKBENCH_CHECK_INPUTS;
const compiler = process.env.WORKBENCH_CC;
const output = process.env.WORKBENCH_RELEASE_OUTPUT;
if (!inputs || !isAbsolute(inputs) || !compiler || !isAbsolute(compiler) || !output || !isAbsolute(output))
  throw new Error("The managed Nim release requires a realized source repository, C compiler, and release output");

const repository = inputs;
const signal = AbortSignal.timeout(10 * 60 * 1000);
const archiveLimit = 256 * 1024 ** 2;
const tarLimit = 1024 ** 3;

function run(executable: string, args: string[], env: NodeJS.ProcessEnv = process.env, capture = false) {
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    maxBuffer: 16 * 1024 ** 2,
    timeout: 10 * 60 * 1000,
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      `${executable} exited with ${String(result.signal ?? result.status)}: ${capture ? result.stderr : ""}`,
    );
  return result.stdout;
}

function limit(maximum: number, hash?: import("node:crypto").Hash) {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      bytes += chunk.length;
      if (bytes > maximum) {
        done(new Error("Nimble archive exceeds the byte limit"));
        return;
      }
      hash?.update(chunk);
      done(null, chunk);
    },
  });
}

async function materialize(
  entry: import("../../../../app/src/core/toolchains/nimble-inputs.mts").LockedNimblePackage,
  scratch: string,
) {
  const archive = join(scratch, `${entry.source.name}.tar.gz`);
  const tree = join(scratch, entry.source.name);
  const tar = join(scratch, `${entry.source.name}.tar`);
  mkdirSync(tree);
  const digest = createHash("sha256");
  // Fixed-output repositories may point to symlinks in their store. Hash the exact private copy written for extraction.
  const source = realpathSync(join(repository, entry.source.destination));
  await pipeline(createReadStream(source), limit(archiveLimit, digest), createWriteStream(archive, { flags: "wx" }), {
    signal,
  });
  if (`sha256-${digest.digest("base64")}` !== entry.source.hash)
    throw new Error(`Managed Nimble archive failed SHA-256 verification: ${entry.source.name}`);
  await pipeline(createReadStream(archive), createGunzip(), limit(tarLimit), createWriteStream(tar, { flags: "wx" }), {
    signal,
  });

  // The managed recipes supply GNU tar. Inspect its resolved member listing before extraction.
  const tarEnv = { PATH: process.env.PATH, LC_ALL: "C", TZ: "UTC" };
  const listing = run(
    "tar",
    ["--list", "--verbose", "--numeric-owner", "--full-time", "--quoting-style=c", "--file", tar],
    tarEnv,
    true,
  );
  const members = new Map<string, boolean>();
  for (const line of listing.trimEnd().split("\n")) {
    const member = /^([d-])\S*\s+\d+\/\d+\s+\d+\s+\S+\s+\S+\s+"([^"\\]+)"$/.exec(line);
    if (!member?.[2]) throw new Error("Unexpected type or path in Nimble archive");
    const path = member[2].replace(/\/$/, "");
    const parts = path.split("/");
    if (
      parts[0] !== entry.archiveDir ||
      parts.some((part) => !part || part === "." || part === ".." || part.includes(":") || hasControlCharacter(part)) ||
      members.has(path.toLowerCase()) ||
      members.size >= 32768
    )
      throw new Error(`Invalid Nimble archive member: ${path}`);
    members.set(path.toLowerCase(), member[1] === "d");
  }
  for (const path of members.keys()) {
    const parts = path.split("/");
    while (parts.pop() && parts.length)
      if (members.get(parts.join("/")) === false) throw new Error(`Nimble archive member has a file parent: ${path}`);
  }
  signal.throwIfAborted();
  run("tar", ["--extract", "--no-same-owner", "--no-same-permissions", "--file", tar, "-C", tree], tarEnv);
  return (await frozenNimbleTree(tree, entry, signal)).path;
}

const { ordered } = frozenNimbleInputs(process.cwd());
const scratch = mkdtempSync(join(tmpdir(), "workbench-nim-release-"));
try {
  const paths = [];
  for (const entry of ordered) paths.push(await materialize(entry, scratch));
  const env = {
    ...process.env,
    WORKBENCH_BUILD_DIR: join(scratch, "build"),
    WORKBENCH_COMPILER: "gcc",
    WORKBENCH_NIM_PACKAGE_PATHS: JSON.stringify(paths),
    WORKBENCH_RELEASE_OUTPUT: join(output, "bin"),
  };
  run(process.execPath, ["scripts/check.mjs", "release"], env);
  run(process.execPath, ["scripts/release-verify.mjs", join(output, "bin")], env);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
