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
import { closeSync, constants, fstatSync, openSync, readSync, createReadStream, lstatSync, readdirSync } from "node:fs";
import { isAbsolute, join, win32 } from "node:path";
var lockFile = "nimble.lock";
var sourcesFile = "managed-extra-inputs.json";
var inputLimit = 4 * 1024 * 1024;
var gitArchive = /^https:\/\/codeload\.github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/tar\.gz\/([a-f0-9]{40})$/;
var versionPattern = /^\d+\.\d+\.\d+$/;
function nimbleBytes(root, file) {
  const path = join(root, file);
  const descriptor = openSync(
    path,
    constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK),
  );
  try {
    const info = fstatSync(descriptor);
    const leaf = lstatSync(path);
    if (!info.isFile() || !leaf.isFile() || leaf.dev !== info.dev || leaf.ino !== info.ino || info.size > inputLimit)
      throw new Error("Invalid Nimble input: " + file);
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(descriptor, bytes, offset, bytes.length - offset, null);
      if (!count) throw new Error("Truncated Nimble input: " + file);
      offset += count;
    }
    if (fstatSync(descriptor).size !== info.size) throw new Error("Changed Nimble input: " + file);
    return bytes;
  } finally {
    closeSync(descriptor);
  }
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtcmVsZWFzZS5tdHMiLCIuLi8uLi8uLi8uLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9uaW1ibGUtaW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBzcGF3blN5bmMgfSBmcm9tIFwibm9kZTpjaGlsZF9wcm9jZXNzXCI7XG5pbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSBcIm5vZGU6Y3J5cHRvXCI7XG5pbXBvcnQgeyBjcmVhdGVSZWFkU3RyZWFtLCBjcmVhdGVXcml0ZVN0cmVhbSwgbWtkaXJTeW5jLCBta2R0ZW1wU3luYywgcmVhbHBhdGhTeW5jLCBybVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgdG1wZGlyIH0gZnJvbSBcIm5vZGU6b3NcIjtcbmltcG9ydCB7IGlzQWJzb2x1dGUsIGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBUcmFuc2Zvcm0gfSBmcm9tIFwibm9kZTpzdHJlYW1cIjtcbmltcG9ydCB7IHBpcGVsaW5lIH0gZnJvbSBcIm5vZGU6c3RyZWFtL3Byb21pc2VzXCI7XG5pbXBvcnQgeyBjcmVhdGVHdW56aXAgfSBmcm9tIFwibm9kZTp6bGliXCI7XG5pbXBvcnQge1xuICBmcm96ZW5OaW1ibGVJbnB1dHMsXG4gIGZyb3plbk5pbWJsZVRyZWUsXG4gIGhhc0NvbnRyb2xDaGFyYWN0ZXIsXG59IGZyb20gXCIuLi8uLi8uLi8uLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9uaW1ibGUtaW5wdXRzLm10c1wiO1xuXG5jb25zdCBpbnB1dHMgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0hFQ0tfSU5QVVRTO1xuY29uc3QgY29tcGlsZXIgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0M7XG5jb25zdCBvdXRwdXQgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfUkVMRUFTRV9PVVRQVVQ7XG5pZiAoIWlucHV0cyB8fCAhaXNBYnNvbHV0ZShpbnB1dHMpIHx8ICFjb21waWxlciB8fCAhaXNBYnNvbHV0ZShjb21waWxlcikgfHwgIW91dHB1dCB8fCAhaXNBYnNvbHV0ZShvdXRwdXQpKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgbWFuYWdlZCBOaW0gcmVsZWFzZSByZXF1aXJlcyBhIHJlYWxpemVkIHNvdXJjZSByZXBvc2l0b3J5LCBDIGNvbXBpbGVyLCBhbmQgcmVsZWFzZSBvdXRwdXRcIik7XG5cbmNvbnN0IHJlcG9zaXRvcnkgPSBpbnB1dHM7XG5jb25zdCBzaWduYWwgPSBBYm9ydFNpZ25hbC50aW1lb3V0KDEwICogNjAgKiAxMDAwKTtcbmNvbnN0IGFyY2hpdmVMaW1pdCA9IDI1NiAqIDEwMjQgKiogMjtcbmNvbnN0IHRhckxpbWl0ID0gMTAyNCAqKiAzO1xuXG5mdW5jdGlvbiBydW4oZXhlY3V0YWJsZTogc3RyaW5nLCBhcmdzOiBzdHJpbmdbXSwgZW52OiBOb2RlSlMuUHJvY2Vzc0VudiA9IHByb2Nlc3MuZW52LCBjYXB0dXJlID0gZmFsc2UpIHtcbiAgY29uc3QgcmVzdWx0ID0gc3Bhd25TeW5jKGV4ZWN1dGFibGUsIGFyZ3MsIHtcbiAgICBlbmNvZGluZzogXCJ1dGY4XCIsXG4gICAgc3RkaW86IGNhcHR1cmUgPyBbXCJpZ25vcmVcIiwgXCJwaXBlXCIsIFwicGlwZVwiXSA6IFwiaW5oZXJpdFwiLFxuICAgIG1heEJ1ZmZlcjogMTYgKiAxMDI0ICoqIDIsXG4gICAgdGltZW91dDogMTAgKiA2MCAqIDEwMDAsXG4gICAgZW52LFxuICB9KTtcbiAgaWYgKHJlc3VsdC5lcnJvcikgdGhyb3cgcmVzdWx0LmVycm9yO1xuICBpZiAocmVzdWx0LnN0YXR1cyAhPT0gMClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXG4gICAgICBgJHtleGVjdXRhYmxlfSBleGl0ZWQgd2l0aCAke1N0cmluZyhyZXN1bHQuc2lnbmFsID8/IHJlc3VsdC5zdGF0dXMpfTogJHtjYXB0dXJlID8gcmVzdWx0LnN0ZGVyciA6IFwiXCJ9YCxcbiAgICApO1xuICByZXR1cm4gcmVzdWx0LnN0ZG91dDtcbn1cblxuZnVuY3Rpb24gbGltaXQobWF4aW11bTogbnVtYmVyLCBoYXNoPzogaW1wb3J0KFwibm9kZTpjcnlwdG9cIikuSGFzaCkge1xuICBsZXQgYnl0ZXMgPSAwO1xuICByZXR1cm4gbmV3IFRyYW5zZm9ybSh7XG4gICAgdHJhbnNmb3JtKGNodW5rOiBCdWZmZXIsIF9lbmNvZGluZywgZG9uZSkge1xuICAgICAgYnl0ZXMgKz0gY2h1bmsubGVuZ3RoO1xuICAgICAgaWYgKGJ5dGVzID4gbWF4aW11bSkge1xuICAgICAgICBkb25lKG5ldyBFcnJvcihcIk5pbWJsZSBhcmNoaXZlIGV4Y2VlZHMgdGhlIGJ5dGUgbGltaXRcIikpO1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBoYXNoPy51cGRhdGUoY2h1bmspO1xuICAgICAgZG9uZShudWxsLCBjaHVuayk7XG4gICAgfSxcbiAgfSk7XG59XG5cbmFzeW5jIGZ1bmN0aW9uIG1hdGVyaWFsaXplKFxuICBlbnRyeTogaW1wb3J0KFwiLi4vLi4vLi4vLi4vYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvbmltYmxlLWlucHV0cy5tdHNcIikuTG9ja2VkTmltYmxlUGFja2FnZSxcbiAgc2NyYXRjaDogc3RyaW5nLFxuKSB7XG4gIGNvbnN0IGFyY2hpdmUgPSBqb2luKHNjcmF0Y2gsIGAke2VudHJ5LnNvdXJjZS5uYW1lfS50YXIuZ3pgKTtcbiAgY29uc3QgdHJlZSA9IGpvaW4oc2NyYXRjaCwgZW50cnkuc291cmNlLm5hbWUpO1xuICBjb25zdCB0YXIgPSBqb2luKHNjcmF0Y2gsIGAke2VudHJ5LnNvdXJjZS5uYW1lfS50YXJgKTtcbiAgbWtkaXJTeW5jKHRyZWUpO1xuICBjb25zdCBkaWdlc3QgPSBjcmVhdGVIYXNoKFwic2hhMjU2XCIpO1xuICAvLyBGaXhlZC1vdXRwdXQgcmVwb3NpdG9yaWVzIG1heSBwb2ludCB0byBzeW1saW5rcyBpbiB0aGVpciBzdG9yZS4gSGFzaCB0aGUgZXhhY3QgcHJpdmF0ZSBjb3B5IHdyaXR0ZW4gZm9yIGV4dHJhY3Rpb24uXG4gIGNvbnN0IHNvdXJjZSA9IHJlYWxwYXRoU3luYyhqb2luKHJlcG9zaXRvcnksIGVudHJ5LnNvdXJjZS5kZXN0aW5hdGlvbikpO1xuICBhd2FpdCBwaXBlbGluZShjcmVhdGVSZWFkU3RyZWFtKHNvdXJjZSksIGxpbWl0KGFyY2hpdmVMaW1pdCwgZGlnZXN0KSwgY3JlYXRlV3JpdGVTdHJlYW0oYXJjaGl2ZSwgeyBmbGFnczogXCJ3eFwiIH0pLCB7XG4gICAgc2lnbmFsLFxuICB9KTtcbiAgaWYgKGBzaGEyNTYtJHtkaWdlc3QuZGlnZXN0KFwiYmFzZTY0XCIpfWAgIT09IGVudHJ5LnNvdXJjZS5oYXNoKVxuICAgIHRocm93IG5ldyBFcnJvcihgTWFuYWdlZCBOaW1ibGUgYXJjaGl2ZSBmYWlsZWQgU0hBLTI1NiB2ZXJpZmljYXRpb246ICR7ZW50cnkuc291cmNlLm5hbWV9YCk7XG4gIGF3YWl0IHBpcGVsaW5lKGNyZWF0ZVJlYWRTdHJlYW0oYXJjaGl2ZSksIGNyZWF0ZUd1bnppcCgpLCBsaW1pdCh0YXJMaW1pdCksIGNyZWF0ZVdyaXRlU3RyZWFtKHRhciwgeyBmbGFnczogXCJ3eFwiIH0pLCB7XG4gICAgc2lnbmFsLFxuICB9KTtcblxuICAvLyBUaGUgbWFuYWdlZCByZWNpcGVzIHN1cHBseSBHTlUgdGFyLiBJbnNwZWN0IGl0cyByZXNvbHZlZCBtZW1iZXIgbGlzdGluZyBiZWZvcmUgZXh0cmFjdGlvbi5cbiAgY29uc3QgdGFyRW52ID0geyBQQVRIOiBwcm9jZXNzLmVudi5QQVRILCBMQ19BTEw6IFwiQ1wiLCBUWjogXCJVVENcIiB9O1xuICBjb25zdCBsaXN0aW5nID0gcnVuKFxuICAgIFwidGFyXCIsXG4gICAgW1wiLS1saXN0XCIsIFwiLS12ZXJib3NlXCIsIFwiLS1udW1lcmljLW93bmVyXCIsIFwiLS1mdWxsLXRpbWVcIiwgXCItLXF1b3Rpbmctc3R5bGU9Y1wiLCBcIi0tZmlsZVwiLCB0YXJdLFxuICAgIHRhckVudixcbiAgICB0cnVlLFxuICApO1xuICBjb25zdCBtZW1iZXJzID0gbmV3IE1hcDxzdHJpbmcsIGJvb2xlYW4+KCk7XG4gIGZvciAoY29uc3QgbGluZSBvZiBsaXN0aW5nLnRyaW1FbmQoKS5zcGxpdChcIlxcblwiKSkge1xuICAgIGNvbnN0IG1lbWJlciA9IC9eKFtkLV0pXFxTKlxccytcXGQrXFwvXFxkK1xccytcXGQrXFxzK1xcUytcXHMrXFxTK1xccytcIihbXlwiXFxcXF0rKVwiJC8uZXhlYyhsaW5lKTtcbiAgICBpZiAoIW1lbWJlcj8uWzJdKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmV4cGVjdGVkIHR5cGUgb3IgcGF0aCBpbiBOaW1ibGUgYXJjaGl2ZVwiKTtcbiAgICBjb25zdCBwYXRoID0gbWVtYmVyWzJdLnJlcGxhY2UoL1xcLyQvLCBcIlwiKTtcbiAgICBjb25zdCBwYXJ0cyA9IHBhdGguc3BsaXQoXCIvXCIpO1xuICAgIGlmIChcbiAgICAgIHBhcnRzWzBdICE9PSBlbnRyeS5hcmNoaXZlRGlyIHx8XG4gICAgICBwYXJ0cy5zb21lKChwYXJ0KSA9PiAhcGFydCB8fCBwYXJ0ID09PSBcIi5cIiB8fCBwYXJ0ID09PSBcIi4uXCIgfHwgcGFydC5pbmNsdWRlcyhcIjpcIikgfHwgaGFzQ29udHJvbENoYXJhY3RlcihwYXJ0KSkgfHxcbiAgICAgIG1lbWJlcnMuaGFzKHBhdGgudG9Mb3dlckNhc2UoKSkgfHxcbiAgICAgIG1lbWJlcnMuc2l6ZSA+PSAzMjc2OFxuICAgIClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBOaW1ibGUgYXJjaGl2ZSBtZW1iZXI6ICR7cGF0aH1gKTtcbiAgICBtZW1iZXJzLnNldChwYXRoLnRvTG93ZXJDYXNlKCksIG1lbWJlclsxXSA9PT0gXCJkXCIpO1xuICB9XG4gIGZvciAoY29uc3QgcGF0aCBvZiBtZW1iZXJzLmtleXMoKSkge1xuICAgIGNvbnN0IHBhcnRzID0gcGF0aC5zcGxpdChcIi9cIik7XG4gICAgd2hpbGUgKHBhcnRzLnBvcCgpICYmIHBhcnRzLmxlbmd0aClcbiAgICAgIGlmIChtZW1iZXJzLmdldChwYXJ0cy5qb2luKFwiL1wiKSkgPT09IGZhbHNlKSB0aHJvdyBuZXcgRXJyb3IoYE5pbWJsZSBhcmNoaXZlIG1lbWJlciBoYXMgYSBmaWxlIHBhcmVudDogJHtwYXRofWApO1xuICB9XG4gIHNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICBydW4oXCJ0YXJcIiwgW1wiLS1leHRyYWN0XCIsIFwiLS1uby1zYW1lLW93bmVyXCIsIFwiLS1uby1zYW1lLXBlcm1pc3Npb25zXCIsIFwiLS1maWxlXCIsIHRhciwgXCItQ1wiLCB0cmVlXSwgdGFyRW52KTtcbiAgcmV0dXJuIChhd2FpdCBmcm96ZW5OaW1ibGVUcmVlKHRyZWUsIGVudHJ5LCBzaWduYWwpKS5wYXRoO1xufVxuXG5jb25zdCB7IG9yZGVyZWQgfSA9IGZyb3plbk5pbWJsZUlucHV0cyhwcm9jZXNzLmN3ZCgpKTtcbmNvbnN0IHNjcmF0Y2ggPSBta2R0ZW1wU3luYyhqb2luKHRtcGRpcigpLCBcIndvcmtiZW5jaC1uaW0tcmVsZWFzZS1cIikpO1xudHJ5IHtcbiAgY29uc3QgcGF0aHMgPSBbXTtcbiAgZm9yIChjb25zdCBlbnRyeSBvZiBvcmRlcmVkKSBwYXRocy5wdXNoKGF3YWl0IG1hdGVyaWFsaXplKGVudHJ5LCBzY3JhdGNoKSk7XG4gIGNvbnN0IGVudiA9IHtcbiAgICAuLi5wcm9jZXNzLmVudixcbiAgICBXT1JLQkVOQ0hfQlVJTERfRElSOiBqb2luKHNjcmF0Y2gsIFwiYnVpbGRcIiksXG4gICAgV09SS0JFTkNIX0NPTVBJTEVSOiBcImdjY1wiLFxuICAgIFdPUktCRU5DSF9OSU1fUEFDS0FHRV9QQVRIUzogSlNPTi5zdHJpbmdpZnkocGF0aHMpLFxuICAgIFdPUktCRU5DSF9SRUxFQVNFX09VVFBVVDogam9pbihvdXRwdXQsIFwiYmluXCIpLFxuICB9O1xuICBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1wic2NyaXB0cy9jaGVjay5tanNcIiwgXCJyZWxlYXNlXCJdLCBlbnYpO1xuICBydW4ocHJvY2Vzcy5leGVjUGF0aCwgW1wic2NyaXB0cy9yZWxlYXNlLXZlcmlmeS5tanNcIiwgam9pbihvdXRwdXQsIFwiYmluXCIpXSwgZW52KTtcbn0gZmluYWxseSB7XG4gIHJtU3luYyhzY3JhdGNoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG59XG4iLCJpbXBvcnQgeyBjcmVhdGVIYXNoIH0gZnJvbSBcIm5vZGU6Y3J5cHRvXCI7XG5pbXBvcnQgeyBjbG9zZVN5bmMsIGNvbnN0YW50cywgZnN0YXRTeW5jLCBvcGVuU3luYywgcmVhZFN5bmMsIGNyZWF0ZVJlYWRTdHJlYW0sIGxzdGF0U3luYywgcmVhZGRpclN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgaXNBYnNvbHV0ZSwgam9pbiwgd2luMzIgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5cbmV4cG9ydCBjb25zdCBsb2NrRmlsZSA9IFwibmltYmxlLmxvY2tcIjtcbmV4cG9ydCBjb25zdCBzb3VyY2VzRmlsZSA9IFwibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiO1xuY29uc3QgaW5wdXRMaW1pdCA9IDQgKiAxMDI0ICogMTAyNDtcbmNvbnN0IGdpdEFyY2hpdmUgPSAvXmh0dHBzOlxcL1xcL2NvZGVsb2FkXFwuZ2l0aHViXFwuY29tXFwvKFtBLVphLXowLTlfLi1dKylcXC8oW0EtWmEtejAtOV8uLV0rKVxcL3RhclxcLmd6XFwvKFthLWYwLTldezQwfSkkLztcbmNvbnN0IHZlcnNpb25QYXR0ZXJuID0gL15cXGQrXFwuXFxkK1xcLlxcZCskLztcblxuZXhwb3J0IGludGVyZmFjZSBOaW1ibGVTb3VyY2Uge1xuICBuYW1lOiBzdHJpbmc7XG4gIHJldmlzaW9uOiBzdHJpbmc7XG4gIHNyY0Rpcjogc3RyaW5nO1xuICB1cmw6IHN0cmluZztcbiAgaGFzaDogc3RyaW5nO1xuICBkZXN0aW5hdGlvbjogc3RyaW5nO1xufVxuXG5leHBvcnQgaW50ZXJmYWNlIE5pbWJsZUNhbmRpZGF0ZSB7XG4gIHNvdXJjZTogTmltYmxlU291cmNlO1xuICByZXBvc2l0b3J5OiBzdHJpbmc7XG4gIGFyY2hpdmVEaXI6IHN0cmluZztcbiAgc2hhMjU2OiBzdHJpbmc7XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgTG9ja2VkTmltYmxlUGFja2FnZSBleHRlbmRzIE5pbWJsZUNhbmRpZGF0ZSB7XG4gIHZlcnNpb246IHN0cmluZztcbiAgZGVwZW5kZW5jaWVzOiBzdHJpbmdbXTtcbiAgc2hhMTogc3RyaW5nO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbmltYmxlQnl0ZXMocm9vdDogc3RyaW5nLCBmaWxlOiBzdHJpbmcpIHtcbiAgY29uc3QgcGF0aCA9IGpvaW4ocm9vdCwgZmlsZSk7XG4gIGNvbnN0IGRlc2NyaXB0b3IgPSBvcGVuU3luYyhcbiAgICBwYXRoLFxuICAgIGNvbnN0YW50cy5PX1JET05MWSB8IChwcm9jZXNzLnBsYXRmb3JtID09PSBcIndpbjMyXCIgPyAwIDogY29uc3RhbnRzLk9fTk9GT0xMT1cgfCBjb25zdGFudHMuT19OT05CTE9DSyksXG4gICk7XG4gIHRyeSB7XG4gICAgY29uc3QgaW5mbyA9IGZzdGF0U3luYyhkZXNjcmlwdG9yKTtcbiAgICBjb25zdCBsZWFmID0gbHN0YXRTeW5jKHBhdGgpO1xuICAgIGlmICghaW5mby5pc0ZpbGUoKSB8fCAhbGVhZi5pc0ZpbGUoKSB8fCBsZWFmLmRldiAhPT0gaW5mby5kZXYgfHwgbGVhZi5pbm8gIT09IGluZm8uaW5vIHx8IGluZm8uc2l6ZSA+IGlucHV0TGltaXQpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgTmltYmxlIGlucHV0OiBgICsgZmlsZSk7XG4gICAgY29uc3QgYnl0ZXMgPSBCdWZmZXIuYWxsb2MoaW5mby5zaXplKTtcbiAgICBsZXQgb2Zmc2V0ID0gMDtcbiAgICB3aGlsZSAob2Zmc2V0IDwgYnl0ZXMubGVuZ3RoKSB7XG4gICAgICBjb25zdCBjb3VudCA9IHJlYWRTeW5jKGRlc2NyaXB0b3IsIGJ5dGVzLCBvZmZzZXQsIGJ5dGVzLmxlbmd0aCAtIG9mZnNldCwgbnVsbCk7XG4gICAgICBpZiAoIWNvdW50KSB0aHJvdyBuZXcgRXJyb3IoXCJUcnVuY2F0ZWQgTmltYmxlIGlucHV0OiBcIiArIGZpbGUpO1xuICAgICAgb2Zmc2V0ICs9IGNvdW50O1xuICAgIH1cbiAgICBpZiAoZnN0YXRTeW5jKGRlc2NyaXB0b3IpLnNpemUgIT09IGluZm8uc2l6ZSkgdGhyb3cgbmV3IEVycm9yKFwiQ2hhbmdlZCBOaW1ibGUgaW5wdXQ6IFwiICsgZmlsZSk7XG4gICAgcmV0dXJuIGJ5dGVzO1xuICB9IGZpbmFsbHkge1xuICAgIGNsb3NlU3luYyhkZXNjcmlwdG9yKTtcbiAgfVxufVxuXG5leHBvcnQgZnVuY3Rpb24gc2hhMjU2KGJ5dGVzOiBCdWZmZXIpIHtcbiAgcmV0dXJuIGNyZWF0ZUhhc2goXCJzaGEyNTZcIikudXBkYXRlKGJ5dGVzKS5kaWdlc3QoXCJoZXhcIik7XG59XG5cbmZ1bmN0aW9uIHJlY29yZCh2YWx1ZTogdW5rbm93biwgbmFtZTogc3RyaW5nKTogUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xuICBpZiAoIXZhbHVlIHx8IHR5cGVvZiB2YWx1ZSAhPT0gXCJvYmplY3RcIiB8fCBBcnJheS5pc0FycmF5KHZhbHVlKSkgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkICR7bmFtZX1gKTtcbiAgcmV0dXJuIHZhbHVlIGFzIFJlY29yZDxzdHJpbmcsIHVua25vd24+O1xufVxuXG5mdW5jdGlvbiB0ZXh0KHZhbHVlOiB1bmtub3duLCBuYW1lOiBzdHJpbmcpIHtcbiAgaWYgKHR5cGVvZiB2YWx1ZSAhPT0gXCJzdHJpbmdcIikgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkICR7bmFtZX1gKTtcbiAgcmV0dXJuIHZhbHVlO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbm9ybWFsaXplZFBhY2thZ2UobmFtZTogc3RyaW5nKSB7XG4gIGlmICghL15bQS1aYS16XVtBLVphLXowLTlfXXswLDc5fSQvLnRlc3QobmFtZSkgfHwgL14oPzpjb258cHJufGF1eHxudWx8Y29tWzEtOV18bHB0WzEtOV0pJC9pLnRlc3QobmFtZSkpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIE5pbWJsZSBwYWNrYWdlIG5hbWU6ICR7bmFtZX1gKTtcbiAgcmV0dXJuIG5hbWUudG9Mb3dlckNhc2UoKS5yZXBsYWNlQWxsKFwiX1wiLCBcIlwiKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG5pbWJsZU1hbmlmZXN0KHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBbbWFuaWZlc3QsIGFkZGl0aW9uYWxdID0gcmVhZGRpclN5bmMocm9vdCwgeyB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pLmZpbHRlcihcbiAgICAoZW50cnkpID0+IGVudHJ5LmlzRmlsZSgpICYmIGVudHJ5Lm5hbWUuZW5kc1dpdGgoXCIubmltYmxlXCIpLFxuICApO1xuICBpZiAoIW1hbmlmZXN0IHx8IGFkZGl0aW9uYWwpIHRocm93IG5ldyBFcnJvcihcIlRoZSBOaW1ibGUgcm9vdCByZXF1aXJlcyBleGFjdGx5IG9uZSBwcm9qZWN0IC5uaW1ibGUgbWFuaWZlc3RcIik7XG4gIHJldHVybiBtYW5pZmVzdC5uYW1lO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gaGFzQ29udHJvbENoYXJhY3Rlcih2YWx1ZTogc3RyaW5nKTogYm9vbGVhbiB7XG4gIGZvciAobGV0IGluZGV4ID0gMDsgaW5kZXggPCB2YWx1ZS5sZW5ndGg7IGluZGV4KyspIHtcbiAgICBjb25zdCBjb2RlID0gdmFsdWUuY2hhckNvZGVBdChpbmRleCk7XG4gICAgaWYgKGNvZGUgPCAzMiB8fCBjb2RlID09PSAxMjcpIHJldHVybiB0cnVlO1xuICB9XG4gIHJldHVybiBmYWxzZTtcbn1cblxuZnVuY3Rpb24gcG9ydGFibGVQYXRoKHZhbHVlOiBzdHJpbmcsIHJvb3QgPSBmYWxzZSkge1xuICBpZiAocm9vdCAmJiB2YWx1ZSA9PT0gXCIuXCIpIHJldHVybiB2YWx1ZTtcbiAgaWYgKFxuICAgICF2YWx1ZSB8fFxuICAgIGlzQWJzb2x1dGUodmFsdWUpIHx8XG4gICAgd2luMzIuaXNBYnNvbHV0ZSh2YWx1ZSkgfHxcbiAgICAvW1xcXFw6XS8udGVzdCh2YWx1ZSkgfHxcbiAgICBoYXNDb250cm9sQ2hhcmFjdGVyKHZhbHVlKSB8fFxuICAgIHZhbHVlLnNwbGl0KFwiL1wiKS5zb21lKChwYXJ0KSA9PiAhcGFydCB8fCBwYXJ0ID09PSBcIi5cIiB8fCBwYXJ0ID09PSBcIi4uXCIpXG4gIClcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgTmltYmxlIHNvdXJjZSBwYXRoOiAke3ZhbHVlfWApO1xuICByZXR1cm4gdmFsdWU7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBuaW1ibGVDYW5kaWRhdGVzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBzb3VyY2VCeXRlcyA9IG5pbWJsZUJ5dGVzKHJvb3QsIHNvdXJjZXNGaWxlKTtcbiAgY29uc3QgaW52ZW50b3J5ID0gcmVjb3JkKEpTT04ucGFyc2Uoc291cmNlQnl0ZXMudG9TdHJpbmcoXCJ1dGY4XCIpKSwgXCJOaW1ibGUgc291cmNlIGludmVudG9yeVwiKTtcbiAgaWYgKGludmVudG9yeS5zY2hlbWFfdmVyc2lvbiAhPT0gMSB8fCAhQXJyYXkuaXNBcnJheShpbnZlbnRvcnkuaW5wdXRzKSlcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJVbnN1cHBvcnRlZCBOaW1ibGUgc291cmNlIGludmVudG9yeVwiKTtcbiAgY29uc3Qgc291cmNlSGFzaGVzID0gcmVjb3JkKGludmVudG9yeS5zb3VyY2VfaGFzaGVzID8/IHt9LCBcIk5pbWJsZSBpbnB1dCBoYXNoZXNcIik7XG4gIGNvbnN0IGNhbmRpZGF0ZXMgPSBuZXcgTWFwPHN0cmluZywgTmltYmxlQ2FuZGlkYXRlPigpO1xuICBjb25zdCBkZXN0aW5hdGlvbnMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgZm9yIChjb25zdCBpbnB1dCBvZiBpbnZlbnRvcnkuaW5wdXRzIGFzIHVua25vd25bXSkge1xuICAgIGNvbnN0IGVudHJ5ID0gcmVjb3JkKGlucHV0LCBcIk5pbWJsZSBzb3VyY2VcIik7XG4gICAgY29uc3Qgc291cmNlID0ge1xuICAgICAgbmFtZTogdGV4dChlbnRyeS5uYW1lLCBcIk5pbWJsZSBzb3VyY2UgbmFtZVwiKSxcbiAgICAgIHJldmlzaW9uOiB0ZXh0KGVudHJ5LnJldmlzaW9uLCBcIk5pbWJsZSBzb3VyY2UgcmV2aXNpb25cIiksXG4gICAgICBzcmNEaXI6IHBvcnRhYmxlUGF0aCh0ZXh0KGVudHJ5LnNyY0RpciwgXCJOaW1ibGUgc291cmNlIGRpcmVjdG9yeVwiKSwgdHJ1ZSksXG4gICAgICB1cmw6IHRleHQoZW50cnkudXJsLCBcIk5pbWJsZSBzb3VyY2UgVVJMXCIpLFxuICAgICAgaGFzaDogdGV4dChlbnRyeS5oYXNoLCBcIk5pbWJsZSBzb3VyY2UgU0hBLTI1NlwiKSxcbiAgICAgIGRlc3RpbmF0aW9uOiBwb3J0YWJsZVBhdGgodGV4dChlbnRyeS5kZXN0aW5hdGlvbiwgXCJOaW1ibGUgYXJjaGl2ZSBkZXN0aW5hdGlvblwiKSksXG4gICAgfTtcbiAgICBjb25zdCBrZXkgPSBub3JtYWxpemVkUGFja2FnZShzb3VyY2UubmFtZSk7XG4gICAgaWYgKGtleSA9PT0gXCJuaW1cIikgdGhyb3cgbmV3IEVycm9yKFwiU2VsZWN0IE5pbSB0aHJvdWdoIFdvcmtiZW5jaCdzIGNvbXBpbGVyIHBpblwiKTtcbiAgICBjb25zdCB1cmwgPSBnaXRBcmNoaXZlLmV4ZWMoc291cmNlLnVybCk7XG4gICAgY29uc3Qgb3duZXIgPSB1cmw/LlsxXTtcbiAgICBjb25zdCByZXBvc2l0b3J5ID0gdXJsPy5bMl07XG4gICAgaWYgKFxuICAgICAgIW93bmVyIHx8XG4gICAgICAhcmVwb3NpdG9yeSB8fFxuICAgICAgW293bmVyLCByZXBvc2l0b3J5XS5zb21lKChwYXJ0KSA9PiBwYXJ0ID09PSBcIi5cIiB8fCBwYXJ0ID09PSBcIi4uXCIpIHx8XG4gICAgICBzb3VyY2UucmV2aXNpb24gIT09IHVybFszXSB8fFxuICAgICAgIXNvdXJjZS5kZXN0aW5hdGlvbi5lbmRzV2l0aChcIi50YXIuZ3pcIilcbiAgICApXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYE5pbWJsZSBzb3VyY2UgJHtzb3VyY2UubmFtZX0gcmVxdWlyZXMgYSBHaXRIdWIgcmV2aXNpb24gVEFSL0daaXAgYXJjaGl2ZWApO1xuICAgIGNvbnN0IGRpZ2VzdCA9IC9ec2hhMjU2LShbQS1aYS16MC05Ky9dezQzfT0pJC8uZXhlYyhzb3VyY2UuaGFzaCk/LlsxXTtcbiAgICBpZiAoIWRpZ2VzdCB8fCBCdWZmZXIuZnJvbShkaWdlc3QsIFwiYmFzZTY0XCIpLnRvU3RyaW5nKFwiYmFzZTY0XCIpICE9PSBkaWdlc3QpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgU0hBLTI1NiBmb3IgTmltYmxlIHNvdXJjZSAke3NvdXJjZS5uYW1lfWApO1xuICAgIGlmIChjYW5kaWRhdGVzLmhhcyhrZXkpIHx8IGRlc3RpbmF0aW9ucy5oYXMoc291cmNlLmRlc3RpbmF0aW9uLnRvTG93ZXJDYXNlKCkpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBEdXBsaWNhdGUgTmltYmxlIHNvdXJjZSBvciBhcmNoaXZlIGRlc3RpbmF0aW9uOiAke3NvdXJjZS5uYW1lfWApO1xuICAgIGRlc3RpbmF0aW9ucy5hZGQoc291cmNlLmRlc3RpbmF0aW9uLnRvTG93ZXJDYXNlKCkpO1xuICAgIGNhbmRpZGF0ZXMuc2V0KGtleSwge1xuICAgICAgc291cmNlLFxuICAgICAgcmVwb3NpdG9yeTogYGh0dHBzOi8vZ2l0aHViLmNvbS8ke293bmVyfS8ke3JlcG9zaXRvcnl9YCxcbiAgICAgIGFyY2hpdmVEaXI6IGAke3JlcG9zaXRvcnl9LSR7c291cmNlLnJldmlzaW9ufWAsXG4gICAgICBzaGEyNTY6IEJ1ZmZlci5mcm9tKGRpZ2VzdCwgXCJiYXNlNjRcIikudG9TdHJpbmcoXCJoZXhcIiksXG4gICAgfSk7XG4gIH1cbiAgcmV0dXJuIHsgY2FuZGlkYXRlcywgc291cmNlSGFzaGVzLCBzb3VyY2VCeXRlcyB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gb3JkZXJlZE5pbWJsZVBhY2thZ2VzKFxuICBwYWNrYWdlczogUmVhZG9ubHlNYXA8c3RyaW5nLCBMb2NrZWROaW1ibGVQYWNrYWdlPixcbiAgcm9vdHMgPSBbLi4ucGFja2FnZXMua2V5cygpXSxcbikge1xuICBjb25zdCBvcmRlcmVkOiBMb2NrZWROaW1ibGVQYWNrYWdlW10gPSBbXTtcbiAgY29uc3QgYWN0aXZlID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGNvbnN0IHNlZW4gPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgZnVuY3Rpb24gdmlzaXQoa2V5OiBzdHJpbmcpIHtcbiAgICBpZiAoc2Vlbi5oYXMoa2V5KSkgcmV0dXJuO1xuICAgIGlmIChhY3RpdmUuaGFzKGtleSkpIHRocm93IG5ldyBFcnJvcihgQ3ljbGljIGRlcGVuZGVuY3kgaW4gTmltYmxlIGxvY2s6ICR7a2V5fWApO1xuICAgIGNvbnN0IGVudHJ5ID0gcGFja2FnZXMuZ2V0KGtleSk7XG4gICAgaWYgKCFlbnRyeSkgdGhyb3cgbmV3IEVycm9yKGBOaW1ibGUgbG9jayBpcyBtaXNzaW5nIGRlcGVuZGVuY3kgJHtrZXl9YCk7XG4gICAgYWN0aXZlLmFkZChrZXkpO1xuICAgIGZvciAoY29uc3QgZGVwZW5kZW5jeSBvZiBlbnRyeS5kZXBlbmRlbmNpZXMpIHZpc2l0KG5vcm1hbGl6ZWRQYWNrYWdlKGRlcGVuZGVuY3kpKTtcbiAgICBhY3RpdmUuZGVsZXRlKGtleSk7XG4gICAgc2Vlbi5hZGQoa2V5KTtcbiAgICBvcmRlcmVkLnB1c2goZW50cnkpO1xuICB9XG4gIGZvciAoY29uc3Qga2V5IG9mIHJvb3RzKSB2aXNpdChrZXkpO1xuICByZXR1cm4gb3JkZXJlZDtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGZyb3plbk5pbWJsZUlucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbWFuaWZlc3QgPSBuaW1ibGVNYW5pZmVzdChyb290KTtcbiAgY29uc3QgbWFuaWZlc3RCeXRlcyA9IG5pbWJsZUJ5dGVzKHJvb3QsIG1hbmlmZXN0KTtcbiAgY29uc3QgbG9ja0J5dGVzID0gbmltYmxlQnl0ZXMocm9vdCwgbG9ja0ZpbGUpO1xuICBjb25zdCB7IGNhbmRpZGF0ZXMsIHNvdXJjZUJ5dGVzLCBzb3VyY2VIYXNoZXMgfSA9IG5pbWJsZUNhbmRpZGF0ZXMocm9vdCk7XG4gIGNvbnN0IGxvY2sgPSByZWNvcmQoSlNPTi5wYXJzZShsb2NrQnl0ZXMudG9TdHJpbmcoXCJ1dGY4XCIpKSwgXCJuaW1ibGUubG9ja1wiKTtcbiAgaWYgKGxvY2sudmVyc2lvbiAhPT0gMSAmJiBsb2NrLnZlcnNpb24gIT09IDIpIHRocm93IG5ldyBFcnJvcihcIlVuc3VwcG9ydGVkIE5pbWJsZSBsb2NrIHZlcnNpb25cIik7XG4gIGlmIChPYmplY3Qua2V5cyhyZWNvcmQobG9jay50YXNrcyA/PyB7fSwgXCJOaW1ibGUgdGFzayBkZXBlbmRlbmNpZXNcIikpLmxlbmd0aClcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJUYXNrLXNwZWNpZmljIE5pbWJsZSBkZXBlbmRlbmNpZXMgcmVxdWlyZSBleHBsaWNpdCBzb3VyY2Ugc3VwcG9ydFwiKTtcbiAgZm9yIChjb25zdCBbZmlsZSwgYnl0ZXNdIG9mIFtcbiAgICBbbWFuaWZlc3QsIG1hbmlmZXN0Qnl0ZXNdLFxuICAgIFtsb2NrRmlsZSwgbG9ja0J5dGVzXSxcbiAgXSBhcyBjb25zdClcbiAgICBpZiAoc291cmNlSGFzaGVzW2ZpbGVdICE9PSBzaGEyNTYoYnl0ZXMpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGAke2ZpbGV9IGNoYW5nZWQuIFJlZnJlc2ggdGhlIE5pbWJsZSBsb2NrIGFuZCB2ZXJpZmllZCBzb3VyY2UgaW52ZW50b3J5IHRvZ2V0aGVyLmApO1xuXG4gIGNvbnN0IHBhY2thZ2VzID0gbmV3IE1hcDxzdHJpbmcsIExvY2tlZE5pbWJsZVBhY2thZ2U+KCk7XG4gIGZvciAoY29uc3QgW25hbWUsIHZhbHVlXSBvZiBPYmplY3QuZW50cmllcyhyZWNvcmQobG9jay5wYWNrYWdlcywgXCJOaW1ibGUgZGVwZW5kZW5jeSBncmFwaFwiKSkpIHtcbiAgICBjb25zdCBrZXkgPSBub3JtYWxpemVkUGFja2FnZShuYW1lKTtcbiAgICBjb25zdCBjYW5kaWRhdGUgPSBjYW5kaWRhdGVzLmdldChrZXkpO1xuICAgIGNvbnN0IGVudHJ5ID0gcmVjb3JkKHZhbHVlLCBgbG9ja2VkIE5pbWJsZSBwYWNrYWdlICR7bmFtZX1gKTtcbiAgICBjb25zdCB2ZXJzaW9uID0gdGV4dChlbnRyeS52ZXJzaW9uLCBgdmVyc2lvbiBvZiAke25hbWV9YCk7XG4gICAgY29uc3QgdXJsID0gdGV4dChlbnRyeS51cmwsIGBHaXRIdWIgcmVwb3NpdG9yeSBmb3IgJHtuYW1lfWApXG4gICAgICAucmVwbGFjZSgvXFwvJC8sIFwiXCIpXG4gICAgICAucmVwbGFjZSgvXFwuZ2l0JC8sIFwiXCIpO1xuICAgIGlmIChcbiAgICAgICFjYW5kaWRhdGUgfHxcbiAgICAgIHBhY2thZ2VzLmhhcyhrZXkpIHx8XG4gICAgICAhdmVyc2lvblBhdHRlcm4udGVzdCh2ZXJzaW9uKSB8fFxuICAgICAgdXJsICE9PSBjYW5kaWRhdGUucmVwb3NpdG9yeSB8fFxuICAgICAgZW50cnkuZG93bmxvYWRNZXRob2QgIT09IFwiZ2l0XCIgfHxcbiAgICAgIGVudHJ5LnZjc1JldmlzaW9uICE9PSBjYW5kaWRhdGUuc291cmNlLnJldmlzaW9uIHx8XG4gICAgICAhQXJyYXkuaXNBcnJheShlbnRyeS5kZXBlbmRlbmNpZXMpXG4gICAgKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIG9yIG1pc3NpbmcgdmVyaWZpZWQgYXJjaGl2ZSBmb3IgbG9ja2VkIE5pbWJsZSBwYWNrYWdlOiAke25hbWV9YCk7XG4gICAgY29uc3Qgc2hhMSA9IHRleHQocmVjb3JkKGVudHJ5LmNoZWNrc3VtcywgYE5pbWJsZSBjaGVja3N1bXMgZm9yICR7bmFtZX1gKS5zaGExLCBgTmltYmxlIGNoZWNrc3VtIGZvciAke25hbWV9YCk7XG4gICAgaWYgKCEvXlthLWYwLTldezQwfSQvLnRlc3Qoc2hhMSkpIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBOaW1ibGUgY2hlY2tzdW0gZm9yICR7bmFtZX1gKTtcbiAgICBjb25zdCBkZXBlbmRlbmNpZXMgPSAoZW50cnkuZGVwZW5kZW5jaWVzIGFzIHVua25vd25bXSkubWFwKChkZXApID0+IHRleHQoZGVwLCBgZGVwZW5kZW5jeSBvZiAke25hbWV9YCkpO1xuICAgIGlmIChuZXcgU2V0KGRlcGVuZGVuY2llcy5tYXAobm9ybWFsaXplZFBhY2thZ2UpKS5zaXplICE9PSBkZXBlbmRlbmNpZXMubGVuZ3RoKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBEdXBsaWNhdGUgTmltYmxlIGRlcGVuZGVuY3kgb2YgJHtuYW1lfWApO1xuICAgIHBhY2thZ2VzLnNldChrZXksIHsgLi4uY2FuZGlkYXRlLCB2ZXJzaW9uLCBkZXBlbmRlbmNpZXMsIHNoYTEgfSk7XG4gIH1cbiAgaWYgKHBhY2thZ2VzLnNpemUgIT09IGNhbmRpZGF0ZXMuc2l6ZSkgdGhyb3cgbmV3IEVycm9yKFwiTmltYmxlIHNvdXJjZSBpbnZlbnRvcnkgaGFzIGFuIGFyY2hpdmUgYWJzZW50IGZyb20gdGhlIGxvY2tcIik7XG4gIHJldHVybiB7XG4gICAgb3JkZXJlZDogb3JkZXJlZE5pbWJsZVBhY2thZ2VzKHBhY2thZ2VzKSxcbiAgICBoYXNoZXM6IFttYW5pZmVzdEJ5dGVzLCBsb2NrQnl0ZXMsIHNvdXJjZUJ5dGVzXS5tYXAoc2hhMjU2KSxcbiAgfTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHZlcmlmaWVkTmltYmxlVHJlZShkaXJlY3Rvcnk6IHN0cmluZywgZW50cnk6IE5pbWJsZUNhbmRpZGF0ZSwgc2lnbmFsOiBBYm9ydFNpZ25hbCkge1xuICBjb25zdCByb290ID0gam9pbihkaXJlY3RvcnksIGVudHJ5LmFyY2hpdmVEaXIpO1xuICBjb25zdCBbdG9wLCBzaWJsaW5nXSA9IHJlYWRkaXJTeW5jKGRpcmVjdG9yeSk7XG4gIGlmICh0b3AgIT09IGVudHJ5LmFyY2hpdmVEaXIgfHwgc2libGluZyB8fCAhbHN0YXRTeW5jKHJvb3QpLmlzRGlyZWN0b3J5KCkpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBBcmNoaXZlIGZvciAke2VudHJ5LnNvdXJjZS5uYW1lfSBkb2VzIG5vdCBjb250YWluIGl0cyBsb2NrZWQgcmV2aXNpb25gKTtcbiAgY29uc3QgZmlsZXM6IHN0cmluZ1tdID0gW107XG4gIGZ1bmN0aW9uIHZpc2l0KGJhc2U6IHN0cmluZywgcHJlZml4ID0gXCJcIikge1xuICAgIHNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICAgIGZvciAoY29uc3QgaXRlbSBvZiByZWFkZGlyU3luYyhiYXNlLCB7IHdpdGhGaWxlVHlwZXM6IHRydWUgfSkpIHtcbiAgICAgIGNvbnN0IG5hbWUgPSBwcmVmaXggKyBpdGVtLm5hbWU7XG4gICAgICBpZiAoaXRlbS5pc0ZpbGUoKSkgZmlsZXMucHVzaChuYW1lKTtcbiAgICAgIGVsc2UgaWYgKGl0ZW0uaXNEaXJlY3RvcnkoKSkgdmlzaXQoam9pbihiYXNlLCBpdGVtLm5hbWUpLCBuYW1lICsgXCIvXCIpO1xuICAgICAgZWxzZSB0aHJvdyBuZXcgRXJyb3IoYFVuZXhwZWN0ZWQgZW50cnkgaW4gTmltYmxlIHNvdXJjZSBhcmNoaXZlOiAke25hbWV9YCk7XG4gICAgfVxuICB9XG4gIHZpc2l0KHJvb3QpO1xuICBjb25zdCBjaGVja3N1bSA9IGNyZWF0ZUhhc2goXCJzaGExXCIpO1xuICBmb3IgKGNvbnN0IGZpbGUgb2YgZmlsZXMuc29ydCgpKSB7XG4gICAgY2hlY2tzdW0udXBkYXRlKGZpbGUpO1xuICAgIGZvciBhd2FpdCAoY29uc3QgYnl0ZXMgb2YgY3JlYXRlUmVhZFN0cmVhbShqb2luKHJvb3QsIGZpbGUpLCB7IHNpZ25hbCB9KSkgY2hlY2tzdW0udXBkYXRlKGJ5dGVzIGFzIEJ1ZmZlcik7XG4gIH1cbiAgY29uc3QgcGF0aCA9IGpvaW4ocm9vdCwgZW50cnkuc291cmNlLnNyY0Rpcik7XG4gIGlmICghbHN0YXRTeW5jKHBhdGgpLmlzRGlyZWN0b3J5KCkpIHRocm93IG5ldyBFcnJvcihgTWlzc2luZyBsb2NrZWQgc291cmNlIGRpcmVjdG9yeSBmb3IgJHtlbnRyeS5zb3VyY2UubmFtZX1gKTtcbiAgcmV0dXJuIHsgcm9vdCwgcGF0aCwgc2hhMTogY2hlY2tzdW0uZGlnZXN0KFwiaGV4XCIpIH07XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBmcm96ZW5OaW1ibGVUcmVlKGRpcmVjdG9yeTogc3RyaW5nLCBlbnRyeTogTG9ja2VkTmltYmxlUGFja2FnZSwgc2lnbmFsOiBBYm9ydFNpZ25hbCkge1xuICBjb25zdCB0cmVlID0gYXdhaXQgdmVyaWZpZWROaW1ibGVUcmVlKGRpcmVjdG9yeSwgZW50cnksIHNpZ25hbCk7XG4gIGlmICh0cmVlLnNoYTEgIT09IGVudHJ5LnNoYTEpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBOaW1ibGUgbG9jayBjaGVja3N1bSBtaXNtYXRjaCBmb3IgJHtlbnRyeS5zb3VyY2UubmFtZX0gJHtlbnRyeS52ZXJzaW9ufWApO1xuICByZXR1cm4gdHJlZTtcbn1cblxuaW50ZXJmYWNlIFJlcXVpcmVtZW50IHtcbiAgbmFtZTogc3RyaW5nO1xuICByYW5nZTogc3RyaW5nO1xufVxuXG4vKiogTG9jayBhdXRob3JpbmcgYWNjZXB0cyBsaXRlcmFsIG1ldGFkYXRhIGFuZCByZXF1aXJlcyBzdGF0ZW1lbnRzIHdpdGhvdXQgZXZhbHVhdGluZyBOaW1TY3JpcHQuICovXG5leHBvcnQgZnVuY3Rpb24gbGl0ZXJhbE5pbWJsZU1hbmlmZXN0KGZpbGVuYW1lOiBzdHJpbmcsIGJ5dGVzOiBCdWZmZXIpIHtcbiAgY29uc3QgcmVxdWlyZW1lbnRzOiBSZXF1aXJlbWVudFtdID0gW107XG4gIGxldCB2ZXJzaW9uOiBzdHJpbmcgfCB1bmRlZmluZWQ7XG4gIGxldCBzcmNEaXIgPSBcIi5cIjtcbiAgZm9yIChjb25zdCBsaW5lIG9mIGJ5dGVzLnRvU3RyaW5nKFwidXRmOFwiKS5zcGxpdCgvXFxyP1xcbi8pKSB7XG4gICAgY29uc3QgY29udGVudCA9IC9eKD86XCIoPzpcXFxcLnxbXlwiXFxcXF0pKlwifFteXCIjXSkqLy5leGVjKGxpbmUpPy5bMF0/LnRyaW0oKTtcbiAgICBpZiAoIWNvbnRlbnQpIGNvbnRpbnVlO1xuICAgIGNvbnN0IGl0ZW0gPSAvXih2ZXJzaW9ufHNyY0RpcilcXHMqPVxccyooXCIoPzpcXFxcLnxbXlwiXFxcXF0pKlwiKSQvLmV4ZWMoY29udGVudCk7XG4gICAgaWYgKGl0ZW0pIHtcbiAgICAgIGNvbnN0IHZhbHVlID0gdGV4dChKU09OLnBhcnNlKGl0ZW1bMl0gPz8gXCJcIiksIGAke2ZpbGVuYW1lfSBtYW5pZmVzdCB2YWx1ZWApO1xuICAgICAgaWYgKGl0ZW1bMV0gPT09IFwidmVyc2lvblwiKSB7XG4gICAgICAgIGlmICh2ZXJzaW9uICE9PSB1bmRlZmluZWQgfHwgIXZlcnNpb25QYXR0ZXJuLnRlc3QodmFsdWUpKVxuICAgICAgICAgIHRocm93IG5ldyBFcnJvcihgJHtmaWxlbmFtZX06IGV4cGVjdGVkIG9uZSBleGFjdCB2ZXJzaW9uYCk7XG4gICAgICAgIHZlcnNpb24gPSB2YWx1ZTtcbiAgICAgIH0gZWxzZSBzcmNEaXIgPSBwb3J0YWJsZVBhdGgodmFsdWUsIHRydWUpO1xuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgY29uc3QgcmVxdWlyZXMgPSAvXnJlcXVpcmVzXFxzKyhcIig/OlxcXFwufFteXCJcXFxcXSkqXCIoPzpcXHMqLFxccypcIig/OlxcXFwufFteXCJcXFxcXSkqXCIpKikkLy5leGVjKGNvbnRlbnQpPy5bMV07XG4gICAgaWYgKHJlcXVpcmVzKSB7XG4gICAgICBmb3IgKGNvbnN0IGxpdGVyYWwgb2YgcmVxdWlyZXMubWF0Y2hBbGwoL1wiKD86XFxcXC58W15cIlxcXFxdKSpcIi9nKSkge1xuICAgICAgICBjb25zdCB2YWx1ZSA9IHRleHQoSlNPTi5wYXJzZShsaXRlcmFsWzBdKSwgYCR7ZmlsZW5hbWV9IGRlcGVuZGVuY3lgKTtcbiAgICAgICAgY29uc3QgbWF0Y2ggPSAvXihbQS1aYS16XVtBLVphLXowLTlfXSopKC4qKSQvLmV4ZWModmFsdWUudHJpbSgpKTtcbiAgICAgICAgaWYgKCFtYXRjaD8uWzFdKSB0aHJvdyBuZXcgRXJyb3IoYCR7ZmlsZW5hbWV9OiB1bnN1cHBvcnRlZCBOaW1ibGUgZGVwZW5kZW5jeSAke3ZhbHVlfWApO1xuICAgICAgICByZXF1aXJlbWVudHMucHVzaCh7IG5hbWU6IG1hdGNoWzFdLCByYW5nZTogbWF0Y2hbMl0/LnRyaW0oKSA/PyBcIlwiIH0pO1xuICAgICAgfVxuICAgICAgY29udGludWU7XG4gICAgfVxuXG4gICAgLy8gVGhlc2UgbGl0ZXJhbCBhc3NpZ25tZW50cyBkZXNjcmliZSBwYWNrYWdlIG1ldGFkYXRhIG9yIG91dHB1dCBwYXRocy5cbiAgICBpZiAoL14oPzphdXRob3J8ZGVzY3JpcHRpb258bGljZW5zZXxiaW5EaXJ8YmFja2VuZClcXHMqPVxccypcIig/OlxcXFwufFteXCJcXFxcXSkqXCIkLy50ZXN0KGNvbnRlbnQpKSBjb250aW51ZTtcbiAgICBpZiAoXG4gICAgICAvXig/OmJpbnxpbnN0YWxsRGlyc3xpbnN0YWxsRXh0fGluc3RhbGxGaWxlc3xza2lwRGlyc3xza2lwRXh0fHNraXBGaWxlcylcXHMqPVxccypAP1xcW1xccyooPzpcIig/OlxcXFwufFteXCJcXFxcXSkqXCIoPzpcXHMqLFxccypcIig/OlxcXFwufFteXCJcXFxcXSkqXCIpKlxccyosPyk/XFxzKlxcXSQvLnRlc3QoXG4gICAgICAgIGNvbnRlbnQsXG4gICAgICApXG4gICAgKVxuICAgICAgY29udGludWU7XG4gICAgaWYgKFxuICAgICAgL15uYW1lZEJpblxccyo9XFxzKlxce1xccypcIlteXCJcXFxcXSpcIlxccyo6XFxzKlwiW15cIlxcXFxdKlwiKD86XFxzKixcXHMqXCJbXlwiXFxcXF0qXCJcXHMqOlxccypcIlteXCJcXFxcXSpcIikqXFxzKlxcfVxcLnRvVGFibGUkLy50ZXN0KGNvbnRlbnQpXG4gICAgKVxuICAgICAgY29udGludWU7XG4gICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgYCR7ZmlsZW5hbWV9OiBndWFyZGVkIE5pbWJsZSBsb2NrIGF1dGhvcmluZyByZXF1aXJlcyBsaXRlcmFsIHRvcC1sZXZlbCBtZXRhZGF0YSBhbmQgcmVxdWlyZXMgc3RhdGVtZW50c2AsXG4gICAgKTtcbiAgfVxuICBpZiAodmVyc2lvbiA9PT0gdW5kZWZpbmVkKSB0aHJvdyBuZXcgRXJyb3IoYCR7ZmlsZW5hbWV9OiBtaXNzaW5nIHBhY2thZ2UgdmVyc2lvbmApO1xuICByZXR1cm4geyB2ZXJzaW9uLCBzcmNEaXIsIHJlcXVpcmVtZW50cyB9O1xufVxuXG5mdW5jdGlvbiByZXNvbHZlUmVxdWlyZW1lbnQocmVxdWlyZW1lbnQ6IFJlcXVpcmVtZW50LCB2ZXJzaW9uOiBzdHJpbmcpIHtcbiAgaWYgKCFyZXF1aXJlbWVudC5yYW5nZSkgcmV0dXJuO1xuICBmb3IgKGNvbnN0IHBhcnQgb2YgcmVxdWlyZW1lbnQucmFuZ2Uuc3BsaXQoXCImJlwiKSkge1xuICAgIGNvbnN0IG1hdGNoID0gL15cXHMqKD49fDw9fD09fD58PCk/XFxzKihcXGQrXFwuXFxkK1xcLlxcZCspXFxzKiQvLmV4ZWMocGFydCk7XG4gICAgaWYgKCFtYXRjaD8uWzJdKSB0aHJvdyBuZXcgRXJyb3IoYFVuc3VwcG9ydGVkIE5pbWJsZSB2ZXJzaW9uIHJhbmdlOiAke3JlcXVpcmVtZW50Lm5hbWV9ICR7cmVxdWlyZW1lbnQucmFuZ2V9YCk7XG4gICAgY29uc3Qgb3JkZXIgPSB2ZXJzaW9uLmxvY2FsZUNvbXBhcmUobWF0Y2hbMl0sIFwiZW5cIiwgeyBudW1lcmljOiB0cnVlIH0pO1xuICAgIGNvbnN0IHNhdGlzZmllcyA9IHsgXCI9PVwiOiBvcmRlciA9PT0gMCwgXCI+PVwiOiBvcmRlciA+PSAwLCBcIjw9XCI6IG9yZGVyIDw9IDAsIFwiPlwiOiBvcmRlciA+IDAsIFwiPFwiOiBvcmRlciA8IDAgfTtcbiAgICBpZiAoc2F0aXNmaWVzWyhtYXRjaFsxXSA/PyBcIj09XCIpIGFzIGtleW9mIHR5cGVvZiBzYXRpc2ZpZXNdKSBjb250aW51ZTtcbiAgICB0aHJvdyBuZXcgRXJyb3IoYE5pbWJsZSBkZXBlbmRlbmN5ICR7cmVxdWlyZW1lbnQubmFtZX0gJHtyZXF1aXJlbWVudC5yYW5nZX0gZG9lcyBub3QgYWNjZXB0IHZlcnNpb24gJHt2ZXJzaW9ufWApO1xuICB9XG59XG5cbmV4cG9ydCB0eXBlIFJlc29sdmVkTmltYmxlQ2FuZGlkYXRlID0gT21pdDxMb2NrZWROaW1ibGVQYWNrYWdlLCBcImRlcGVuZGVuY2llc1wiPiAmIHsgcmVxdWlyZW1lbnRzOiBSZXF1aXJlbWVudFtdIH07XG5cbmV4cG9ydCBmdW5jdGlvbiByZXNvbHZlTmltYmxlR3JhcGgoXG4gIG1hbmlmZXN0OiBSZXR1cm5UeXBlPHR5cGVvZiBsaXRlcmFsTmltYmxlTWFuaWZlc3Q+LFxuICB2ZXJpZmllZDogUmVhZG9ubHlNYXA8c3RyaW5nLCBSZXNvbHZlZE5pbWJsZUNhbmRpZGF0ZT4sXG4gIG5pbVZlcnNpb246IHN0cmluZyxcbikge1xuICBmdW5jdGlvbiByZXNvbHZlKHJlcXVpcmVtZW50czogUmVxdWlyZW1lbnRbXSkge1xuICAgIGNvbnN0IGRlcGVuZGVuY2llcyA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICAgIGZvciAoY29uc3QgcmVxdWlyZW1lbnQgb2YgcmVxdWlyZW1lbnRzKSB7XG4gICAgICBjb25zdCBrZXkgPSBub3JtYWxpemVkUGFja2FnZShyZXF1aXJlbWVudC5uYW1lKTtcbiAgICAgIGlmIChrZXkgPT09IFwibmltXCIpIHtcbiAgICAgICAgcmVzb2x2ZVJlcXVpcmVtZW50KHJlcXVpcmVtZW50LCBuaW1WZXJzaW9uKTtcbiAgICAgICAgY29udGludWU7XG4gICAgICB9XG4gICAgICBjb25zdCBjYW5kaWRhdGUgPSB2ZXJpZmllZC5nZXQoa2V5KTtcbiAgICAgIGlmICghY2FuZGlkYXRlKSB0aHJvdyBuZXcgRXJyb3IoYE5vIHJldmlld2VkIEdpdEh1YiBhcmNoaXZlIGRlY2xhcmVkIGZvciBOaW1ibGUgZGVwZW5kZW5jeSAke3JlcXVpcmVtZW50Lm5hbWV9YCk7XG4gICAgICByZXNvbHZlUmVxdWlyZW1lbnQocmVxdWlyZW1lbnQsIGNhbmRpZGF0ZS52ZXJzaW9uKTtcbiAgICAgIGRlcGVuZGVuY2llcy5hZGQoY2FuZGlkYXRlLnNvdXJjZS5uYW1lKTtcbiAgICB9XG4gICAgcmV0dXJuIFsuLi5kZXBlbmRlbmNpZXNdO1xuICB9XG4gIGNvbnN0IHBhY2thZ2VzID0gbmV3IE1hcChcbiAgICBbLi4udmVyaWZpZWRdLm1hcChcbiAgICAgIChba2V5LCBjYW5kaWRhdGVdKSA9PiBba2V5LCB7IC4uLmNhbmRpZGF0ZSwgZGVwZW5kZW5jaWVzOiByZXNvbHZlKGNhbmRpZGF0ZS5yZXF1aXJlbWVudHMpIH1dIGFzIGNvbnN0LFxuICAgICksXG4gICk7XG4gIGNvbnN0IG9yZGVyZWQgPSBvcmRlcmVkTmltYmxlUGFja2FnZXMocGFja2FnZXMsIHJlc29sdmUobWFuaWZlc3QucmVxdWlyZW1lbnRzKS5tYXAobm9ybWFsaXplZFBhY2thZ2UpKTtcbiAgaWYgKG9yZGVyZWQubGVuZ3RoICE9PSB2ZXJpZmllZC5zaXplKVxuICAgIHRocm93IG5ldyBFcnJvcihcIlJlbW92ZSBOaW1ibGUgc291cmNlIGRlY2xhcmF0aW9ucyB0aGF0IGFyZSBvdXRzaWRlIHRoZSByZXNvbHZlZCBncmFwaFwiKTtcbiAgcmV0dXJuIG9yZGVyZWQ7XG59XG4iXSwibWFwcGluZ3MiOiI7OztBQUFBLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsY0FBQUEsbUJBQWtCO0FBQzNCLFNBQVMsb0JBQUFDLG1CQUFrQixtQkFBbUIsV0FBVyxhQUFhLGNBQWMsY0FBYztBQUNsRyxTQUFTLGNBQWM7QUFDdkIsU0FBUyxjQUFBQyxhQUFZLFFBQUFDLGFBQVk7QUFDakMsU0FBUyxpQkFBaUI7QUFDMUIsU0FBUyxnQkFBZ0I7QUFDekIsU0FBUyxvQkFBb0I7OztBQ1A3QixTQUFTLGtCQUFrQjtBQUMzQixTQUFTLFdBQVcsV0FBVyxXQUFXLFVBQVUsVUFBVSxrQkFBa0IsV0FBVyxtQkFBbUI7QUFDOUcsU0FBUyxZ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QyxhQUFhLG1CQUFtQix5QkFBeUIsVUFBVSxLQUFLLE1BQU0sSUFBSSxHQUFHLE1BQU07QUFDdkcsVUFBUSxNQUFNLGlCQUFpQixNQUFNLE9BQU8sTUFBTSxHQUFHO0FBQ3ZEO0FBRUEsSUFBTSxFQUFFLFFBQVEsSUFBSSxtQkFBbUIsUUFBUSxJQUFJLENBQUM7QUFDcEQsSUFBTSxVQUFVLFlBQVlGLE1BQUssT0FBTyxHQUFHLHdCQUF3QixDQUFDO0FBQ3BFLElBQUk7QUFDRixRQUFNLFFBQVEsQ0FBQztBQUNmLGFBQVcsU0FBUyxRQUFTLE9BQU0sS0FBSyxNQUFNLFlBQVksT0FBTyxPQUFPLENBQUM7QUFDekUsUUFBTSxNQUFNO0FBQUEsSUFDVixHQUFHLFFBQVE7QUFBQSxJQUNYLHFCQUFxQkEsTUFBSyxTQUFTLE9BQU87QUFBQSxJQUMxQyxvQkFBb0I7QUFBQSxJQUNwQiw2QkFBNkIsS0FBSyxVQUFVLEtBQUs7QUFBQSxJQUNqRCwwQkFBMEJBLE1BQUssUUFBUSxLQUFLO0FBQUEsRUFDOUM7QUFDQSxNQUFJLFFBQVEsVUFBVSxDQUFDLHFCQUFxQixTQUFTLEdBQUcsR0FBRztBQUMzRCxNQUFJLFFBQVEsVUFBVSxDQUFDLDhCQUE4QkEsTUFBSyxRQUFRLEtBQUssQ0FBQyxHQUFHLEdBQUc7QUFDaEYsVUFBRTtBQUNBLFNBQU8sU0FBUyxFQUFFLFdBQVcsTUFBTSxPQUFPLEtBQUssQ0FBQztBQUNsRDsiLCJuYW1lcyI6WyJjcmVhdGVIYXNoIiwiY3JlYXRlUmVhZFN0cmVhbSIsImlzQWJzb2x1dGUiLCJqb2luIiwicmVwb3NpdG9yeSIsIm9yZGVyZWQiLCJzaWduYWwiLCJpc0Fic29sdXRlIiwic2NyYXRjaCIsImpvaW4iLCJjcmVhdGVIYXNoIiwiY3JlYXRlUmVhZFN0cmVhbSJdLCJmaWxlIjoiZXhhbXBsZXMvbGFuZ3VhZ2VzL25pbS9zY3JpcHRzL21hbmFnZWQtcmVsZWFzZS5tanMifQ==
