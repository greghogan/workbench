// Generated from managed-release.mts; edit the TypeScript source.

// examples/languages/nim/scripts/managed-release.mts
import { spawnSync } from "node:child_process";
import { createHash as createHash2 } from "node:crypto";
import {
  createReadStream as createReadStream2,
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute as isAbsolute2, join as join2 } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";

// app/src/core/toolchains/nimble-inputs.mts
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, readdirSync } from "node:fs";
import { isAbsolute, join, win32 } from "node:path";
var lockFile = "nimble.lock";
var sourcesFile = "managed-extra-inputs.json";
var inputLimit = 4 * 1024 * 1024;
var gitArchive = /^https:\/\/codeload\.github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tar\.gz\/([a-f0-9]{40})$/;
var versionPattern = /^\d+\.\d+\.\d+$/;
function nimbleBytes(root, file) {
  const path = join(root, file);
  const info = lstatSync(path);
  if (!info.isFile() || info.size > inputLimit) throw new Error("Invalid Nimble input: ".concat(file));
  return readFileSync(path);
}
function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
function record(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid ".concat(name));
  return value;
}
function text(value, name) {
  if (typeof value !== "string") throw new Error("Invalid ".concat(name));
  return value;
}
function normalizedPackage(name) {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(name) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name))
    throw new Error("Invalid Nimble package name: ".concat(name));
  return name.toLowerCase().replaceAll("_", "");
}
function nimbleManifest(root) {
  const [manifest, additional] = readdirSync(root, { withFileTypes: true }).filter(
    (entry) => entry.isFile() && entry.name.endsWith(".nimble"),
  );
  if (!manifest || additional) throw new Error("The Nimble root requires exactly one project .nimble manifest");
  return manifest.name;
}
function hasControlCharacter(value) {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
function portablePath(value, root = false) {
  if (root && value === ".") return value;
  if (
    !value ||
    isAbsolute(value) ||
    win32.isAbsolute(value) ||
    /[\\:]/.test(value) ||
    hasControlCharacter(value) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new Error("Invalid Nimble source path: ".concat(value));
  return value;
}
function nimbleCandidates(root) {
  const sourceBytes = nimbleBytes(root, sourcesFile);
  const inventory = record(JSON.parse(sourceBytes.toString("utf8")), "Nimble source inventory");
  if (inventory.schema_version !== 1 || !Array.isArray(inventory.inputs))
    throw new Error("Unsupported Nimble source inventory");
  const sourceHashes = record(inventory.source_hashes ?? {}, "Nimble input hashes");
  const candidates = /* @__PURE__ */ new Map();
  const destinations = /* @__PURE__ */ new Set();
  for (const input of inventory.inputs) {
    const entry = record(input, "Nimble source");
    const source = {
      name: text(entry.name, "Nimble source name"),
      revision: text(entry.revision, "Nimble source revision"),
      srcDir: portablePath(text(entry.srcDir, "Nimble source directory"), true),
      url: text(entry.url, "Nimble source URL"),
      hash: text(entry.hash, "Nimble source SHA-256"),
      destination: portablePath(text(entry.destination, "Nimble archive destination")),
    };
    const key = normalizedPackage(source.name);
    if (key === "nim") throw new Error("Select Nim through Workbench's compiler pin");
    const url = gitArchive.exec(source.url);
    const owner = url?.[1];
    const repository2 = url?.[2];
    if (
      !owner ||
      !repository2 ||
      [owner, repository2].some((part) => part === "." || part === "..") ||
      source.revision !== url[3] ||
      !source.destination.endsWith(".tar.gz")
    )
      throw new Error("Nimble source ".concat(source.name, " requires a GitHub revision TAR/GZip archive"));
    const digest = /^sha256-([A-Za-z0-9+/]{43}=)$/.exec(source.hash)?.[1];
    if (!digest || Buffer.from(digest, "base64").toString("base64") !== digest)
      throw new Error("Invalid SHA-256 for Nimble source ".concat(source.name));
    if (candidates.has(key) || destinations.has(source.destination.toLowerCase()))
      throw new Error("Duplicate Nimble source or archive destination: ".concat(source.name));
    destinations.add(source.destination.toLowerCase());
    candidates.set(key, {
      source,
      repository: "https://github.com/".concat(owner, "/").concat(repository2),
      archiveDir: "".concat(repository2, "-").concat(source.revision),
      sha256: Buffer.from(digest, "base64").toString("hex"),
    });
  }
  return { candidates, sourceHashes, sourceBytes };
}
function orderedNimblePackages(packages, roots = [...packages.keys()]) {
  const ordered2 = [];
  const active = /* @__PURE__ */ new Set();
  const seen = /* @__PURE__ */ new Set();
  function visit(key) {
    if (seen.has(key)) return;
    if (active.has(key)) throw new Error("Cyclic dependency in Nimble lock: ".concat(key));
    const entry = packages.get(key);
    if (!entry) throw new Error("Nimble lock is missing dependency ".concat(key));
    active.add(key);
    for (const dependency of entry.dependencies) visit(normalizedPackage(dependency));
    active.delete(key);
    seen.add(key);
    ordered2.push(entry);
  }
  for (const key of roots) visit(key);
  return ordered2;
}
function frozenNimbleInputs(root) {
  const manifest = nimbleManifest(root);
  const manifestBytes = nimbleBytes(root, manifest);
  const lockBytes = nimbleBytes(root, lockFile);
  const { candidates, sourceBytes, sourceHashes } = nimbleCandidates(root);
  const lock = record(JSON.parse(lockBytes.toString("utf8")), "nimble.lock");
  if (lock.version !== 1 && lock.version !== 2) throw new Error("Unsupported Nimble lock version");
  if (Object.keys(record(lock.tasks ?? {}, "Nimble task dependencies")).length)
    throw new Error("Task-specific Nimble dependencies require explicit source support");
  for (const [file, bytes] of [
    [manifest, manifestBytes],
    [lockFile, lockBytes],
  ])
    if (sourceHashes[file] !== sha256(bytes))
      throw new Error("".concat(file, " changed. Refresh the Nimble lock and verified source inventory together."));
  const packages = /* @__PURE__ */ new Map();
  for (const [name, value] of Object.entries(record(lock.packages, "Nimble dependency graph"))) {
    const key = normalizedPackage(name);
    const candidate = candidates.get(key);
    const entry = record(value, "locked Nimble package ".concat(name));
    const version = text(entry.version, "version of ".concat(name));
    const url = text(entry.url, "GitHub repository for ".concat(name))
      .replace(/\/$/, "")
      .replace(/\.git$/, "");
    if (
      !candidate ||
      packages.has(key) ||
      !versionPattern.test(version) ||
      url !== candidate.repository ||
      entry.downloadMethod !== "git" ||
      entry.vcsRevision !== candidate.source.revision ||
      !Array.isArray(entry.dependencies)
    )
      throw new Error("Invalid or missing verified archive for locked Nimble package: ".concat(name));
    const sha1 = text(
      record(entry.checksums, "Nimble checksums for ".concat(name)).sha1,
      "Nimble checksum for ".concat(name),
    );
    if (!/^[a-f0-9]{40}$/.test(sha1)) throw new Error("Invalid Nimble checksum for ".concat(name));
    const dependencies = entry.dependencies.map((dep) => text(dep, "dependency of ".concat(name)));
    if (new Set(dependencies.map(normalizedPackage)).size !== dependencies.length)
      throw new Error("Duplicate Nimble dependency of ".concat(name));
    packages.set(key, { ...candidate, version, dependencies, sha1 });
  }
  if (packages.size !== candidates.size) throw new Error("Nimble source inventory has an archive absent from the lock");
  return {
    ordered: orderedNimblePackages(packages),
    hashes: [manifestBytes, lockBytes, sourceBytes].map(sha256),
  };
}
async function verifiedNimbleTree(directory, entry, signal2) {
  const root = join(directory, entry.archiveDir);
  const [top, sibling] = readdirSync(directory);
  if (top !== entry.archiveDir || sibling || !lstatSync(root).isDirectory())
    throw new Error("Archive for ".concat(entry.source.name, " does not contain its locked revision"));
  const files = [];
  function visit(base, prefix = "") {
    signal2.throwIfAborted();
    for (const item of readdirSync(base, { withFileTypes: true })) {
      const name = prefix + item.name;
      if (item.isFile()) files.push(name);
      else if (item.isDirectory()) visit(join(base, item.name), name + "/");
      else throw new Error("Unexpected entry in Nimble source archive: ".concat(name));
    }
  }
  visit(root);
  const checksum = createHash("sha1");
  for (const file of files.sort()) {
    checksum.update(file);
    for await (const bytes of createReadStream(join(root, file), { signal: signal2 })) checksum.update(bytes);
  }
  const path = join(root, entry.source.srcDir);
  if (!lstatSync(path).isDirectory()) throw new Error("Missing locked source directory for ".concat(entry.source.name));
  return { root, path, sha1: checksum.digest("hex") };
}
async function frozenNimbleTree(directory, entry, signal2) {
  const tree = await verifiedNimbleTree(directory, entry, signal2);
  if (tree.sha1 !== entry.sha1)
    throw new Error("Nimble lock checksum mismatch for ".concat(entry.source.name, " ").concat(entry.version));
  return tree;
}

// examples/languages/nim/scripts/managed-release.mts
var inputs = process.env.WORKBENCH_CHECK_INPUTS;
var compiler = process.env.WORKBENCH_CC;
var output = process.env.WORKBENCH_RELEASE_OUTPUT;
if (!inputs || !isAbsolute2(inputs) || !compiler || !isAbsolute2(compiler) || !output || !isAbsolute2(output))
  throw new Error("The managed Nim release requires a realized source repository, C compiler, and release output");
var repository = inputs;
var signal = AbortSignal.timeout(10 * 60 * 1e3);
var archiveLimit = 256 * 1024 ** 2;
var tarLimit = 1024 ** 3;
function run(executable, args, env = process.env, capture = false) {
  const result = spawnSync(executable, args, {
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
    maxBuffer: 16 * 1024 ** 2,
    timeout: 10 * 60 * 1e3,
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(
      ""
        .concat(executable, " exited with ")
        .concat(String(result.signal ?? result.status), ": ")
        .concat(capture ? result.stderr : ""),
    );
  return result.stdout;
}
function limit(maximum, hash) {
  let bytes = 0;
  return new Transform({
    transform(chunk, _encoding, done) {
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
async function materialize(entry, scratch2) {
  const archive = join2(scratch2, "".concat(entry.source.name, ".tar.gz"));
  const tree = join2(scratch2, entry.source.name);
  const tar = join2(scratch2, "".concat(entry.source.name, ".tar"));
  mkdirSync(tree);
  const digest = createHash2("sha256");
  const source = realpathSync(join2(repository, entry.source.destination));
  await pipeline(createReadStream2(source), limit(archiveLimit, digest), createWriteStream(archive, { flags: "wx" }), {
    signal,
  });
  if ("sha256-".concat(digest.digest("base64")) !== entry.source.hash)
    throw new Error("Managed Nimble archive failed SHA-256 verification: ".concat(entry.source.name));
  await pipeline(createReadStream2(archive), createGunzip(), limit(tarLimit), createWriteStream(tar, { flags: "wx" }), {
    signal,
  });
  const tarEnv = { PATH: process.env.PATH, LC_ALL: "C", TZ: "UTC" };
  const listing = run(
    "tar",
    ["--list", "--verbose", "--numeric-owner", "--full-time", "--quoting-style=c", "--file", tar],
    tarEnv,
    true,
  );
  const members = /* @__PURE__ */ new Map();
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
      throw new Error("Invalid Nimble archive member: ".concat(path));
    members.set(path.toLowerCase(), member[1] === "d");
  }
  for (const path of members.keys()) {
    const parts = path.split("/");
    while (parts.pop() && parts.length)
      if (members.get(parts.join("/")) === false)
        throw new Error("Nimble archive member has a file parent: ".concat(path));
  }
  signal.throwIfAborted();
  run("tar", ["--extract", "--no-same-owner", "--no-same-permissions", "--file", tar, "-C", tree], tarEnv);
  return (await frozenNimbleTree(tree, entry, signal)).path;
}
var { ordered } = frozenNimbleInputs(process.cwd());
var scratch = mkdtempSync(join2(tmpdir(), "workbench-nim-release-"));
try {
  const paths = [];
  for (const entry of ordered) paths.push(await materialize(entry, scratch));
  const env = {
    ...process.env,
    WORKBENCH_BUILD_DIR: join2(scratch, "build"),
    WORKBENCH_COMPILER: "gcc",
    WORKBENCH_NIM_PACKAGE_PATHS: JSON.stringify(paths),
    WORKBENCH_RELEASE_OUTPUT: join2(output, "bin"),
  };
  run(process.execPath, ["scripts/check.mjs", "release"], env);
  run(process.execPath, ["scripts/release-verify.mjs", join2(output, "bin")], env);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtcmVsZWFzZS5tdHMiLCIuLi8uLi8uLi8uLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9uaW1ibGUtaW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSBcIm5vZGU6Y3J5cHRvXCI7XG5pbXBvcnQgeyBjcmVhdGVSZWFkU3RyZWFtLCBjcmVhdGVXcml0ZVN0cmVhbSwgbWtkaXJTeW5jLCBta2R0ZW1wU3luYywgcmVhbHBhdGhTeW5jLCBybVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgdG1wZGlyIH0gZnJvbSBcIm5vZGU6b3NcIjtcbmltcG9ydCB7IGlzQWJzb2x1dGUsIGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBUcmFuc2Zvcm0gfSBmcm9tIFwibm9kZTpzdHJlYW1cIjtcbmltcG9ydCB7IHBpcGVsaW5lIH0gZnJvbSBcIm5vZGU6c3RyZWFtL3Byb21pc2VzXCI7XG5pbXBvcnQgeyBjcmVhdGVHdW56aXAgfSBmcm9tIFwibm9kZTp6bGliXCI7XG5pbXBvcnQge1xuICBmcm96ZW5OaW1ibGVJbnB1dHMsXG4gIGZyb3plbk5pbWJsZVRyZWUsXG4gIGhhc0NvbnRyb2xDaGFyYWN0ZXIsXG59IGZyb20gXCIuLi8uLi8uLi8uLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9uaW1ibGUtaW5wdXRzLm10c1wiO1xuXG5jb25zdCBpbnB1dHMgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0hFQ0tfSU5QVVRTO1xuY29uc3QgY29tcGlsZXIgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0M7XG5jb25zdCBvdXRwdXQgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfUkVMRUFTRV9PVVRQVVQ7XG5pZiAoIWlucHV0cyB8fCAhaXNBYnNvbHV0ZShpbnB1dHMpIHx8ICFjb21waWxlciB8fCAhaXNBYnNvbHV0ZShjb21waWxlcikgfHwgIW91dHB1dCB8fCAhaXNBYnNvbHV0ZShvdXRwdXQpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgbWFuYWdlZCBOaW0gcmVsZWFzZSByZXF1aXJlcyBhIHJlYWxpemVkIHNvdXJjZSByZXBvc2l0b3J5LCBDIGNvbXBpbGVyLCBhbmQgcmVsZWFzZSBvdXRwdXRcIik7XG5cbmNvbnN0IHJlcG9zaXRvcnkgPSBpbnB1dHM7XG5jb25zdCBzaWduYWwgPSBBYm9ydFNpZ25hbC50aW1lb3V0KDEwICogNjAgKiAxMDAwKTtcbmNvbnN0IGFyY2hpdmVMaW1pdCA9IDI1NiAqIDEwMjQgKiogMjtcbmNvbnN0IHRhckxpbWl0ID0gMTAyNCAqKiAzO1xuXG5mdW5jdGlvbiBydW4oZXhlY3V0YWJsZTogc3RyaW5nLCBhcmdzOiBzdHJpbmdbXSwgZW52OiBOb2RlSlMuUHJvY2Vzc0VudiA9IHByb2Nlc3MuZW52LCBjYXB0dXJlID0gZmFsc2UpIHtcbiAgY29uc3QgcmVzdWx0ID0gc3Bhd25TeW5jKGV4ZWN1dGFibGUsIGFyZ3MsIHtcbiAgICBlbmNvZGluZzogXCJ1dGY4XCIsXG4gICAgc3RkaW86IGNhcHR1cmUgPyBbXCJpZ25vcmVcIiwgXCJwaXBlXCIsIFwicGlwZVwiXSA6IFwiaW5oZXJpdFwiLFxuICAgIG1heEJ1ZmZlcjogMTYgKiAxMDI0ICoqIDIsXG4gICAgdGltZW91dDogMTAgKiA2MCAqIDEwMDAsXG4gICAgZW52LFxuICB9KTtcbiAgaWYgKHJlc3VsdC5lcnJvcikgdGhyb3cgcmVzdWx0LmVycm9yO1xuICBpZiAocmVzdWx0LnN0YXR1cyAhPT0gMClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICBgJHtleGVjdXRhYmxlfSBleGl0ZWQgd2l0aCAke1N0cmluZyhyZXN1bHQuc2lnbmFsID8/IHJlc3VsdC5zdGF0dXMpfTogJHtjYXB0dXJlID8gcmVzdWx0LnN0ZGVyciA6IFwiXCJ9YCxcbiAgICApO1xuICByZXR1cm4gcmVzdWx0LnN0ZG91dDtcbn1cblxuZnVuY3Rpb24gbGltaXQobWF4aW11bTogbnVtYmVyLCBoYXNoPzogaW1wb3J0KFwibm9kZTpjcnlwdG9cIikuSGFzaCkge1xuICBsZXQgYnl0ZXMgPSAwO1xuICByZXR1cm4gbmV3IFRyYW5zZm9ybSh7XG4gICAgdHJhbnNmb3JtKGNodW5rOiBCdWZmZXIsIF9lbmNvZGluZywgZG9uZSkge1xuICAgICAgYnl0ZXMgKz0gY2h1bmsubGVuZ3RoO1xuICAgICAgaWYgKGJ5dGVzID4gbWF4aW11bSkge1xuICAgICAgICBkb25lKG5ldyBFcnJvcihcIk5pbWJsZSBhcmNoaXZlIGV4Y2VlZHMgdGhlIGJ5dGUgbGltaXRcIikpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBoYXNoPy51cGRhdGUoY2h1bmspO1xuICAgICAgZG9uZShudWxsLCBjaHVuayk7XG4gICAgfSxcbiAgfSk7XG59XG5cbmFzeW5jIGZ1bmN0aW9uIG1hdGVyaWFsaXplKFxuICBlbnRyeTogaW1wb3J0KFwiLi4vLi4vLi4vLi4vYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvbmltYmxlLWlucHV0cy5tdHNcIikuTG9ja2VkTmltYmxlUGFja2FnZSxcbiAgc2NyYXRjaDogc3RyaW5nLFxuKSB7XG4gIGNvbnN0IGFyY2hpdmUgPSBqb2luKHNjcmF0Y2gsIGAke2VudHJ5LnNvdXJjZS5uYW1lfS50YXIuZ3pgKTtcbiAgY29uc3QgdHJlZSA9IGpvaW4oc2NyYXRjaCwgZW50cnkuc291cmNlLm5hbWUpO1xuICBjb25zdCB0YXIgPSBqb2luKHNjcmF0Y2gsIGAke2VudHJ5LnNvdXJjZS5uYW1lfS50YXJgKTtcbiAgbWtkaXJTeW5jKHRyZWUpO1xuICBjb25zdCBkaWdlc3QgPSBjcmVhdGVIYXNoKFwic2hhMjU2XCIpO1xuICAvLyBGaXhlZC1vdXRwdXQgcmVwb3NpdG9yaWVzIG1heSBwb2ludCB0byBzeW1saW5rcyBpbiB0aGVpciBzdG9yZS4gSGFzaCB0aGUgZXhhY3QgcHJpdmF0ZSBjb3B5IHdyaXR0ZW4gZm9yIGV4dHJhY3Rpb24uXG4gIGNvbnN0IHNvdXJjZSA9IHJlYWxwYXRoU3luYyhqb2luKHJlcG9zaXRvcnksIGVudHJ5LnNvdXJjZS5kZXN0aW5hdGlvbikpO1xuICBhd2FpdCBwaXBlbGluZShjcmVhdGVSZWFkU3RyZWFtKHNvdXJjZSksIGxpbWl0KGFyY2hpdmVMaW1pdCwgZGlnZXN0KSwgY3JlYXRlV3JpdGVTdHJlYW0oYXJjaGl2ZSwgeyBmbGFnczogXCJ3eFwiIH0pLCB7XG4gICAgc2lnbmFsLFxuICB9KTtcbiAgaWYgKGBzaGEyNTYtJHtkaWdlc3QuZGlnZXN0KFwiYmFzZTY0XCIpfWAgIT09IGVudHJ5LnNvdXJjZS5oYXNoKVxuICAgIHRocm93IG5ldyBFcnJvcihgTWFuYWdlZCBOaW1ibGUgYXJjaGl2ZSBmYWlsZWQgU0hBLTI1NiB2ZXJpZmljYXRpb246ICR7ZW50cnkuc291cmNlLm5hbWV9YCk7XG4gIGF3YWl0IHBpcGVsaW5lKGNyZWF0ZVJlYWRTdHJlYW0oYXJjaGl2ZSksIGNyZWF0ZUd1bnppcCgpLCBsaW1pdCh0YXJMaW1pdCksIGNyZWF0ZVdyaXRlU3RyZWFtKHRhciwgeyBmbGFnczogXCJ3eFwiIH0pLCB7XG4gICAgc2lnbmFsLFxuICB9KTtcblxuICAvLyBUaGUgbWFuYWdlZCByZWNpcGVzIHN1cHBseSBHTlUgdGFyLiBJbnNwZWN0IGl0cyByZXNvbHZlZCBtZW1iZXIgbGlzdGluZyBiZWZvcmUgZXh0cmFjdGlvbi5cbiAgY29uc3QgdGFyRW52ID0geyBQQVRIOiBwcm9jZXNzLmVudi5QQVRILCBMQ19BTEw6IFwiQ1wiLCBUWjogXCJVVENcIiB9O1xuICBjb25zdCBsaXN0aW5nID0gcnVuKFxuICAgIFwidGFyXCIsXG4gICAgW1wiLS1saXN0XCIsIFwiLS12ZXJib3NlXCIsIFwiLS1udW1lcmljLW93bmVyXCIsIFwiLS1mdWxsLXRpbWVcIiwgXCItLXF1b3Rpbmctc3R5bGU9Y1wiLCBcIi0tZmlsZVwiLCB0YXJdLFxuICAgIHRhckVudixcbiAgICB0cnVlLFxuICApO1xuICBjb25zdCBtZW1iZXJzID0gbmV3IE1hcDxzdHJpbmcsIGJvb2xlYW4+KCk7XG4gIGZvciAoY29uc3QgbGluZSBvZiBsaXN0aW5nLnRyaW1FbmQoKS5zcGxpdChcIlxcblwiKSkge1xuICAgIGNvbnN0IG1lbWJlciA9IC9eKFtkLV0pXFxTKlxccytcXGQrXFwvXFxkK1xccytcXGQrXFxzK1xcUytcXHMrXFxTK1xccytcIihbXlwiXFxcXF0rKVwiJC8uZXhlYyhsaW5lKTtcbiAgICBpZiAoIW1lbWJlcj8uWzJdKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmV4cGVjdGVkIHR5cGUgb3IgcGF0aCBpbiBOaW1ibGUgYXJjaGl2ZVwiKTtcbiAgICBjb25zdCBwYXRoID0gbWVtYmVyWzJdLnJlcGxhY2UoL1xcLyQvLCBcIlwiKTtcbiAgICBjb25zdCBwYXJ0cyA9IHBhdGguc3BsaXQoXCIvXCIpO1xuICAgIGlmIChcbiAgICAgIHBhcnRzWzBdICE9PSBlbnRyeS5hcmNoaXZlRGlyIHx8XG4gICAgICBwYXJ0cy5zb21lKChwYXJ0KSA9PiAhcGFydCB8fCBwYXJ0ID09PSBcIi5cIiB8fCBwYXJ0ID09PSBcIi4uXCIgfHwgcGFydC5pbmNsdWRlcyhcIjpcIikgfHwgaGFzQ29udHJvbENoYXJhY3RlcihwYXJ0KSkgfHxcbiAgICAgIG1lbWJlcnMuaGFzKHBhdGgudG9Mb3dlckNhc2UoKSkgfHxcbiAgICAgIG1lbWJlcnMuc2l6ZSA+PSAzMjc2OFxuICAgIClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBOaW1ibGUgYXJjaGl2ZSBtZW1iZXI6ICR7cGF0aH1gKTtcbiAgICBtZW1iZXJzLnNldChwYXRoLnRvTG93ZXJDYXNlKCksIG1lbWJlclsxXSA9PT0gXCJkXCIpO1xuICB9XG4gIGZvciAoY29uc3QgcGF0aCBvZiBtZW1iZXJzLmtleXMoKSkge1xuICAgIGNvbnN0IHBhcnRzID0gcGF0aC5zcGxpdChcIi9cIik7XG4gICAgd2hpbGUgKHBhcnRzLnBvcCgpICYmIHBhcnRzLmxlbmd0aClcbiAgICAgIGlmIChtZW1iZXJzLmdldChwYXJ0cy5qb2luKFwiL1wiKSkgPT09IGZhbHNlKSB0aHJvdyBuZXcgRXJyb3IoYE5pbWJsZSBhcmNoaXZlIG1lbWJlciBoYXMgYSBmaWxlIHBhcmVudDogJHtwYXRofWApO1xuICB9XG4gIHNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICBydW4oXCJ0YXJcIiwgW1wiLS1leHRyYWN0XCIsIFwiLS1uby1zYW1lLW93bmVyXCIsIFwiLS1uby1zYW1lLXBlcm1pc3Npb25zXCIsIFwiLS1maWxlXCIsIHRhciwgXCItQ1wiLCB0cmVlXSwgdGFyRW52KTtcbiAgcmV0dXJuIChhd2FpdCBmcm96ZW5OaW1ibGVUcmVlKHRyZWUsIGVudHJ5LCBzaWduYWwpKS5wYXRoO1xufVxuXG5jb25zdCB7IG9yZGVyZWQgfSA9IGZyb3plbk5pbWJsZUlucHV0cyhwcm9jZXNzLmN3ZCgpKTtcbmNvbnN0IHNjcmF0Y2ggPSBta2R0ZW1wU3luYyhqb2luKHRtcGRpcigpLCBcIndvcmtiZW5jaC1uaW0tcmVsZWFzZS1cIikpO1xudHJ5IHtcbiAgY29uc3QgcGF0aHMgPSBbXTtcbiAgZm9yIChjb25zdCBlbnRyeSBvZiBvcmRlcmVkKSBwYXRocy5wdXNoKGF3YWl0IG1hdGVyaWFsaXplKGVudHJ5LCBzY3JhdGNoKSk7XG4gIGNvbnN0IGVudiA9IHtcbiAgICAuLi5wcm9jZXNzLmVudixcbiAgICBXT1JLQkVOQ0hfQlVJTERfRElSOiBqb2luKHNjcmF0Y2gsIFwiYnVpbGRcIiksXG4gICAgV09SS0JFTkNIX0NPTVBJTEVSOiBcImdjY1wiLFxuICAgIFdPUktCRU5DSF9OSU1fUEFDS0FHRV9QQVRIUzogSlNPTi5zdHJpbmdpZnkocGF0aHMpLFxuICAgIFdPUktCRU5DSF9SRUxFQVNFX09VVFBVVDogam9pbihvdXRwdXQsIFwiYmluXCIpLFxuICB9O1xuICBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1wic2NyaXB0cy9jaGVjay5tanNcIiwgXCJyZWxlYXNlXCJdLCBlbnYpO1xuICBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1wic2NyaXB0cy9yZWxlYXNlLXZlcmlmeS5tanNcIiwgam9pbihvdXRwdXQsIFwiYmluXCIpXSwgZW52KTtcbn0gZmluYWxseSB7XG4gIHJtU3luYyhzY3JhdGNoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG59XG4iLCJpbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSBcIm5vZGU6Y3J5cHRvXCI7XG5pbXBvcnQgeyBjcmVhdGVSZWFkU3RyZWFtLCBsc3RhdFN5bmMsIHJlYWRGaWxlU3luYywgcmVhZGRpclN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgaXNBYnNvbHV0ZSwgam9pbiwgd2luMzIgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5cbmV4cG9ydCBjb25zdCBsb2NrRmlsZSA9IFwibmltYmxlLmxvY2tcIjtcbmV4cG9ydCBjb25zdCBzb3VyY2VzRmlsZSA9IFwibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiO1xuY29uc3QgaW5wdXRMaW1pdCA9IDQgKiAxMDI0ICogMTAyNDtcbmNvbnN0IGdpdEFyY2hpdmUgPSAvXmh0dHBzOlxcL1xcL2NvZGVsb2FkXFwuZ2l0aHViXFwuY29tXFwvKFtBLVphLXowLTlfLi1dKylcXC8oW0EtWmEtejAtOV8uLV0rKVxcL3RhclxcLmd6XFwvKFthLWYwLTldezQwfSkkLztcbmNvbnN0IHZlcnNpb25QYXR0ZXJuID0gL15cXGQrXFwuXFxkK1xcLlxcZCskLztcblxuZXhwb3J0IGludGVyZmFjZSBOaW1ibGVTb3VyY2Uge1xuICBuYW1lOiBzdHJpbmc7XG4gIHJldmlzaW9uOiBzdHJpbmc7XG4gIHNyY0Rpcjogc3RyaW5nO1xuICB1cmw6IHN0cmluZztcbiAgaGFzaDogc3RyaW5nO1xuICBkZXN0aW5hdGlvbjogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIE5pbWJsZUNhbmRpZGF0ZSB7XG4gIHNvdXJjZTogTmltYmxlU291cmNlO1xuICByZXBvc2l0b3J5OiBzdHJpbmc7XG4gIGFyY2hpdmVEaXI6IHN0cmluZztcbiAgc2hhMjU2OiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgTG9ja2VkTmltYmxlUGFja2FnZSBleHRlbmRzIE5pbWJsZUNhbmRpZGF0ZSB7XG4gIHZlcnNpb246IHN0cmluZztcbiAgZGVwZW5kZW5jaWVzOiBzdHJpbmdbXTtcbiAgc2hhMTogc3RyaW5nO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbmltYmxlQnl0ZXMocm9vdDogc3RyaW5nLCBmaWxlOiBzdHJpbmcpIHtcbiAgY29uc3QgcGF0aCA9IGpvaW4ocm9vdCwgZmlsZSk7XG4gIGNvbnN0IGluZm8gPSBsc3RhdFN5bmMocGF0aCk7XG4gIGlmICghaW5mby5pc0ZpbGUoKSB8fCBpbmZvLnNpemUgPiBpbnB1dExpbWl0KSB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgTmltYmxlIGlucHV0OiAke2ZpbGV9YCk7XG4gIHJldHVybiByZWFkRmlsZVN5bmMocGF0aCk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBzaGEyNTYoYnl0ZXM6IEJ1ZmZlcikge1xuICByZXR1cm4gY3JlYXRlSGFzaChcInNoYTI1NlwiKS51cGRhdGUoYnl0ZXMpLmRpZ2VzdChcImhleFwiKTtcbn1cblxuZnVuY3Rpb24gcmVjb3JkKHZhbHVlOiB1bmtub3duLCBuYW1lOiBzdHJpbmcpOiBSZWNvcmQ8c3RyaW5nLCB1bmtub3duPiB7XG4gIGlmICghdmFsdWUgfHwgdHlwZW9mIHZhbHVlICE9PSBcIm9iamVjdFwiIHx8IEFycmF5LmlzQXJyYXkodmFsdWUpKSB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgJHtuYW1lfWApO1xuICByZXR1cm4gdmFsdWUgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj47XG59XG5cbmZ1bmN0aW9uIHRleHQodmFsdWU6IHVua25vd24sIG5hbWU6IHN0cmluZykge1xuICBpZiAodHlwZW9mIHZhbHVlICE9PSBcInN0cmluZ1wiKSB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgJHtuYW1lfWApO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBub3JtYWxpemVkUGFja2FnZShuYW1lOiBzdHJpbmcpIHtcbiAgaWYgKCEvXltBLVphLXpdW0EtWmEtejAtOV9dezAsNzl9JC8udGVzdChuYW1lKSB8fCAvXig/OmNvbnxwcm58YXV4fG51bHxjb21bMS05XXxscHRbMS05XSkkL2kudGVzdChuYW1lKSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgTmltYmxlIHBhY2thZ2UgbmFtZTogJHtuYW1lfWApO1xuICByZXR1cm4gbmFtZS50b0xvd2VyQ2FzZSgpLnJlcGxhY2VBbGwoXCJfXCIsIFwiXCIpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbmltYmxlTWFuaWZlc3Qocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IFttYW5pZmVzdCwgYWRkaXRpb25hbF0gPSByZWFkZGlyU3luYyhyb290LCB7IHdpdGhGaWxlVHlwZXM6IHRydWUgfSkuZmlsdGVyKFxuICAgIChlbnRyeSkgPT4gZW50cnkuaXNGaWxlKCkgJiYgZW50cnkubmFtZS5lbmRzV2l0aChcIi5uaW1ibGVcIiksXG4gICk7XG4gIGlmICghbWFuaWZlc3QgfHwgYWRkaXRpb25hbCkgdGhyb3cgbmV3IEVycm9yKFwiVGhlIE5pbWJsZSByb290IHJlcXVpcmVzIGV4YWN0bHkgb25lIHByb2plY3QgLm5pbWJsZSBtYW5pZmVzdFwiKTtcbiAgcmV0dXJuIG1hbmlmZXN0Lm5hbWU7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBoYXNDb250cm9sQ2hhcmFjdGVyKHZhbHVlOiBzdHJpbmcpOiBib29sZWFuIHtcbiAgZm9yIChsZXQgaW5kZXggPSAwOyBpbmRleCA8IHZhbHVlLmxlbmd0aDsgaW5kZXgrKykge1xuICAgIGNvbnN0IGNvZGUgPSB2YWx1ZS5jaGFyQ29kZUF0KGluZGV4KTtcbiAgICBpZiAoY29kZSA8IDMyIHx8IGNvZGUgPT09IDEyNykgcmV0dXJuIHRydWU7XG4gIH1cbiAgcmV0dXJuIGZhbHNlO1xufVxuXG5mdW5jdGlvbiBwb3J0YWJsZVBhdGgodmFsdWU6IHN0cmluZywgcm9vdCA9IGZhbHNlKSB7XG4gIGlmIChyb290ICYmIHZhbHVlID09PSBcIi5cIikgcmV0dXJuIHZhbHVlO1xuICBpZiAoXG4gICAgIXZhbHVlIHx8XG4gICAgaXNBYnNvbHV0ZSh2YWx1ZSkgfHxcbiAgICB3aW4zMi5pc0Fic29sdXRlKHZhbHVlKSB8fFxuICAgIC9bXFxcXDpdLy50ZXN0KHZhbHVlKSB8fFxuICAgIGhhc0NvbnRyb2xDaGFyYWN0ZXIodmFsdWUpIHx8XG4gICAgdmFsdWUuc3BsaXQoXCIvXCIpLnNvbWUoKHBhcnQpID0+ICFwYXJ0IHx8IHBhcnQgPT09IFwiLlwiIHx8IHBhcnQgPT09IFwiLi5cIilcbiAgKVxuICAgIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBOaW1ibGUgc291cmNlIHBhdGg6ICR7dmFsdWV9YCk7XG4gIHJldHVybiB2YWx1ZTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG5pbWJsZUNhbmRpZGF0ZXMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IHNvdXJjZUJ5dGVzID0gbmltYmxlQnl0ZXMocm9vdCwgc291cmNlc0ZpbGUpO1xuICBjb25zdCBpbnZlbnRvcnkgPSByZWNvcmQoSlNPTi5wYXJzZShzb3VyY2VCeXRlcy50b1N0cmluZyhcInV0ZjhcIikpLCBcIk5pbWJsZSBzb3VyY2UgaW52ZW50b3J5XCIpO1xuICBpZiAoaW52ZW50b3J5LnNjaGVtYV92ZXJzaW9uICE9PSAxIHx8ICFBcnJheS5pc0FycmF5KGludmVudG9yeS5pbnB1dHMpKVxuICAgIHRocm93IG5ldyBFcnJvcihcIlVuc3VwcG9ydGVkIE5pbWJsZSBzb3VyY2UgaW52ZW50b3J5XCIpO1xuICBjb25zdCBzb3VyY2VIYXNoZXMgPSByZWNvcmQoaW52ZW50b3J5LnNvdXJjZV9oYXNoZXMgPz8ge30sIFwiTmltYmxlIGlucHV0IGhhc2hlc1wiKTtcbiAgY29uc3QgY2FuZGlkYXRlcyA9IG5ldyBNYXA8c3RyaW5nLCBOaW1ibGVDYW5kaWRhdGU+KCk7XG4gIGNvbnN0IGRlc3RpbmF0aW9ucyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBmb3IgKGNvbnN0IGlucHV0IG9mIGludmVudG9yeS5pbnB1dHMgYXMgdW5rbm93bltdKSB7XG4gICAgY29uc3QgZW50cnkgPSByZWNvcmQoaW5wdXQsIFwiTmltYmxlIHNvdXJjZVwiKTtcbiAgICBjb25zdCBzb3VyY2UgPSB7XG4gICAgICBuYW1lOiB0ZXh0KGVudHJ5Lm5hbWUsIFwiTmltYmxlIHNvdXJjZSBuYW1lXCIpLFxuICAgICAgcmV2aXNpb246IHRleHQoZW50cnkucmV2aXNpb24sIFwiTmltYmxlIHNvdXJjZSByZXZpc2lvblwiKSxcbiAgICAgIHNyY0RpcjogcG9ydGFibGVQYXRoKHRleHQoZW50cnkuc3JjRGlyLCBcIk5pbWJsZSBzb3VyY2UgZGlyZWN0b3J5XCIpLCB0cnVlKSxcbiAgICAgIHVybDogdGV4dChlbnRyeS51cmwsIFwiTmltYmxlIHNvdXJjZSBVUkxcIiksXG4gICAgICBoYXNoOiB0ZXh0KGVudHJ5Lmhhc2gsIFwiTmltYmxlIHNvdXJjZSBTSEEtMjU2XCIpLFxuICAgICAgZGVzdGluYXRpb246IHBvcnRhYmxlUGF0aCh0ZXh0KGVudHJ5LmRlc3RpbmF0aW9uLCBcIk5pbWJsZSBhcmNoaXZlIGRlc3RpbmF0aW9uXCIpKSxcbiAgICB9O1xuICAgIGNvbnN0IGtleSA9IG5vcm1hbGl6ZWRQYWNrYWdlKHNvdXJjZS5uYW1lKTtcbiAgICBpZiAoa2V5ID09PSBcIm5pbVwiKSB0aHJvdyBuZXcgRXJyb3IoXCJTZWxlY3QgTmltIHRocm91Z2ggV29ya2JlbmNoJ3MgY29tcGlsZXIgcGluXCIpO1xuICAgIGNvbnN0IHVybCA9IGdpdEFyY2hpdmUuZXhlYyhzb3VyY2UudXJsKTtcbiAgICBjb25zdCBvd25lciA9IHVybD8uWzFdO1xuICAgIGNvbnN0IHJlcG9zaXRvcnkgPSB1cmw/LlsyXTtcbiAgICBpZiAoXG4gICAgICAhb3duZXIgfHxcbiAgICAgICFyZXBvc2l0b3J5IHx8XG4gICAgICBbb3duZXIsIHJlcG9zaXRvcnldLnNvbWUoKHBhcnQpID0+IHBhcnQgPT09IFwiLlwiIHx8IHBhcnQgPT09IFwiLi5cIikgfHxcbiAgICAgIHNvdXJjZS5yZXZpc2lvbiAhPT0gdXJsWzNdIHx8XG4gICAgICAhc291cmNlLmRlc3RpbmF0aW9uLmVuZHNXaXRoKFwiLnRhci5nelwiKVxuICAgIClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgTmltYmxlIHNvdXJjZSAke3NvdXJjZS5uYW1lfSByZXF1aXJlcyBhIEdpdEh1YiByZXZpc2lvbiBUQVIvR1ppcCBhcmNoaXZlYCk7XG4gICAgY29uc3QgZGlnZXN0ID0gL15zaGEyNTYtKFtBLVphLXowLTkrL117NDN9PSkkLy5leGVjKHNvdXJjZS5oYXNoKT8uWzFdO1xuICAgIGlmICghZGlnZXN0IHx8IEJ1ZmZlci5mcm9tKGRpZ2VzdCwgXCJiYXNlNjRcIikudG9TdHJpbmcoXCJiYXNlNjRcIikgIT09IGRpZ2VzdClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBTSEEtMjU2IGZvciBOaW1ibGUgc291cmNlICR7c291cmNlLm5hbWV9YCk7XG4gICAgaWYgKGNhbmRpZGF0ZXMuaGFzKGtleSkgfHwgZGVzdGluYXRpb25zLmhhcyhzb3VyY2UuZGVzdGluYXRpb24udG9Mb3dlckNhc2UoKSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYER1cGxpY2F0ZSBOaW1ibGUgc291cmNlIG9yIGFyY2hpdmUgZGVzdGluYXRpb246ICR7c291cmNlLm5hbWV9YCk7XG4gICAgZGVzdGluYXRpb25zLmFkZChzb3VyY2UuZGVzdGluYXRpb24udG9Mb3dlckNhc2UoKSk7XG4gICAgY2FuZGlkYXRlcy5zZXQoa2V5LCB7XG4gICAgICBzb3VyY2UsXG4gICAgICByZXBvc2l0b3J5OiBgaHR0cHM6Ly9naXRodWIuY29tLyR7b3duZXJ9LyR7cmVwb3NpdG9yeX1gLFxuICAgICAgYXJjaGl2ZURpcjogYCR7cmVwb3NpdG9yeX0tJHtzb3VyY2UucmV2aXNpb259YCxcbiAgICAgIHNoYTI1NjogQnVmZmVyLmZyb20oZGlnZXN0LCBcImJhc2U2NFwiKS50b1N0cmluZyhcImhleFwiKSxcbiAgICB9KTtcbiAgfVxuICByZXR1cm4geyBjYW5kaWRhdGVzLCBzb3VyY2VIYXNoZXMsIHNvdXJjZUJ5dGVzIH07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBvcmRlcmVkTmltYmxlUGFja2FnZXMoXG4gIHBhY2thZ2VzOiBSZWFkb25seU1hcDxzdHJpbmcsIExvY2tlZE5pbWJsZVBhY2thZ2U+LFxuICByb290cyA9IFsuLi5wYWNrYWdlcy5rZXlzKCldLFxuKSB7XG4gIGNvbnN0IG9yZGVyZWQ6IExvY2tlZE5pbWJsZVBhY2thZ2VbXSA9IFtdO1xuICBjb25zdCBhY3RpdmUgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgY29uc3Qgc2VlbiA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBmdW5jdGlvbiB2aXNpdChrZXk6IHN0cmluZykge1xuICAgIGlmIChzZWVuLmhhcyhrZXkpKSByZXR1cm47XG4gICAgaWYgKGFjdGl2ZS5oYXMoa2V5KSkgdGhyb3cgbmV3IEVycm9yKGBDeWNsaWMgZGVwZW5kZW5jeSBpbiBOaW1ibGUgbG9jazogJHtrZXl9YCk7XG4gICAgY29uc3QgZW50cnkgPSBwYWNrYWdlcy5nZXQoa2V5KTtcbiAgICBpZiAoIWVudHJ5KSB0aHJvdyBuZXcgRXJyb3IoYE5pbWJsZSBsb2NrIGlzIG1pc3NpbmcgZGVwZW5kZW5jeSAke2tleX1gKTtcbiAgICBhY3RpdmUuYWRkKGtleSk7XG4gICAgZm9yIChjb25zdCBkZXBlbmRlbmN5IG9mIGVudHJ5LmRlcGVuZGVuY2llcykgdmlzaXQobm9ybWFsaXplZFBhY2thZ2UoZGVwZW5kZW5jeSkpO1xuICAgIGFjdGl2ZS5kZWxldGUoa2V5KTtcbiAgICBzZWVuLmFkZChrZXkpO1xuICAgIG9yZGVyZWQucHVzaChlbnRyeSk7XG4gIH1cbiAgZm9yIChjb25zdCBrZXkgb2Ygcm9vdHMpIHZpc2l0KGtleSk7XG4gIHJldHVybiBvcmRlcmVkO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gZnJvemVuTmltYmxlSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBtYW5pZmVzdCA9IG5pbWJsZU1hbmlmZXN0KHJvb3QpO1xuICBjb25zdCBtYW5pZmVzdEJ5dGVzID0gbmltYmxlQnl0ZXMocm9vdCwgbWFuaWZlc3QpO1xuICBjb25zdCBsb2NrQnl0ZXMgPSBuaW1ibGVCeXRlcyhyb290LCBsb2NrRmlsZSk7XG4gIGNvbnN0IHsgY2FuZGlkYXRlcywgc291cmNlQnl0ZXMsIHNvdXJjZUhhc2hlcyB9ID0gbmltYmxlQ2FuZGlkYXRlcyhyb290KTtcbiAgY29uc3QgbG9jayA9IHJlY29yZChKU09OLnBhcnNlKGxvY2tCeXRlcy50b1N0cmluZyhcInV0ZjhcIikpLCBcIm5pbWJsZS5sb2NrXCIpO1xuICBpZiAobG9jay52ZXJzaW9uICE9PSAxICYmIGxvY2sudmVyc2lvbiAhPT0gMikgdGhyb3cgbmV3IEVycm9yKFwiVW5zdXBwb3J0ZWQgTmltYmxlIGxvY2sgdmVyc2lvblwiKTtcbiAgaWYgKE9iamVjdC5rZXlzKHJlY29yZChsb2NrLnRhc2tzID8/IHt9LCBcIk5pbWJsZSB0YXNrIGRlcGVuZGVuY2llc1wiKSkubGVuZ3RoKVxuICAgIHRocm93IG5ldyBFcnJvcihcIlRhc2stc3BlY2lmaWMgTmltYmxlIGRlcGVuZGVuY2llcyByZXF1aXJlIGV4cGxpY2l0IHNvdXJjZSBzdXBwb3J0XCIpO1xuICBmb3IgKGNvbnN0IFtmaWxlLCBieXRlc10gb2YgW1xuICAgIFttYW5pZmVzdCwgbWFuaWZlc3RCeXRlc10sXG4gICAgW2xvY2tGaWxlLCBsb2NrQnl0ZXNdLFxuICBdIGFzIGNvbnN0KVxuICAgIGlmIChzb3VyY2VIYXNoZXNbZmlsZV0gIT09IHNoYTI1NihieXRlcykpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYCR7ZmlsZX0gY2hhbmdlZC4gUmVmcmVzaCB0aGUgTmltYmxlIGxvY2sgYW5kIHZlcmlmaWVkIHNvdXJjZSBpbnZlbnRvcnkgdG9nZXRoZXIuYCk7XG5cbiAgY29uc3QgcGFja2FnZXMgPSBuZXcgTWFwPHN0cmluZywgTG9ja2VkTmltYmxlUGFja2FnZT4oKTtcbiAgZm9yIChjb25zdCBbbmFtZSwgdmFsdWVdIG9mIE9iamVjdC5lbnRyaWVzKHJlY29yZChsb2NrLnBhY2thZ2VzLCBcIk5pbWJsZSBkZXBlbmRlbmN5IGdyYXBoXCIpKSkge1xuICAgIGNvbnN0IGtleSA9IG5vcm1hbGl6ZWRQYWNrYWdlKG5hbWUpO1xuICAgIGNvbnN0IGNhbmRpZGF0ZSA9IGNhbmRpZGF0ZXMuZ2V0KGtleSk7XG4gICAgY29uc3QgZW50cnkgPSByZWNvcmQodmFsdWUsIGBsb2NrZWQgTmltYmxlIHBhY2thZ2UgJHtuYW1lfWApO1xuICAgIGNvbnN0IHZlcnNpb24gPSB0ZXh0KGVudHJ5LnZlcnNpb24sIGB2ZXJzaW9uIG9mICR7bmFtZX1gKTtcbiAgICBjb25zdCB1cmwgPSB0ZXh0KGVudHJ5LnVybCwgYEdpdEh1YiByZXBvc2l0b3J5IGZvciAke25hbWV9YClcbiAgICAgIC5yZXBsYWNlKC9cXC8kLywgXCJcIilcbiAgICAgIC5yZXBsYWNlKC9cXC5naXQkLywgXCJcIik7XG4gICAgaWYgKFxuICAgICAgIWNhbmRpZGF0ZSB8fFxuICAgICAgcGFja2FnZXMuaGFzKGtleSkgfHxcbiAgICAgICF2ZXJzaW9uUGF0dGVybi50ZXN0KHZlcnNpb24pIHx8XG4gICAgICB1cmwgIT09IGNhbmRpZGF0ZS5yZXBvc2l0b3J5IHx8XG4gICAgICBlbnRyeS5kb3dubG9hZE1ldGhvZCAhPT0gXCJnaXRcIiB8fFxuICAgICAgZW50cnkudmNzUmV2aXNpb24gIT09IGNhbmRpZGF0ZS5zb3VyY2UucmV2aXNpb24gfHxcbiAgICAgICFBcnJheS5pc0FycmF5KGVudHJ5LmRlcGVuZGVuY2llcylcbiAgICApXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgb3IgbWlzc2luZyB2ZXJpZmllZCBhcmNoaXZlIGZvciBsb2NrZWQgTmltYmxlIHBhY2thZ2U6ICR7bmFtZX1gKTtcbiAgICBjb25zdCBzaGExID0gdGV4dChyZWNvcmQoZW50cnkuY2hlY2tzdW1zLCBgTmltYmxlIGNoZWNrc3VtcyBmb3IgJHtuYW1lfWApLnNoYTEsIGBOaW1ibGUgY2hlY2tzdW0gZm9yICR7bmFtZX1gKTtcbiAgICBpZiAoIS9eW2EtZjAtOV17NDB9JC8udGVzdChzaGExKSkgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIE5pbWJsZSBjaGVja3N1bSBmb3IgJHtuYW1lfWApO1xuICAgIGNvbnN0IGRlcGVuZGVuY2llcyA9IChlbnRyeS5kZXBlbmRlbmNpZXMgYXMgdW5rbm93bltdKS5tYXAoKGRlcCkgPT4gdGV4dChkZXAsIGBkZXBlbmRlbmN5IG9mICR7bmFtZX1gKSk7XG4gICAgaWYgKG5ldyBTZXQoZGVwZW5kZW5jaWVzLm1hcChub3JtYWxpemVkUGFja2FnZSkpLnNpemUgIT09IGRlcGVuZGVuY2llcy5sZW5ndGgpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYER1cGxpY2F0ZSBOaW1ibGUgZGVwZW5kZW5jeSBvZiAke25hbWV9YCk7XG4gICAgcGFja2FnZXMuc2V0KGtleSwgeyAuLi5jYW5kaWRhdGUsIHZlcnNpb24sIGRlcGVuZGVuY2llcywgc2hhMSB9KTtcbiAgfVxuICBpZiAocGFja2FnZXMuc2l6ZSAhPT0gY2FuZGlkYXRlcy5zaXplKSB0aHJvdyBuZXcgRXJyb3IoXCJOaW1ibGUgc291cmNlIGludmVudG9yeSBoYXMgYW4gYXJjaGl2ZSBhYnNlbnQgZnJvbSB0aGUgbG9ja1wiKTtcbiAgcmV0dXJuIHtcbiAgICBvcmRlcmVkOiBvcmRlcmVkTmltYmxlUGFja2FnZXMocGFja2FnZXMpLFxuICAgIGhhc2hlczogW21hbmlmZXN0Qnl0ZXMsIGxvY2tCeXRlcywgc291cmNlQnl0ZXNdLm1hcChzaGEyNTYpLFxuICB9O1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gdmVyaWZpZWROaW1ibGVUcmVlKGRpcmVjdG9yeTogc3RyaW5nLCBlbnRyeTogTmltYmxlQ2FuZGlkYXRlLCBzaWduYWw6IEFib3J0U2lnbmFsKSB7XG4gIGNvbnN0IHJvb3QgPSBqb2luKGRpcmVjdG9yeSwgZW50cnkuYXJjaGl2ZURpcik7XG4gIGNvbnN0IFt0b3AsIHNpYmxpbmddID0gcmVhZGRpclN5bmMoZGlyZWN0b3J5KTtcbiAgaWYgKHRvcCAhPT0gZW50cnkuYXJjaGl2ZURpciB8fCBzaWJsaW5nIHx8ICFsc3RhdFN5bmMocm9vdCkuaXNEaXJlY3RvcnkoKSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEFyY2hpdmUgZm9yICR7ZW50cnkuc291cmNlLm5hbWV9IGRvZXMgbm90IGNvbnRhaW4gaXRzIGxvY2tlZCByZXZpc2lvbmApO1xuICBjb25zdCBmaWxlczogc3RyaW5nW10gPSBbXTtcbiAgZnVuY3Rpb24gdmlzaXQoYmFzZTogc3RyaW5nLCBwcmVmaXggPSBcIlwiKSB7XG4gICAgc2lnbmFsLnRocm93SWZBYm9ydGVkKCk7XG4gICAgZm9yIChjb25zdCBpdGVtIG9mIHJlYWRkaXJTeW5jKGJhc2UsIHsgd2l0aEZpbGVUeXBlczogdHJ1ZSB9KSkge1xuICAgICAgY29uc3QgbmFtZSA9IHByZWZpeCArIGl0ZW0ubmFtZTtcbiAgICAgIGlmIChpdGVtLmlzRmlsZSgpKSBmaWxlcy5wdXNoKG5hbWUpO1xuICAgICAgZWxzZSBpZiAoaXRlbS5pc0RpcmVjdG9yeSgpKSB2aXNpdChqb2luKGJhc2UsIGl0ZW0ubmFtZSksIG5hbWUgKyBcIi9cIik7XG4gICAgICBlbHNlIHRocm93IG5ldyBFcnJvcihgVW5leHBlY3RlZCBlbnRyeSBpbiBOaW1ibGUgc291cmNlIGFyY2hpdmU6ICR7bmFtZX1gKTtcbiAgICB9XG4gIH1cbiAgdmlzaXQocm9vdCk7XG4gIGNvbnN0IGNoZWNrc3VtID0gY3JlYXRlSGFzaChcInNoYTFcIik7XG4gIGZvciAoY29uc3QgZmlsZSBvZiBmaWxlcy5zb3J0KCkpIHtcbiAgICBjaGVja3N1bS51cGRhdGUoZmlsZSk7XG4gICAgZm9yIGF3YWl0IChjb25zdCBieXRlcyBvZiBjcmVhdGVSZWFkU3RyZWFtKGpvaW4ocm9vdCwgZmlsZSksIHsgc2lnbmFsIH0pKSBjaGVja3N1bS51cGRhdGUoYnl0ZXMgYXMgQnVmZmVyKTtcbiAgfVxuICBjb25zdCBwYXRoID0gam9pbihyb290LCBlbnRyeS5zb3VyY2Uuc3JjRGlyKTtcbiAgaWYgKCFsc3RhdFN5bmMocGF0aCkuaXNEaXJlY3RvcnkoKSkgdGhyb3cgbmV3IEVycm9yKGBNaXNzaW5nIGxvY2tlZCBzb3VyY2UgZGlyZWN0b3J5IGZvciAke2VudHJ5LnNvdXJjZS5uYW1lfWApO1xuICByZXR1cm4geyByb290LCBwYXRoLCBzaGExOiBjaGVja3N1bS5kaWdlc3QoXCJoZXhcIikgfTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGZyb3plbk5pbWJsZVRyZWUoZGlyZWN0b3J5OiBzdHJpbmcsIGVudHJ5OiBMb2NrZWROaW1ibGVQYWNrYWdlLCBzaWduYWw6IEFib3J0U2lnbmFsKSB7XG4gIGNvbnN0IHRyZWUgPSBhd2FpdCB2ZXJpZmllZE5pbWJsZVRyZWUoZGlyZWN0b3J5LCBlbnRyeSwgc2lnbmFsKTtcbiAgaWYgKHRyZWUuc2hhMSAhPT0gZW50cnkuc2hhMSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoYE5pbWJsZSBsb2NrIGNoZWNrc3VtIG1pc21hdGNoIGZvciAke2VudHJ5LnNvdXJjZS5uYW1lfSAke2VudHJ5LnZlcnNpb259YCk7XG4gIHJldHVybiB0cmVlO1xufVxuXG5pbnRlcmZhY2UgUmVxdWlyZW1lbnQge1xuICBuYW1lOiBzdHJpbmc7XG4gIHJhbmdlOiBzdHJpbmc7XG59XG5cbi8qKiBMb2NrIGF1dGhvcmluZyBhY2NlcHRzIGxpdGVyYWwgbWV0YWRhdGEgYW5kIHJlcXVpcmVzIHN0YXRlbWVudHMgd2l0aG91dCBldmFsdWF0aW5nIE5pbVNjcmlwdC4gKi9cbmV4cG9ydCBmdW5jdGlvbiBsaXRlcmFsTmltYmxlTWFuaWZlc3QoZmlsZW5hbWU6IHN0cmluZywgYnl0ZXM6IEJ1ZmZlcikge1xuICBjb25zdCByZXF1aXJlbWVudHM6IFJlcXVpcmVtZW50W10gPSBbXTtcbiAgbGV0IHZlcnNpb246IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgbGV0IHNyY0RpciA9IFwiLlwiO1xuICBmb3IgKGNvbnN0IGxpbmUgb2YgYnl0ZXMudG9TdHJpbmcoXCJ1dGY4XCIpLnNwbGl0KC9cXHI/XFxuLykpIHtcbiAgICBjb25zdCBjb250ZW50ID0gL14oPzpcIig/OlxcXFwufFteXCJcXFxcXSkqXCJ8W15cIiNdKSovLmV4ZWMobGluZSk/LlswXT8udHJpbSgpO1xuICAgIGlmICghY29udGVudCkgY29udGludWU7XG4gICAgY29uc3QgaXRlbSA9IC9eKHZlcnNpb258c3JjRGlyKVxccyo9XFxzKihcIig/OlxcXFwufFteXCJcXFxcXSkqXCIpJC8uZXhlYyhjb250ZW50KTtcbiAgICBpZiAoaXRlbSkge1xuICAgICAgY29uc3QgdmFsdWUgPSB0ZXh0KEpTT04ucGFyc2UoaXRlbVsyXSA/PyBcIlwiKSwgYCR7ZmlsZW5hbWV9IG1hbmlmZXN0IHZhbHVlYCk7XG4gICAgICBpZiAoaXRlbVsxXSA9PT0gXCJ2ZXJzaW9uXCIpIHtcbiAgICAgICAgaWYgKHZlcnNpb24gIT09IHVuZGVmaW5lZCB8fCAhdmVyc2lvblBhdHRlcm4udGVzdCh2YWx1ZSkpXG4gICAgICAgICAgdGhyb3cgbmV3IEVycm9yKGAke2ZpbGVuYW1lfTogZXhwZWN0ZWQgb25lIGV4YWN0IHZlcnNpb25gKTtcbiAgICAgICAgdmVyc2lvbiA9IHZhbHVlO1xuICAgICAgfSBlbHNlIHNyY0RpciA9IHBvcnRhYmxlUGF0aCh2YWx1ZSwgdHJ1ZSk7XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICBjb25zdCByZXF1aXJlcyA9IC9ecmVxdWlyZXNcXHMrKFwiKD86XFxcXC58W15cIlxcXFxdKSpcIig/OlxccyosXFxzKlwiKD86XFxcXC58W15cIlxcXFxdKSpcIikqKSQvLmV4ZWMoY29udGVudCk/LlsxXTtcbiAgICBpZiAocmVxdWlyZXMpIHtcbiAgICAgIGZvciAoY29uc3QgbGl0ZXJhbCBvZiByZXF1aXJlcy5tYXRjaEFsbCgvXCIoPzpcXFxcLnxbXlwiXFxcXF0pKlwiL2cpKSB7XG4gICAgICAgIGNvbnN0IHZhbHVlID0gdGV4dChKU09OLnBhcnNlKGxpdGVyYWxbMF0pLCBgJHtmaWxlbmFtZX0gZGVwZW5kZW5jeWApO1xuICAgICAgICBjb25zdCBtYXRjaCA9IC9eKFtBLVphLXpdW0EtWmEtejAtOV9dKikoLiopJC8uZXhlYyh2YWx1ZS50cmltKCkpO1xuICAgICAgICBpZiAoIW1hdGNoPy5bMV0pIHRocm93IG5ldyBFcnJvcihgJHtmaWxlbmFtZX06IHVuc3VwcG9ydGVkIE5pbWJsZSBkZXBlbmRlbmN5ICR7dmFsdWV9YCk7XG4gICAgICAgIHJlcXVpcmVtZW50cy5wdXNoKHsgbmFtZTogbWF0Y2hbMV0sIHJhbmdlOiBtYXRjaFsyXT8udHJpbSgpID8/IFwiXCIgfSk7XG4gICAgICB9XG4gICAgICBjb250aW51ZTtcbiAgICB9XG5cbiAgICAvLyBUaGVzZSBsaXRlcmFsIGFzc2lnbm1lbnRzIGRlc2NyaWJlIHBhY2thZ2UgbWV0YWRhdGEgb3Igb3V0cHV0IHBhdGhzLlxuICAgIGlmICgvXig/OmF1dGhvcnxkZXNjcmlwdGlvbnxsaWNlbnNlfGJpbkRpcnxiYWNrZW5kKVxccyo9XFxzKlwiKD86XFxcXC58W15cIlxcXFxdKSpcIiQvLnRlc3QoY29udGVudCkpIGNvbnRpbnVlO1xuICAgIGlmIChcbiAgICAgIC9eKD86YmlufGluc3RhbGxEaXJzfGluc3RhbGxFeHR8aW5zdGFsbEZpbGVzfHNraXBEaXJzfHNraXBFeHR8c2tpcEZpbGVzKVxccyo9XFxzKkA/XFxbKD86XCIoPzpcXFxcLnxbXlwiXFxcXF0pKlwiXFxzKiw/XFxzKikqXFxdJC8udGVzdChcbiAgICAgICAgY29udGVudCxcbiAgICAgIClcbiAgICApXG4gICAgICBjb250aW51ZTtcbiAgICBpZiAoXG4gICAgICAvXm5hbWVkQmluXFxzKj1cXHMqXFx7XFxzKlwiW15cIlxcXFxdKlwiXFxzKjpcXHMqXCJbXlwiXFxcXF0qXCIoPzpcXHMqLFxccypcIlteXCJcXFxcXSpcIlxccyo6XFxzKlwiW15cIlxcXFxdKlwiKSpcXHMqXFx9XFwudG9UYWJsZSQvLnRlc3QoY29udGVudClcbiAgICApXG4gICAgICBjb250aW51ZTtcbiAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICBgJHtmaWxlbmFtZX06IGd1YXJkZWQgTmltYmxlIGxvY2sgYXV0aG9yaW5nIHJlcXVpcmVzIGxpdGVyYWwgdG9wLWxldmVsIG1ldGFkYXRhIGFuZCByZXF1aXJlcyBzdGF0ZW1lbnRzYCxcbiAgICApO1xuICB9XG4gIGlmICh2ZXJzaW9uID09PSB1bmRlZmluZWQpIHRocm93IG5ldyBFcnJvcihgJHtmaWxlbmFtZX06IG1pc3NpbmcgcGFja2FnZSB2ZXJzaW9uYCk7XG4gIHJldHVybiB7IHZlcnNpb24sIHNyY0RpciwgcmVxdWlyZW1lbnRzIH07XG59XG5cbmZ1bmN0aW9uIHJlc29sdmVSZXF1aXJlbWVudChyZXF1aXJlbWVudDogUmVxdWlyZW1lbnQsIHZlcnNpb246IHN0cmluZykge1xuICBpZiAoIXJlcXVpcmVtZW50LnJhbmdlKSByZXR1cm47XG4gIGZvciAoY29uc3QgcGFydCBvZiByZXF1aXJlbWVudC5yYW5nZS5zcGxpdChcIiYmXCIpKSB7XG4gICAgY29uc3QgbWF0Y2ggPSAvXlxccyooPj18PD18PT18Pnw8KT9cXHMqKFxcZCtcXC5cXGQrXFwuXFxkKylcXHMqJC8uZXhlYyhwYXJ0KTtcbiAgICBpZiAoIW1hdGNoPy5bMl0pIHRocm93IG5ldyBFcnJvcihgVW5zdXBwb3J0ZWQgTmltYmxlIHZlcnNpb24gcmFuZ2U6ICR7cmVxdWlyZW1lbnQubmFtZX0gJHtyZXF1aXJlbWVudC5yYW5nZX1gKTtcbiAgICBjb25zdCBvcmRlciA9IHZlcnNpb24ubG9jYWxlQ29tcGFyZShtYXRjaFsyXSwgXCJlblwiLCB7IG51bWVyaWM6IHRydWUgfSk7XG4gICAgY29uc3Qgc2F0aXNmaWVzID0geyBcIj09XCI6IG9yZGVyID09PSAwLCBcIj49XCI6IG9yZGVyID49IDAsIFwiPD1cIjogb3JkZXIgPD0gMCwgXCI+XCI6IG9yZGVyID4gMCwgXCI8XCI6IG9yZGVyIDwgMCB9O1xuICAgIGlmIChzYXRpc2ZpZXNbKG1hdGNoWzFdID8/IFwiPT1cIikgYXMga2V5b2YgdHlwZW9mIHNhdGlzZmllc10pIGNvbnRpbnVlO1xuICAgIHRocm93IG5ldyBFcnJvcihgTmltYmxlIGRlcGVuZGVuY3kgJHtyZXF1aXJlbWVudC5uYW1lfSAke3JlcXVpcmVtZW50LnJhbmdlfSBkb2VzIG5vdCBhY2NlcHQgdmVyc2lvbiAke3ZlcnNpb259YCk7XG4gIH1cbn1cblxuZXhwb3J0IHR5cGUgUmVzb2x2ZWROaW1ibGVDYW5kaWRhdGUgPSBPbWl0PExvY2tlZE5pbWJsZVBhY2thZ2UsIFwiZGVwZW5kZW5jaWVzXCI+ICYgeyByZXF1aXJlbWVudHM6IFJlcXVpcmVtZW50W10gfTtcblxuZXhwb3J0IGZ1bmN0aW9uIHJlc29sdmVOaW1ibGVHcmFwaChcbiAgbWFuaWZlc3Q6IFJldHVyblR5cGU8dHlwZW9mIGxpdGVyYWxOaW1ibGVNYW5pZmVzdD4sXG4gIHZlcmlmaWVkOiBSZWFkb25seU1hcDxzdHJpbmcsIFJlc29sdmVkTmltYmxlQ2FuZGlkYXRlPixcbiAgbmltVmVyc2lvbjogc3RyaW5nLFxuKSB7XG4gIGZ1bmN0aW9uIHJlc29sdmUocmVxdWlyZW1lbnRzOiBSZXF1aXJlbWVudFtdKSB7XG4gICAgY29uc3QgZGVwZW5kZW5jaWVzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gICAgZm9yIChjb25zdCByZXF1aXJlbWVudCBvZiByZXF1aXJlbWVudHMpIHtcbiAgICAgIGNvbnN0IGtleSA9IG5vcm1hbGl6ZWRQYWNrYWdlKHJlcXVpcmVtZW50Lm5hbWUpO1xuICAgICAgaWYgKGtleSA9PT0gXCJuaW1cIikge1xuICAgICAgICByZXNvbHZlUmVxdWlyZW1lbnQocmVxdWlyZW1lbnQsIG5pbVZlcnNpb24pO1xuICAgICAgICBjb250aW51ZTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IGNhbmRpZGF0ZSA9IHZlcmlmaWVkLmdldChrZXkpO1xuICAgICAgaWYgKCFjYW5kaWRhdGUpIHRocm93IG5ldyBFcnJvcihgTm8gcmV2aWV3ZWQgR2l0SHViIGFyY2hpdmUgZGVjbGFyZWQgZm9yIE5pbWJsZSBkZXBlbmRlbmN5ICR7cmVxdWlyZW1lbnQubmFtZX1gKTtcbiAgICAgIHJlc29sdmVSZXF1aXJlbWVudChyZXF1aXJlbWVudCwgY2FuZGlkYXRlLnZlcnNpb24pO1xuICAgICAgZGVwZW5kZW5jaWVzLmFkZChjYW5kaWRhdGUuc291cmNlLm5hbWUpO1xuICAgIH1cbiAgICByZXR1cm4gWy4uLmRlcGVuZGVuY2llc107XG4gIH1cbiAgY29uc3QgcGFja2FnZXMgPSBuZXcgTWFwKFxuICAgIFsuLi52ZXJpZmllZF0ubWFwKFxuICAgICAgKFtrZXksIGNhbmRpZGF0ZV0pID0+IFtrZXksIHsgLi4uY2FuZGlkYXRlLCBkZXBlbmRlbmNpZXM6IHJlc29sdmUoY2FuZGlkYXRlLnJlcXVpcmVtZW50cykgfV0gYXMgY29uc3QsXG4gICAgKSxcbiAgKTtcbiAgY29uc3Qgb3JkZXJlZCA9IG9yZGVyZWROaW1ibGVQYWNrYWdlcyhwYWNrYWdlcywgcmVzb2x2ZShtYW5pZmVzdC5yZXF1aXJlbWVudHMpLm1hcChub3JtYWxpemVkUGFja2FnZSkpO1xuICBpZiAob3JkZXJlZC5sZW5ndGggIT09IHZlcmlmaWVkLnNpemUpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiUmVtb3ZlIE5pbWJsZSBzb3VyY2UgZGVjbGFyYXRpb25zIHRoYXQgYXJlIG91dHNpZGUgdGhlIHJlc29sdmVkIGdyYXBoXCIpO1xuICByZXR1cm4gb3JkZXJlZDtcbn1cbiJdLCJtYXBwaW5ncyI6Ijs7O0FBQUEsU0FBUyxpQkFBaUI7QUFDMUIsU0FBUyxjQUFBQSxtQkFBa0I7QUFDM0IsU0FBUyxvQkFBQUMsbUJBQWtCLG1CQUFtQixXQUFXLGFBQWEsY0FBYyxjQUFjO0FBQ2xHLFNBQVMsY0FBYztBQUN2QixTQUFTLGNBQUFDLGFBQVksUUFBQUMsYUFBWTtBQUNqQyxTQUFTLGlCQUFpQjtBQUMxQixTQUFTLGdCQUFnQjtBQUN6QixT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QU0sR0FBRztBQUM1QixRQUNFLE1BQU0sQ0FBQyxNQUFNLE1BQU0sY0FDbkIsTUFBTSxLQUFLLENBQUMsU0FBUyxDQUFDLFFBQVEsU0FBUyxPQUFPLFNBQVMsUUFBUSxLQUFLLFNBQVMsR0FBRyxLQUFLLG9CQUFvQixJQUFJLENBQUMsS0FDOUcsUUFBUSxJQUFJLEtBQUssWUFBWSxDQUFDLEtBQzlCLFFBQVEsUUFBUTtBQUVoQixZQUFNLElBQUksTUFBTSxrQ0FBa0MsWUFBTTtBQUMxRCxZQUFRLElBQUksS0FBSyxZQUFZLEdBQUcsT0FBTyxDQUFDLE1BQU0sR0FBRztBQUFBLEVBQ25EO0FBQ0EsYUFBVyxRQUFRLFFBQVEsS0FBSyxHQUFHO0FBQ2pDLFVBQU0sUUFBUSxLQUFLLE1BQU0sR0FBRztBQUM1QixXQUFPLE1BQU0sSUFBSSxLQUFLLE1BQU07QUFDMUIsVUFBSSxRQUFRLElBQUksTUFBTSxLQUFLLEdBQUcsQ0FBQyxNQUFNLE1BQU8sT0FBTSxJQUFJLE1BQU0sNENBQTRDLFlBQU07QUFBQSxFQUNsSDtBQUNBLFNBQU8sZUFBZTtBQUN0QixNQUFJLE9BQU8sQ0FBQyxhQUFhLG1CQUFtQix5QkFBeUIsVUFBVSxLQUFLLE1BQU0sSUFBSSxHQUFHLE1BQU07QUFDdkcsVUFBUSxNQUFNLGlCQUFpQixNQUFNLE9BQU8sTUFBTSxHQUFHO0FBQ3ZEO0FBRUEsSUFBTSxFQUFFLFFBQVEsSUFBSSxtQkFBbUIsUUFBUSxJQUFJLENBQUM7QUFDcEQsSUFBTSxVQUFVLFlBQVlGLE1BQUssT0FBTyxHQUFHLHdCQUF3QixDQUFDO0FBQ3BFLElBQUk7QUFDRixRQUFNLFFBQVEsQ0FBQztBQUNmLGFBQVcsU0FBUyxRQUFTLE9BQU0sS0FBSyxNQUFNLFlBQVksT0FBTyxPQUFPLENBQUM7QUFDekUsUUFBTSxNQUFNO0FBQUEsSUFDVixHQUFHLFFBQVE7QUFBQSxJQUNYLHFCQUFxQkEsTUFBSyxTQUFTLE9BQU87QUFBQSxJQUMxQyxvQkFBb0I7QUFBQSxJQUNwQiw2QkFBNkIsS0FBSyxVQUFVLEtBQUs7QUFBQSxJQUNqRCwwQkFBMEJBLE1BQUssUUFBUSxLQUFLO0FBQUEsRUFDOUM7QUFDQSxNQUFJLFFBQVEsVUFBVSxDQUFDLHFCQUFxQixTQUFTLEdBQUcsR0FBRztBQUMzRCxNQUFJLFFBQVEsVUFBVSxDQUFDLDhCQUE4QkEsTUFBSyxRQUFRLEtBQUssQ0FBQyxHQUFHLEdBQUc7QUFDaEYsVUFBRTtBQUNBLFNBQU8sU0FBUyxFQUFFLFdBQVcsTUFBTSxPQUFPLEtBQUssQ0FBQztBQUNsRDsiLCJuYW1lcyI6WyJjcmVhdGVIYXNoIiwiY3JlYXRlUmVhZFN0cmVhbSIsImlzQWJzb2x1dGUiLCJqb2luIiwicmVwb3NpdG9yeSIsIm9yZGVyZWQiLCJzaWduYWwiLCJpc0Fic29sdXRlIiwic2NyYXRjaCIsImpvaW4iLCJjcmVhdGVIYXNoIiwiY3JlYXRlUmVhZFN0cmVhbSJdLCJmaWxlIjoiZXhhbXBsZXMvbGFuZ3VhZ2VzL25pbS9zY3JpcHRzL21hbmFnZWQtcmVsZWFzZS5tanMifQ==
