import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { createGunzip, createGzip } from "node:zlib";
import { bundleBuildReceipt } from "../app/src/core/distribution/bundle-layout.mts";
import { required } from "../app/src/core/runtime/values.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";

const [source, output, fault, ...paths] = process.argv.slice(2);
if (!source || !output) throw new Error("Use service-update-fixture.mts SOURCE OUTPUT [FAULT [MARKER ...]]");

function startupFault(name: string | undefined, markers: string[]): string | undefined {
  const posix = 'process.argv[2] === "serve" && process.argv.includes("--service")';
  const scm = 'process.env.WORKBENCH_WINDOWS_SCM === "1"';
  const task = 'process.argv.includes("--service")';
  const marker = (index: number) => JSON.stringify(markers[index]);
  const hang = "setInterval(() => {}, 1000); return;";
  let scope: string;
  let body: string;
  const count =
    name === "scm-interrupt" ? 1 : name === "task-invalid-readiness" ? 2 : name === "task-interrupt" ? 3 : 0;
  if (markers.length !== count || markers.some((path) => !path)) throw new Error("Missing or unexpected fault markers");
  switch (name) {
    case undefined:
      return;
    case "posix-fail":
      scope = posix;
      body = "process.exit(69);";
      break;
    case "posix-interrupt":
      scope = posix;
      body = hang;
      break;
    case "scm-fail":
      scope = scm;
      body = "process.exit(1);";
      break;
    case "scm-interrupt":
      scope = scm;
      body = `require("node:fs").writeFileSync(${marker(0)}, "ready"); ${hang}`;
      break;
    case "task-invalid-readiness":
      scope = task;
      body = `
const fixtureFs = require('node:fs');
const fixtureStringify = JSON.stringify;
JSON.stringify = function(value, ...args) {
  if (value?.pid === process.pid && value.release && value.host && value.password) {
    return fixtureStringify({ ...value, release: 'incorrect-runtime-identity' }, ...args);
  }
  return fixtureStringify(value, ...args);
};
const fixtureWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = function(chunk, ...args) {
  if (String(chunk).includes('Workbench web UI:')) fixtureFs.writeFileSync(${marker(0)}, String(process.pid));
  return fixtureWrite(chunk, ...args);
};
process.on('exit', () => fixtureFs.writeFileSync(${marker(1)}, String(process.pid)));`;
      break;
    case "task-interrupt":
      scope = task;
      body = `
const fixtureFs = require('node:fs');
fixtureFs.writeFileSync(${marker(0)}, String(process.pid));
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 9000);
const fixtureWrite = process.stdout.write.bind(process.stdout);
process.stdout.write = function(chunk, ...args) {
  if (String(chunk).includes('Workbench web UI:')) fixtureFs.writeFileSync(${marker(1)}, String(process.pid));
  return fixtureWrite(chunk, ...args);
};
process.on('exit', () => fixtureFs.writeFileSync(${marker(2)}, String(process.pid)));`;
      break;
    default:
      throw new Error("Unknown service startup fault");
  }
  return `if (${scope}) {
${body}
}`;
}

const guard = startupFault(fault, paths);
const destination = resolve(output);
const directory = mkdtempSync(join(dirname(destination), ".workbench-update-"));
const staged = join(directory, "variant.tar.gz");
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

try {
  if (guard !== undefined) {
    const tar = (operation: string, args: string[]) => {
      // Git Bash can put GNU tar first on PATH. It treats drive letters as remote hosts.
      const command =
        process.platform === "win32"
          ? join(
              required(process.env.SystemRoot, "SystemRoot is required to locate Windows tar.exe"),
              "System32/tar.exe",
            )
          : "tar";
      const result = spawnSync(command, args, {
        env: { ...process.env, COPYFILE_DISABLE: "1" },
        stdio: ["ignore", "ignore", "inherit"],
      });
      const failure = processFailure(operation + " with " + command, result);
      if (failure) throw failure;
    };
    // The shared service needs the original package modes even when the fixture runs under umask 077.
    tar("Extract service fixture source", [
      process.platform === "win32" ? "-xzf" : "-xpzf",
      resolve(source),
      "-C",
      directory,
    ]);
    const packageRoot = join(directory, "workbench"),
      main = "bundle/main.cjs";
    const receiptPath = join(packageRoot, bundleBuildReceipt);
    const receipt = JSON.parse(readFileSync(receiptPath, "utf8")) as { outputs?: Record<string, string> };
    const bundlePath = join(packageRoot, main),
      original = readFileSync(bundlePath);
    if (receipt.outputs?.[main] !== digest(original))
      throw new Error("Service fixture source bundle does not match its receipt");
    const bundle = Buffer.concat([Buffer.from(guard + "\n"), original]);
    receipt.outputs[main] = digest(bundle);
    writeFileSync(bundlePath, bundle);
    writeFileSync(receiptPath, JSON.stringify(receipt) + "\n");
    tar("Pack service fixture variant", ["-czf", staged, "-C", directory, "workbench"]);
  } else {
    // The installed bytes are identical. Alter only the gzip representation for an ordinary successor.
    await pipeline(
      createReadStream(source),
      createGunzip(),
      createGzip({ level: 1 }),
      createWriteStream(staged, { flags: "wx" }),
    );
  }
  linkSync(staged, destination);
} finally {
  rmSync(directory, { recursive: true, force: true });
}
const checksum = createHash("sha256");
const archive: AsyncIterable<Buffer> = createReadStream(destination);
for await (const chunk of archive) checksum.update(chunk);
console.log(checksum.digest("hex"));
