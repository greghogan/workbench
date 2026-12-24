// Generated from managed-release.mts; edit the TypeScript source.
var __freeze = Object.freeze;
var __defProp = Object.defineProperty;
var __template = (cooked, raw) => __freeze(__defProp(cooked, "raw", { value: __freeze(raw || cooked.slice()) }));

// examples/languages/haskell/scripts/managed-release.mts
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync as realpathSync2,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute as isAbsolute2, join, relative as relative2, resolve } from "node:path";

// app/src/core/toolchains/cabal-plan.mts
import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";

// app/src/core/toolchains/hackage-lock.mts
var hackageRegistry = "https://hackage-content.haskell.org/";
var cabalMetadataLimit = 16 * 1024 ** 2;
var hackageArchiveLimit = 512 * 1024 ** 2;
var digest = /^[a-f0-9]{64}$/;
function parseHackageLock(contents) {
  const lock2 = JSON.parse(contents);
  if (
    !object(lock2) ||
    lock2.schema_version !== 1 ||
    typeof lock2.index_state !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(lock2.index_state) ||
    !Array.isArray(lock2.packages)
  )
    throw new Error("Invalid hackage-lock.json");
  const names = /* @__PURE__ */ new Set();
  const packages = lock2.packages.map((entry) => {
    if (
      !object(entry) ||
      typeof entry.name !== "string" ||
      !/^[a-zA-Z0-9]+(?:-[a-zA-Z0-9]+)*$/.test(entry.name) ||
      typeof entry.version !== "string" ||
      !/^\d+(?:\.\d+)*$/.test(entry.version) ||
      typeof entry.revision !== "number" ||
      !Number.isSafeInteger(entry.revision) ||
      entry.revision < 0 ||
      typeof entry.archive_sha256 !== "string" ||
      !digest.test(entry.archive_sha256) ||
      typeof entry.cabal_sha256 !== "string" ||
      !digest.test(entry.cabal_sha256) ||
      (entry.flags !== void 0 && !cabalFlags(entry.flags)) ||
      names.has(entry.name)
    )
      throw new Error("Invalid or duplicate locked Hackage package");
    names.add(entry.name);
    return {
      name: entry.name,
      version: entry.version,
      revision: entry.revision,
      archive_sha256: entry.archive_sha256,
      cabal_sha256: entry.cabal_sha256,
      ...(entry.flags === void 0 ? {} : { flags: entry.flags }),
    };
  });
  return { schema_version: 1, index_state: lock2.index_state, packages };
}
var _a;
function validateCabalProject(freeze, project, lock2) {
  const comments = /^[ \t]*--.*$/gm;
  const constraints = freeze.replace(comments, "");
  const source = project.replace(comments, "");
  const state = /^index-state:\s*(?:hackage\.haskell\.org +)?(\S+)\s*$/m.exec(constraints)?.[1];
  if (state !== lock2.index_state) throw new Error("Cabal freeze and Hackage lock index states differ");
  for (const entry of lock2.packages) {
    const version = entry.version.replaceAll(".", "\\.");
    const pinned = new RegExp(
      String.raw(
        _a ||
          (_a = __template(
            ["(?:^|[s,])(?:any.)?", "s*==s*", "(?=[s,]|$)"],
            ["(?:^|[\\s,])(?:any\\.)?", "\\s*==\\s*", "(?=[\\s,]|$)"],
          )),
        entry.name,
        version,
      ),
      "m",
    );
    if (!pinned.test(constraints))
      throw new Error(
        "Cabal freeze is missing the exact ".concat(entry.name, "-").concat(entry.version, " constraint"),
      );
  }
  if (
    [source, constraints].some(
      (text) =>
        /^\s*(?:source-repository-package\b|repository\b|import\s*:|package-dbs\s*:|store-dir\s*:)/im.test(text) ||
        /\b(?:https?|file|git|ssh):\/\//i.test(text),
    )
  )
    throw new Error("Workbench Cabal checks require contained local project packages and locked Hackage dependencies");
}
function hackageArchives(entry) {
  const id = "".concat(entry.name, "-").concat(entry.version);
  return [
    {
      file: "".concat(id, ".tar.gz"),
      url: "".concat(hackageRegistry, "package/").concat(id, "/").concat(id, ".tar.gz"),
      sha256: entry.archive_sha256,
    },
    {
      file: "".concat(id, ".cabal"),
      url: "".concat(hackageRegistry, "package/").concat(id, "/revision/").concat(String(entry.revision), ".cabal"),
      sha256: entry.cabal_sha256,
    },
  ];
}
function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function cabalFlags(value) {
  return object(value) && Object.values(value).every((flag) => typeof flag === "boolean");
}

// app/src/core/toolchains/cabal-plan.mts
function lockedFlags(value = {}) {
  return JSON.stringify(Object.entries(value).sort());
}
function validateCabalPlan(contents, directory2, lock2, localRepository, lockedExecutable) {
  const plan = JSON.parse(contents);
  if (!object(plan) || !Array.isArray(plan["install-plan"])) throw new Error("Invalid Cabal install plan");
  const allowed = new Map(lock2.packages.map((entry) => [entry.name, entry]));
  const pending = new Set(allowed.keys());
  const canonical = process.platform === "win32" ? realpathSync.native : realpathSync;
  const root = canonical(directory2);
  const executables = [];
  let localPackage = false;
  for (const entry of plan["install-plan"]) {
    if (
      !object(entry) ||
      typeof entry.type !== "string" ||
      typeof entry["pkg-name"] !== "string" ||
      typeof entry["pkg-version"] !== "string"
    )
      throw new Error("Invalid Cabal install plan entry");
    const name = entry["pkg-name"];
    if (entry.type === "pre-existing") {
      if (allowed.has(name)) throw new Error("Cabal replaced locked package ".concat(name));
      continue;
    }
    const source = object(entry["pkg-src"]) ? entry["pkg-src"] : void 0;
    if (source?.type === "local" && typeof source.path === "string") {
      const local = relative(root, canonical(source.path));
      if (isAbsolute(local) || /^\.\.(?:[/\\]|$)/.test(local))
        throw new Error("Cabal plan contains a package outside the selected root: ".concat(name));
      localPackage = true;
      const component = entry["component-name"];
      const file = entry["bin-file"];
      if (typeof component === "string" && component.startsWith("exe:")) {
        if (typeof file !== "string") throw new Error("Cabal executable output is missing for ".concat(component));
        executables.push({ name: component.slice("exe:".length), file });
      }
      continue;
    }
    const repository = object(source?.repo) ? source.repo : void 0;
    const sourceMatches =
      localRepository === void 0
        ? repository?.type === "secure-repo" && repository.uri === hackageRegistry
        : repository?.type === "local-repo-no-index" && repository.path === localRepository;
    const expected = allowed.get(name);
    const flags = entry.flags;
    if (
      source?.type !== "repo-tar" ||
      !sourceMatches ||
      entry["pkg-version"] !== expected?.version ||
      entry["pkg-src-sha256"] !== expected.archive_sha256 ||
      entry["pkg-cabal-sha256"] !== expected.cabal_sha256 ||
      (flags !== void 0 && !cabalFlags(flags)) ||
      lockedFlags(flags) !== lockedFlags(expected.flags)
    )
      throw new Error("Cabal plan departs from the Hackage lock at ".concat(name, "-").concat(entry["pkg-version"]));
    if (name === lockedExecutable && entry["component-name"] === "exe:".concat(name)) {
      const file = entry["bin-file"];
      if (typeof file !== "string") throw new Error("Cabal executable output is missing for ".concat(name));
      executables.push({ name, file });
    }
    pending.delete(name);
  }
  if (!localPackage) throw new Error("Cabal plan contains no local project packages");
  if (pending.size) throw new Error("Cabal plan did not use locked packages: ".concat([...pending].join(", ")));
  return executables;
}

// examples/languages/haskell/scripts/managed-release.mts
var [output, inputs, ghc, cabal] = process.argv.slice(2);
if (!output || !inputs || !ghc || !cabal || ![output, inputs, ghc, cabal].every(isAbsolute2))
  throw new Error("The managed Haskell builder must supply absolute output, input, GHC, and Cabal paths");
var directory = process.cwd();
if (existsSync("cabal.project.local"))
  throw new Error("Cabal project overrides are active. Use the tracked project and freeze files through Workbench.");
function metadata(file) {
  const info = statSync(file);
  if (!info.isFile() || info.size > cabalMetadataLimit) throw new Error("Invalid Cabal metadata: ".concat(file));
  return readFileSync(file, "utf8");
}
var lock = parseHackageLock(metadata("hackage-lock.json"));
validateCabalProject(metadata("cabal.project.freeze"), metadata("cabal.project"), lock);
var scratch = mkdtempSync(join(tmpdir(), "workbench-haskell-release-"));
try {
  const repository = join(scratch, "repository");
  mkdirSync(repository);
  for (const archive of lock.packages.flatMap(hackageArchives)) {
    const source = join(inputs, "hackage", archive.file);
    const info = statSync(source, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > hackageArchiveLimit)
      throw new Error("Missing or invalid managed Hackage input: ".concat(archive.file));
    const recipient = join(repository, archive.file);
    copyFileSync(source, recipient);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(recipient)) hash.update(chunk);
    if (hash.digest("hex") !== archive.sha256)
      throw new Error("Managed Hackage input does not match the lock: ".concat(archive.file));
  }
  const config = join(scratch, "cabal.config");
  writeFileSync(
    config,
    [
      "repository workbench-hackage",
      "  url: file+noindex:repository",
      "remote-repo-cache: ".concat(join(scratch, "packages")),
      "store-dir: ".concat(join(scratch, "store")),
      "write-ghc-environment-files: never",
      "",
    ].join("\n"),
  );
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(?:CABAL(?:_|$)|GHC(?:_|$))/i.test(name)),
  );
  const env = { ...inherited, CABAL_DIR: join(scratch, "cabal"), CABAL_CONFIG: config, GHC_ENVIRONMENT: "-" };
  const build = join(scratch, "build");
  const args = [
    "--project-dir=".concat(directory),
    "--builddir=".concat(build),
    "--with-compiler=".concat(ghc),
    "--with-hc-pkg=".concat(join(dirname(ghc), "ghc-pkg")),
    "--enable-tests",
  ];
  const run = (command) => execFileSync(cabal, command, { cwd: scratch, env, stdio: "inherit" });
  run(["update"]);
  run(["build", "all", "--dry-run", ...args]);
  const plan = join(build, "cache", "plan.json");
  validateCabalPlan(metadata(plan), directory, lock, "repository");
  run(["build", "exe:workbench-count", ...args]);
  const executable = validateCabalPlan(metadata(plan), directory, lock, "repository").find(
    ({ name }) => name === "workbench-count",
  )?.file;
  if (!executable) throw new Error("The Cabal release plan has no workbench-count executable");
  const file = realpathSync2(executable);
  const location = relative2(realpathSync2(build), file);
  if (isAbsolute2(location) || /^\.\.(?:\/|$)/.test(location))
    throw new Error("The Cabal release executable escapes the build directory");
  const bin = join(output, "bin");
  const licenses = join(output, "share", "licenses", "workbench-count");
  mkdirSync(bin, { recursive: true, mode: 493 });
  mkdirSync(licenses, { recursive: true, mode: 493 });
  copyFileSync(file, join(bin, "workbench-count"));
  chmodSync(join(bin, "workbench-count"), 493);
  for (const name of ["LICENSE", "SPLIT-LICENSE"]) {
    const target = join(licenses, name);
    copyFileSync(resolve(directory, name), target);
    chmodSync(target, 420);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtcmVsZWFzZS5tdHMiLCIuLi8uLi8uLi8uLi9hcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9jYWJhbC1wbGFuLm10cyIsIi4uLy4uLy4uLy4uL2FwcC9zcmMvY29yZS90b29sY2hhaW5zL2hhY2thZ2UtbG9jay5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgZXhlY0ZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHtcbiAgY2htb2RTeW5jLFxuICBjb3B5RmlsZVN5bmMsXG4gIGNyZWF0ZVJlYWRTdHJlYW0sXG4gIGV4aXN0c1N5bmMsXG4gIG1rZGlyU3luYyxcbiAgbWtkdGVtcFN5bmMsXG4gIHJlYWRGaWxlU3luYyxcbiAgcmVhbHBhdGhTeW5jLFxuICBybVN5bmMsXG4gIHN0YXRTeW5jLFxuICB3cml0ZUZpbGVTeW5jLFxufSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgdG1wZGlyIH0gZnJvbSBcIm5vZGU6b3NcIjtcbmltcG9ydCB7IGRpcm5hbWUsIGlzQWJzb2x1dGUsIGpvaW4sIHJlbGF0aXZlLCByZXNvbHZlIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgdmFsaWRhdGVDYWJhbFBsYW4gfSBmcm9tIFwiLi4vLi4vLi4vLi4vYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvY2FiYWwtcGxhbi5tdHNcIjtcbmltcG9ydCB7XG4gIGNhYmFsTWV0YWRhdGFMaW1pdCxcbiAgaGFja2FnZUFyY2hpdmVMaW1pdCxcbiAgaGFja2FnZUFyY2hpdmVzLFxuICBwYXJzZUhhY2thZ2VMb2NrLFxuICB2YWxpZGF0ZUNhYmFsUHJvamVjdCxcbn0gZnJvbSBcIi4uLy4uLy4uLy4uL2FwcC9zcmMvY29yZS90b29sY2hhaW5zL2hhY2thZ2UtbG9jay5tdHNcIjtcblxuY29uc3QgW291dHB1dCwgaW5wdXRzLCBnaGMsIGNhYmFsXSA9IHByb2Nlc3MuYXJndi5zbGljZSgyKTtcbmlmICghb3V0cHV0IHx8ICFpbnB1dHMgfHwgIWdoYyB8fCAhY2FiYWwgfHwgIVtvdXRwdXQsIGlucHV0cywgZ2hjLCBjYWJhbF0uZXZlcnkoaXNBYnNvbHV0ZSkpXG4gIHRocm93IG5ldyBFcnJvcihcIlRoZSBtYW5hZ2VkIEhhc2tlbGwgYnVpbGRlciBtdXN0IHN1cHBseSBhYnNvbHV0ZSBvdXRwdXQsIGlucHV0LCBHSEMsIGFuZCBDYWJhbCBwYXRoc1wiKTtcblxuY29uc3QgZGlyZWN0b3J5ID0gcHJvY2Vzcy5jd2QoKTtcbmlmIChleGlzdHNTeW5jKFwiY2FiYWwucHJvamVjdC5sb2NhbFwiKSlcbiAgdGhyb3cgbmV3IEVycm9yKFwiQ2FiYWwgcHJvamVjdCBvdmVycmlkZXMgYXJlIGFjdGl2ZS4gVXNlIHRoZSB0cmFja2VkIHByb2plY3QgYW5kIGZyZWV6ZSBmaWxlcyB0aHJvdWdoIFdvcmtiZW5jaC5cIik7XG5cbmZ1bmN0aW9uIG1ldGFkYXRhKGZpbGU6IHN0cmluZykge1xuICBjb25zdCBpbmZvID0gc3RhdFN5bmMoZmlsZSk7XG4gIGlmICghaW5mby5pc0ZpbGUoKSB8fCBpbmZvLnNpemUgPiBjYWJhbE1ldGFkYXRhTGltaXQpIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBDYWJhbCBtZXRhZGF0YTogJHtmaWxlfWApO1xuICByZXR1cm4gcmVhZEZpbGVTeW5jKGZpbGUsIFwidXRmOFwiKTtcbn1cblxuY29uc3QgbG9jayA9IHBhcnNlSGFja2FnZUxvY2sobWV0YWRhdGEoXCJoYWNrYWdlLWxvY2suanNvblwiKSk7XG52YWxpZGF0ZUNhYmFsUHJvamVjdChtZXRhZGF0YShcImNhYmFsLnByb2plY3QuZnJlZXplXCIpLCBtZXRhZGF0YShcImNhYmFsLnByb2plY3RcIiksIGxvY2spO1xuY29uc3Qgc2NyYXRjaCA9IG1rZHRlbXBTeW5jKGpvaW4odG1wZGlyKCksIFwid29ya2JlbmNoLWhhc2tlbGwtcmVsZWFzZS1cIikpO1xudHJ5IHtcbiAgY29uc3QgcmVwb3NpdG9yeSA9IGpvaW4oc2NyYXRjaCwgXCJyZXBvc2l0b3J5XCIpO1xuICBta2RpclN5bmMocmVwb3NpdG9yeSk7XG4gIGZvciAoY29uc3QgYXJjaGl2ZSBvZiBsb2NrLnBhY2thZ2VzLmZsYXRNYXAoaGFja2FnZUFyY2hpdmVzKSkge1xuICAgIGNvbnN0IHNvdXJjZSA9IGpvaW4oaW5wdXRzLCBcImhhY2thZ2VcIiwgYXJjaGl2ZS5maWxlKTtcbiAgICBjb25zdCBpbmZvID0gc3RhdFN5bmMoc291cmNlLCB7IHRocm93SWZOb0VudHJ5OiBmYWxzZSB9KTtcbiAgICBpZiAoIWluZm8/LmlzRmlsZSgpIHx8IGluZm8uc2l6ZSA+IGhhY2thZ2VBcmNoaXZlTGltaXQpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYE1pc3Npbmcgb3IgaW52YWxpZCBtYW5hZ2VkIEhhY2thZ2UgaW5wdXQ6ICR7YXJjaGl2ZS5maWxlfWApO1xuICAgIGNvbnN0IHJlY2lwaWVudCA9IGpvaW4ocmVwb3NpdG9yeSwgYXJjaGl2ZS5maWxlKTtcbiAgICBjb3B5RmlsZVN5bmMoc291cmNlLCByZWNpcGllbnQpO1xuICAgIGNvbnN0IGhhc2ggPSBjcmVhdGVIYXNoKFwic2hhMjU2XCIpO1xuICAgIGZvciBhd2FpdCAoY29uc3QgY2h1bmsgb2YgY3JlYXRlUmVhZFN0cmVhbShyZWNpcGllbnQpKSBoYXNoLnVwZGF0ZShjaHVuayBhcyBCdWZmZXIpO1xuICAgIGlmIChoYXNoLmRpZ2VzdChcImhleFwiKSAhPT0gYXJjaGl2ZS5zaGEyNTYpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYE1hbmFnZWQgSGFja2FnZSBpbnB1dCBkb2VzIG5vdCBtYXRjaCB0aGUgbG9jazogJHthcmNoaXZlLmZpbGV9YCk7XG4gIH1cblxuICBjb25zdCBjb25maWcgPSBqb2luKHNjcmF0Y2gsIFwiY2FiYWwuY29uZmlnXCIpO1xuICB3cml0ZUZpbGVTeW5jKFxuICAgIGNvbmZpZyxcbiAgICBbXG4gICAgICBcInJlcG9zaXRvcnkgd29ya2JlbmNoLWhhY2thZ2VcIixcbiAgICAgIFwiICB1cmw6IGZpbGUrbm9pbmRleDpyZXBvc2l0b3J5XCIsXG4gICAgICBgcmVtb3RlLXJlcG8tY2FjaGU6ICR7am9pbihzY3JhdGNoLCBcInBhY2thZ2VzXCIpfWAsXG4gICAgICBgc3RvcmUtZGlyOiAke2pvaW4oc2NyYXRjaCwgXCJzdG9yZVwiKX1gLFxuICAgICAgXCJ3cml0ZS1naGMtZW52aXJvbm1lbnQtZmlsZXM6IG5ldmVyXCIsXG4gICAgICBcIlwiLFxuICAgIF0uam9pbihcIlxcblwiKSxcbiAgKTtcbiAgY29uc3QgaW5oZXJpdGVkID0gT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgIE9iamVjdC5lbnRyaWVzKHByb2Nlc3MuZW52KS5maWx0ZXIoKFtuYW1lXSkgPT4gIS9eKD86Q0FCQUwoPzpffCQpfEdIQyg/Ol98JCkpL2kudGVzdChuYW1lKSksXG4gICk7XG4gIGNvbnN0IGVudiA9IHsgLi4uaW5oZXJpdGVkLCBDQUJBTF9ESVI6IGpvaW4oc2NyYXRjaCwgXCJjYWJhbFwiKSwgQ0FCQUxfQ09ORklHOiBjb25maWcsIEdIQ19FTlZJUk9OTUVOVDogXCItXCIgfTtcbiAgY29uc3QgYnVpbGQgPSBqb2luKHNjcmF0Y2gsIFwiYnVpbGRcIik7XG4gIGNvbnN0IGFyZ3MgPSBbXG4gICAgYC0tcHJvamVjdC1kaXI9JHtkaXJlY3Rvcnl9YCxcbiAgICBgLS1idWlsZGRpcj0ke2J1aWxkfWAsXG4gICAgYC0td2l0aC1jb21waWxlcj0ke2doY31gLFxuICAgIGAtLXdpdGgtaGMtcGtnPSR7am9pbihkaXJuYW1lKGdoYyksIFwiZ2hjLXBrZ1wiKX1gLFxuICAgIFwiLS1lbmFibGUtdGVzdHNcIixcbiAgXTtcbiAgY29uc3QgcnVuID0gKGNvbW1hbmQ6IHN0cmluZ1tdKSA9PiBleGVjRmlsZVN5bmMoY2FiYWwsIGNvbW1hbmQsIHsgY3dkOiBzY3JhdGNoLCBlbnYsIHN0ZGlvOiBcImluaGVyaXRcIiB9KTtcblxuICAvLyBVcGRhdGluZyB0aGlzIHJlcG9zaXRvcnkgaW5kZXhlcyB0aGUgdmVyaWZpZWQgZmlsZXMgYWxyZWFkeSBwcmVzZW50IGluIHRoZSBzY3JhdGNoIGRpcmVjdG9yeS5cbiAgcnVuKFtcInVwZGF0ZVwiXSk7XG4gIHJ1bihbXCJidWlsZFwiLCBcImFsbFwiLCBcIi0tZHJ5LXJ1blwiLCAuLi5hcmdzXSk7XG4gIGNvbnN0IHBsYW4gPSBqb2luKGJ1aWxkLCBcImNhY2hlXCIsIFwicGxhbi5qc29uXCIpO1xuICB2YWxpZGF0ZUNhYmFsUGxhbihtZXRhZGF0YShwbGFuKSwgZGlyZWN0b3J5LCBsb2NrLCBcInJlcG9zaXRvcnlcIik7XG5cbiAgcnVuKFtcImJ1aWxkXCIsIFwiZXhlOndvcmtiZW5jaC1jb3VudFwiLCAuLi5hcmdzXSk7XG4gIGNvbnN0IGV4ZWN1dGFibGUgPSB2YWxpZGF0ZUNhYmFsUGxhbihtZXRhZGF0YShwbGFuKSwgZGlyZWN0b3J5LCBsb2NrLCBcInJlcG9zaXRvcnlcIikuZmluZChcbiAgICAoeyBuYW1lIH0pID0+IG5hbWUgPT09IFwid29ya2JlbmNoLWNvdW50XCIsXG4gICk/LmZpbGU7XG4gIGlmICghZXhlY3V0YWJsZSkgdGhyb3cgbmV3IEVycm9yKFwiVGhlIENhYmFsIHJlbGVhc2UgcGxhbiBoYXMgbm8gd29ya2JlbmNoLWNvdW50IGV4ZWN1dGFibGVcIik7XG4gIGNvbnN0IGZpbGUgPSByZWFscGF0aFN5bmMoZXhlY3V0YWJsZSk7XG4gIGNvbnN0IGxvY2F0aW9uID0gcmVsYXRpdmUocmVhbHBhdGhTeW5jKGJ1aWxkKSwgZmlsZSk7XG4gIGlmIChpc0Fic29sdXRlKGxvY2F0aW9uKSB8fCAvXlxcLlxcLig/OlxcL3wkKS8udGVzdChsb2NhdGlvbikpXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIENhYmFsIHJlbGVhc2UgZXhlY3V0YWJsZSBlc2NhcGVzIHRoZSBidWlsZCBkaXJlY3RvcnlcIik7XG4gIGNvbnN0IGJpbiA9IGpvaW4ob3V0cHV0LCBcImJpblwiKTtcbiAgY29uc3QgbGljZW5zZXMgPSBqb2luKG91dHB1dCwgXCJzaGFyZVwiLCBcImxpY2Vuc2VzXCIsIFwid29ya2JlbmNoLWNvdW50XCIpO1xuICBta2RpclN5bmMoYmluLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgbW9kZTogMG83NTUgfSk7XG4gIG1rZGlyU3luYyhsaWNlbnNlcywgeyByZWN1cnNpdmU6IHRydWUsIG1vZGU6IDBvNzU1IH0pO1xuICBjb3B5RmlsZVN5bmMoZmlsZSwgam9pbihiaW4sIFwid29ya2JlbmNoLWNvdW50XCIpKTtcbiAgY2htb2RTeW5jKGpvaW4oYmluLCBcIndvcmtiZW5jaC1jb3VudFwiKSwgMG83NTUpO1xuICBmb3IgKGNvbnN0IG5hbWUgb2YgW1wiTElDRU5TRVwiLCBcIlNQTElULUxJQ0VOU0VcIl0pIHtcbiAgICBjb25zdCB0YXJnZXQgPSBqb2luKGxpY2Vuc2VzLCBuYW1lKTtcbiAgICBjb3B5RmlsZVN5bmMocmVzb2x2ZShkaXJlY3RvcnksIG5hbWUpLCB0YXJnZXQpO1xuICAgIGNobW9kU3luYyh0YXJnZXQsIDBvNjQ0KTtcbiAgfVxufSBmaW5hbGx5IHtcbiAgcm1TeW5jKHNjcmF0Y2gsIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbn1cbiIsImltcG9ydCB7IHJlYWxwYXRoU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBpc0Fic29sdXRlLCByZWxhdGl2ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IGNhYmFsRmxhZ3MsIGhhY2thZ2VSZWdpc3RyeSwgb2JqZWN0LCB0eXBlIEhhY2thZ2VMb2NrIH0gZnJvbSBcIi4vaGFja2FnZS1sb2NrLm10c1wiO1xuXG5pbnRlcmZhY2UgQ2FiYWxFeGVjdXRhYmxlIHtcbiAgbmFtZTogc3RyaW5nO1xuICBmaWxlOiBzdHJpbmc7XG59XG5cbmZ1bmN0aW9uIGxvY2tlZEZsYWdzKHZhbHVlOiBSZWNvcmQ8c3RyaW5nLCBib29sZWFuPiA9IHt9KSB7XG4gIHJldHVybiBKU09OLnN0cmluZ2lmeShPYmplY3QuZW50cmllcyh2YWx1ZSkuc29ydCgpKTtcbn1cblxuLyoqIFJlc29sdmUgZXhhY3RseSB0aGUgbG9ja2VkIHRoaXJkLXBhcnR5IHBhY2thZ2VzIGFuZCByZXR1cm4gdGhlIHByb2plY3Qtb3duZWQgZXhlY3V0YWJsZSBvdXRwdXRzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHZhbGlkYXRlQ2FiYWxQbGFuKFxuICBjb250ZW50czogc3RyaW5nLFxuICBkaXJlY3Rvcnk6IHN0cmluZyxcbiAgbG9jazogSGFja2FnZUxvY2ssXG4gIGxvY2FsUmVwb3NpdG9yeT86IHN0cmluZyxcbiAgbG9ja2VkRXhlY3V0YWJsZT86IHN0cmluZyxcbik6IENhYmFsRXhlY3V0YWJsZVtdIHtcbiAgY29uc3QgcGxhbjogdW5rbm93biA9IEpTT04ucGFyc2UoY29udGVudHMpO1xuICBpZiAoIW9iamVjdChwbGFuKSB8fCAhQXJyYXkuaXNBcnJheShwbGFuW1wiaW5zdGFsbC1wbGFuXCJdKSkgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBDYWJhbCBpbnN0YWxsIHBsYW5cIik7XG5cbiAgY29uc3QgYWxsb3dlZCA9IG5ldyBNYXAobG9jay5wYWNrYWdlcy5tYXAoKGVudHJ5KSA9PiBbZW50cnkubmFtZSwgZW50cnldKSk7XG4gIGNvbnN0IHBlbmRpbmcgPSBuZXcgU2V0KGFsbG93ZWQua2V5cygpKTtcbiAgLy8gQ2FiYWwgcmVwb3J0cyB0aGUgcGh5c2ljYWwgY2hlY2tvdXQgd2hlbiBHaXRIdWIgQWN0aW9ucyB1c2VzIGEgc2hvcnRlbmVkIFdpbmRvd3MgcGF0aC5cbiAgY29uc3QgY2Fub25pY2FsID0gcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiID8gcmVhbHBhdGhTeW5jLm5hdGl2ZSA6IHJlYWxwYXRoU3luYztcbiAgY29uc3Qgcm9vdCA9IGNhbm9uaWNhbChkaXJlY3RvcnkpO1xuICBjb25zdCBleGVjdXRhYmxlczogQ2FiYWxFeGVjdXRhYmxlW10gPSBbXTtcbiAgbGV0IGxvY2FsUGFja2FnZSA9IGZhbHNlO1xuICBmb3IgKGNvbnN0IGVudHJ5IG9mIHBsYW5bXCJpbnN0YWxsLXBsYW5cIl0gYXMgdW5rbm93bltdKSB7XG4gICAgaWYgKFxuICAgICAgIW9iamVjdChlbnRyeSkgfHxcbiAgICAgIHR5cGVvZiBlbnRyeS50eXBlICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICB0eXBlb2YgZW50cnlbXCJwa2ctbmFtZVwiXSAhPT0gXCJzdHJpbmdcIiB8fFxuICAgICAgdHlwZW9mIGVudHJ5W1wicGtnLXZlcnNpb25cIl0gIT09IFwic3RyaW5nXCJcbiAgICApXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIENhYmFsIGluc3RhbGwgcGxhbiBlbnRyeVwiKTtcbiAgICBjb25zdCBuYW1lID0gZW50cnlbXCJwa2ctbmFtZVwiXTtcbiAgICBpZiAoZW50cnkudHlwZSA9PT0gXCJwcmUtZXhpc3RpbmdcIikge1xuICAgICAgaWYgKGFsbG93ZWQuaGFzKG5hbWUpKSB0aHJvdyBuZXcgRXJyb3IoYENhYmFsIHJlcGxhY2VkIGxvY2tlZCBwYWNrYWdlICR7bmFtZX1gKTtcbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cbiAgICBjb25zdCBzb3VyY2UgPSBvYmplY3QoZW50cnlbXCJwa2ctc3JjXCJdKSA/IGVudHJ5W1wicGtnLXNyY1wiXSA6IHVuZGVmaW5lZDtcbiAgICBpZiAoc291cmNlPy50eXBlID09PSBcImxvY2FsXCIgJiYgdHlwZW9mIHNvdXJjZS5wYXRoID09PSBcInN0cmluZ1wiKSB7XG4gICAgICBjb25zdCBsb2NhbCA9IHJlbGF0aXZlKHJvb3QsIGNhbm9uaWNhbChzb3VyY2UucGF0aCkpO1xuICAgICAgaWYgKGlzQWJzb2x1dGUobG9jYWwpIHx8IC9eXFwuXFwuKD86Wy9cXFxcXXwkKS8udGVzdChsb2NhbCkpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgQ2FiYWwgcGxhbiBjb250YWlucyBhIHBhY2thZ2Ugb3V0c2lkZSB0aGUgc2VsZWN0ZWQgcm9vdDogJHtuYW1lfWApO1xuICAgICAgbG9jYWxQYWNrYWdlID0gdHJ1ZTtcbiAgICAgIGNvbnN0IGNvbXBvbmVudCA9IGVudHJ5W1wiY29tcG9uZW50LW5hbWVcIl07XG4gICAgICBjb25zdCBmaWxlID0gZW50cnlbXCJiaW4tZmlsZVwiXTtcbiAgICAgIGlmICh0eXBlb2YgY29tcG9uZW50ID09PSBcInN0cmluZ1wiICYmIGNvbXBvbmVudC5zdGFydHNXaXRoKFwiZXhlOlwiKSkge1xuICAgICAgICBpZiAodHlwZW9mIGZpbGUgIT09IFwic3RyaW5nXCIpIHRocm93IG5ldyBFcnJvcihgQ2FiYWwgZXhlY3V0YWJsZSBvdXRwdXQgaXMgbWlzc2luZyBmb3IgJHtjb21wb25lbnR9YCk7XG4gICAgICAgIGV4ZWN1dGFibGVzLnB1c2goeyBuYW1lOiBjb21wb25lbnQuc2xpY2UoXCJleGU6XCIubGVuZ3RoKSwgZmlsZSB9KTtcbiAgICAgIH1cbiAgICAgIGNvbnRpbnVlO1xuICAgIH1cbiAgICBjb25zdCByZXBvc2l0b3J5ID0gb2JqZWN0KHNvdXJjZT8ucmVwbykgPyBzb3VyY2UucmVwbyA6IHVuZGVmaW5lZDtcbiAgICBjb25zdCBzb3VyY2VNYXRjaGVzID1cbiAgICAgIGxvY2FsUmVwb3NpdG9yeSA9PT0gdW5kZWZpbmVkXG4gICAgICAgID8gcmVwb3NpdG9yeT8udHlwZSA9PT0gXCJzZWN1cmUtcmVwb1wiICYmIHJlcG9zaXRvcnkudXJpID09PSBoYWNrYWdlUmVnaXN0cnlcbiAgICAgICAgOiByZXBvc2l0b3J5Py50eXBlID09PSBcImxvY2FsLXJlcG8tbm8taW5kZXhcIiAmJiByZXBvc2l0b3J5LnBhdGggPT09IGxvY2FsUmVwb3NpdG9yeTtcbiAgICBjb25zdCBleHBlY3RlZCA9IGFsbG93ZWQuZ2V0KG5hbWUpO1xuICAgIGNvbnN0IGZsYWdzID0gZW50cnkuZmxhZ3M7XG4gICAgaWYgKFxuICAgICAgc291cmNlPy50eXBlICE9PSBcInJlcG8tdGFyXCIgfHxcbiAgICAgICFzb3VyY2VNYXRjaGVzIHx8XG4gICAgICBlbnRyeVtcInBrZy12ZXJzaW9uXCJdICE9PSBleHBlY3RlZD8udmVyc2lvbiB8fFxuICAgICAgZW50cnlbXCJwa2ctc3JjLXNoYTI1NlwiXSAhPT0gZXhwZWN0ZWQuYXJjaGl2ZV9zaGEyNTYgfHxcbiAgICAgIGVudHJ5W1wicGtnLWNhYmFsLXNoYTI1NlwiXSAhPT0gZXhwZWN0ZWQuY2FiYWxfc2hhMjU2IHx8XG4gICAgICAoZmxhZ3MgIT09IHVuZGVmaW5lZCAmJiAhY2FiYWxGbGFncyhmbGFncykpIHx8XG4gICAgICBsb2NrZWRGbGFncyhmbGFncykgIT09IGxvY2tlZEZsYWdzKGV4cGVjdGVkLmZsYWdzKVxuICAgIClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgQ2FiYWwgcGxhbiBkZXBhcnRzIGZyb20gdGhlIEhhY2thZ2UgbG9jayBhdCAke25hbWV9LSR7ZW50cnlbXCJwa2ctdmVyc2lvblwiXX1gKTtcbiAgICBpZiAobmFtZSA9PT0gbG9ja2VkRXhlY3V0YWJsZSAmJiBlbnRyeVtcImNvbXBvbmVudC1uYW1lXCJdID09PSBgZXhlOiR7bmFtZX1gKSB7XG4gICAgICBjb25zdCBmaWxlID0gZW50cnlbXCJiaW4tZmlsZVwiXTtcbiAgICAgIGlmICh0eXBlb2YgZmlsZSAhPT0gXCJzdHJpbmdcIikgdGhyb3cgbmV3IEVycm9yKGBDYWJhbCBleGVjdXRhYmxlIG91dHB1dCBpcyBtaXNzaW5nIGZvciAke25hbWV9YCk7XG4gICAgICBleGVjdXRhYmxlcy5wdXNoKHsgbmFtZSwgZmlsZSB9KTtcbiAgICB9XG4gICAgcGVuZGluZy5kZWxldGUobmFtZSk7XG4gIH1cbiAgaWYgKCFsb2NhbFBhY2thZ2UpIHRocm93IG5ldyBFcnJvcihcIkNhYmFsIHBsYW4gY29udGFpbnMgbm8gbG9jYWwgcHJvamVjdCBwYWNrYWdlc1wiKTtcbiAgaWYgKHBlbmRpbmcuc2l6ZSkgdGhyb3cgbmV3IEVycm9yKGBDYWJhbCBwbGFuIGRpZCBub3QgdXNlIGxvY2tlZCBwYWNrYWdlczogJHtbLi4ucGVuZGluZ10uam9pbihcIiwgXCIpfWApO1xuICByZXR1cm4gZXhlY3V0YWJsZXM7XG59XG4iLCJleHBvcnQgY29uc3QgaGFja2FnZVJlZ2lzdHJ5ID0gXCJodHRwczovL2hhY2thZ2UtY29udGVudC5oYXNrZWxsLm9yZy9cIjtcbmV4cG9ydCBjb25zdCBjYWJhbE1ldGFkYXRhTGltaXQgPSAxNiAqIDEwMjQgKiogMjtcbmV4cG9ydCBjb25zdCBoYWNrYWdlQXJjaGl2ZUxpbWl0ID0gNTEyICogMTAyNCAqKiAyO1xuY29uc3QgZGlnZXN0ID0gL15bYS1mMC05XXs2NH0kLztcblxuZXhwb3J0IGludGVyZmFjZSBIYWNrYWdlUGFja2FnZSB7XG4gIG5hbWU6IHN0cmluZztcbiAgdmVyc2lvbjogc3RyaW5nO1xuICByZXZpc2lvbjogbnVtYmVyO1xuICBhcmNoaXZlX3NoYTI1Njogc3RyaW5nO1xuICBjYWJhbF9zaGEyNTY6IHN0cmluZztcbiAgZmxhZ3M/OiBSZWNvcmQ8c3RyaW5nLCBib29sZWFuPjtcbn1cblxuZXhwb3J0IGludGVyZmFjZSBIYWNrYWdlTG9jayB7XG4gIHNjaGVtYV92ZXJzaW9uOiAxO1xuICBpbmRleF9zdGF0ZTogc3RyaW5nO1xuICBwYWNrYWdlczogSGFja2FnZVBhY2thZ2VbXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHBhcnNlSGFja2FnZUxvY2soY29udGVudHM6IHN0cmluZyk6IEhhY2thZ2VMb2NrIHtcbiAgY29uc3QgbG9jazogdW5rbm93biA9IEpTT04ucGFyc2UoY29udGVudHMpO1xuICBpZiAoXG4gICAgIW9iamVjdChsb2NrKSB8fFxuICAgIGxvY2suc2NoZW1hX3ZlcnNpb24gIT09IDEgfHxcbiAgICB0eXBlb2YgbG9jay5pbmRleF9zdGF0ZSAhPT0gXCJzdHJpbmdcIiB8fFxuICAgICEvXlxcZHs0fS1cXGR7Mn0tXFxkezJ9VFxcZHsyfTpcXGR7Mn06XFxkezJ9WiQvLnRlc3QobG9jay5pbmRleF9zdGF0ZSkgfHxcbiAgICAhQXJyYXkuaXNBcnJheShsb2NrLnBhY2thZ2VzKVxuICApXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBoYWNrYWdlLWxvY2suanNvblwiKTtcbiAgY29uc3QgbmFtZXMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgY29uc3QgcGFja2FnZXMgPSBsb2NrLnBhY2thZ2VzLm1hcCgoZW50cnk6IHVua25vd24pOiBIYWNrYWdlUGFja2FnZSA9PiB7XG4gICAgaWYgKFxuICAgICAgIW9iamVjdChlbnRyeSkgfHxcbiAgICAgIHR5cGVvZiBlbnRyeS5uYW1lICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAhL15bYS16QS1aMC05XSsoPzotW2EtekEtWjAtOV0rKSokLy50ZXN0KGVudHJ5Lm5hbWUpIHx8XG4gICAgICB0eXBlb2YgZW50cnkudmVyc2lvbiAhPT0gXCJzdHJpbmdcIiB8fFxuICAgICAgIS9eXFxkKyg/OlxcLlxcZCspKiQvLnRlc3QoZW50cnkudmVyc2lvbikgfHxcbiAgICAgIHR5cGVvZiBlbnRyeS5yZXZpc2lvbiAhPT0gXCJudW1iZXJcIiB8fFxuICAgICAgIU51bWJlci5pc1NhZmVJbnRlZ2VyKGVudHJ5LnJldmlzaW9uKSB8fFxuICAgICAgZW50cnkucmV2aXNpb24gPCAwIHx8XG4gICAgICB0eXBlb2YgZW50cnkuYXJjaGl2ZV9zaGEyNTYgIT09IFwic3RyaW5nXCIgfHxcbiAgICAgICFkaWdlc3QudGVzdChlbnRyeS5hcmNoaXZlX3NoYTI1NikgfHxcbiAgICAgIHR5cGVvZiBlbnRyeS5jYWJhbF9zaGEyNTYgIT09IFwic3RyaW5nXCIgfHxcbiAgICAgICFkaWdlc3QudGVzdChlbnRyeS5jYWJhbF9zaGEyNTYpIHx8XG4gICAgICAoZW50cnkuZmxhZ3MgIT09IHVuZGVmaW5lZCAmJiAhY2FiYWxGbGFncyhlbnRyeS5mbGFncykpIHx8XG4gICAgICBuYW1lcy5oYXMoZW50cnkubmFtZSlcbiAgICApXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIG9yIGR1cGxpY2F0ZSBsb2NrZWQgSGFja2FnZSBwYWNrYWdlXCIpO1xuICAgIG5hbWVzLmFkZChlbnRyeS5uYW1lKTtcbiAgICByZXR1cm4ge1xuICAgICAgbmFtZTogZW50cnkubmFtZSxcbiAgICAgIHZlcnNpb246IGVudHJ5LnZlcnNpb24sXG4gICAgICByZXZpc2lvbjogZW50cnkucmV2aXNpb24sXG4gICAgICBhcmNoaXZlX3NoYTI1NjogZW50cnkuYXJjaGl2ZV9zaGEyNTYsXG4gICAgICBjYWJhbF9zaGEyNTY6IGVudHJ5LmNhYmFsX3NoYTI1NixcbiAgICAgIC4uLihlbnRyeS5mbGFncyA9PT0gdW5kZWZpbmVkID8ge30gOiB7IGZsYWdzOiBlbnRyeS5mbGFncyB9KSxcbiAgICB9O1xuICB9KTtcbiAgcmV0dXJuIHsgc2NoZW1hX3ZlcnNpb246IDEsIGluZGV4X3N0YXRlOiBsb2NrLmluZGV4X3N0YXRlLCBwYWNrYWdlcyB9O1xufVxuXG5leHBvcnQgZnVuY3Rpb24gdmFsaWRhdGVDYWJhbFByb2plY3QoZnJlZXplOiBzdHJpbmcsIHByb2plY3Q6IHN0cmluZywgbG9jazogSGFja2FnZUxvY2spIHtcbiAgY29uc3QgY29tbWVudHMgPSAvXlsgXFx0XSotLS4qJC9nbTtcbiAgY29uc3QgY29uc3RyYWludHMgPSBmcmVlemUucmVwbGFjZShjb21tZW50cywgXCJcIik7XG4gIGNvbnN0IHNvdXJjZSA9IHByb2plY3QucmVwbGFjZShjb21tZW50cywgXCJcIik7XG4gIGNvbnN0IHN0YXRlID0gL15pbmRleC1zdGF0ZTpcXHMqKD86aGFja2FnZVxcLmhhc2tlbGxcXC5vcmcgKyk/KFxcUyspXFxzKiQvbS5leGVjKGNvbnN0cmFpbnRzKT8uWzFdO1xuICBpZiAoc3RhdGUgIT09IGxvY2suaW5kZXhfc3RhdGUpIHRocm93IG5ldyBFcnJvcihcIkNhYmFsIGZyZWV6ZSBhbmQgSGFja2FnZSBsb2NrIGluZGV4IHN0YXRlcyBkaWZmZXJcIik7XG4gIGZvciAoY29uc3QgZW50cnkgb2YgbG9jay5wYWNrYWdlcykge1xuICAgIGNvbnN0IHZlcnNpb24gPSBlbnRyeS52ZXJzaW9uLnJlcGxhY2VBbGwoXCIuXCIsIFwiXFxcXC5cIik7XG4gICAgY29uc3QgcGlubmVkID0gbmV3IFJlZ0V4cChTdHJpbmcucmF3YCg/Ol58W1xccyxdKSg/OmFueVxcLik/JHtlbnRyeS5uYW1lfVxccyo9PVxccyoke3ZlcnNpb259KD89W1xccyxdfCQpYCwgXCJtXCIpO1xuICAgIGlmICghcGlubmVkLnRlc3QoY29uc3RyYWludHMpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBDYWJhbCBmcmVlemUgaXMgbWlzc2luZyB0aGUgZXhhY3QgJHtlbnRyeS5uYW1lfS0ke2VudHJ5LnZlcnNpb259IGNvbnN0cmFpbnRgKTtcbiAgfVxuICBpZiAoXG4gICAgW3NvdXJjZSwgY29uc3RyYWludHNdLnNvbWUoXG4gICAgICAodGV4dCkgPT5cbiAgICAgICAgL15cXHMqKD86c291cmNlLXJlcG9zaXRvcnktcGFja2FnZVxcYnxyZXBvc2l0b3J5XFxifGltcG9ydFxccyo6fHBhY2thZ2UtZGJzXFxzKjp8c3RvcmUtZGlyXFxzKjopL2ltLnRlc3QodGV4dCkgfHxcbiAgICAgICAgL1xcYig/Omh0dHBzP3xmaWxlfGdpdHxzc2gpOlxcL1xcLy9pLnRlc3QodGV4dCksXG4gICAgKVxuICApXG4gICAgdGhyb3cgbmV3IEVycm9yKFwiV29ya2JlbmNoIENhYmFsIGNoZWNrcyByZXF1aXJlIGNvbnRhaW5lZCBsb2NhbCBwcm9qZWN0IHBhY2thZ2VzIGFuZCBsb2NrZWQgSGFja2FnZSBkZXBlbmRlbmNpZXNcIik7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBoYWNrYWdlQXJjaGl2ZXMoZW50cnk6IEhhY2thZ2VQYWNrYWdlKSB7XG4gIGNvbnN0IGlkID0gYCR7ZW50cnkubmFtZX0tJHtlbnRyeS52ZXJzaW9ufWA7XG4gIHJldHVybiBbXG4gICAgeyBmaWxlOiBgJHtpZH0udGFyLmd6YCwgdXJsOiBgJHtoYWNrYWdlUmVnaXN0cnl9cGFja2FnZS8ke2lkfS8ke2lkfS50YXIuZ3pgLCBzaGEyNTY6IGVudHJ5LmFyY2hpdmVfc2hhMjU2IH0sXG4gICAge1xuICAgICAgZmlsZTogYCR7aWR9LmNhYmFsYCxcbiAgICAgIHVybDogYCR7aGFja2FnZVJlZ2lzdHJ5fXBhY2thZ2UvJHtpZH0vcmV2aXNpb24vJHtTdHJpbmcoZW50cnkucmV2aXNpb24pfS5jYWJhbGAsXG4gICAgICBzaGEyNTY6IGVudHJ5LmNhYmFsX3NoYTI1NixcbiAgICB9LFxuICBdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gb2JqZWN0KHZhbHVlOiB1bmtub3duKTogdmFsdWUgaXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4ge1xuICByZXR1cm4gdmFsdWUgIT09IG51bGwgJiYgdHlwZW9mIHZhbHVlID09PSBcIm9iamVjdFwiICYmICFBcnJheS5pc0FycmF5KHZhbHVlKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNhYmFsRmxhZ3ModmFsdWU6IHVua25vd24pOiB2YWx1ZSBpcyBSZWNvcmQ8c3RyaW5nLCBib29sZWFuPiB7XG4gIHJldHVybiBvYmplY3QodmFsdWUpICYmIE9iamVjdC52YWx1ZXModmFsdWUpLmV2ZXJ5KChmbGFnKSA9PiB0eXBlb2YgZmxhZyA9PT0gXCJib29sZWFuXCIpO1xufVxuIl0sIm1hcHBpbmdzIjoiOzs7Ozs7QUFBQSxTQUFTLG9CQUFvQjtBQUM3QixTQUFTLGtCQUFrQjtBQUMzQjtBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBLGdCQUFBQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLE9BQ0s7QUFDUCxTQUFTLGNBQWM7QUFDdkIsU0FBUyxTQUFTLGNBQUFDLGFBQVksTUFBTSxZQUFBQyxXQUFVLGVBQWU7OztBQ2hCN0QsU0FBUyxvQkFBb0I7QUFDN0IsU0FBUyxZQUFZLGdCQUFnQjs7O0FDRDlCLElBQU0sa0JBQWtCO0FBQ3hCLElBQU0scUJBQXFCLEtBQUssUUFBUTtBQUN4QyxJQUFNLHNCQUFzQixNQUFNLFFBQVE7QUFDakQsSUFBTSxTQUFTO0FBaUJSLFNBQVMsaUJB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QUFXLEtBQUssUUFBUSxTQUFTLFlBQVksaUJBQWlCO0FBQ3BFLFlBQVUsS0FBSyxFQUFFLFdBQVcsTUFBTSxNQUFNLElBQU0sQ0FBQztBQUMvQyxZQUFVLFVBQVUsRUFBRSxXQUFXLE1BQU0sTUFBTSxJQUFNLENBQUM7QUFDcEQsZUFBYSxNQUFNLEtBQUssS0FBSyxpQkFBaUIsQ0FBQztBQUMvQyxZQUFVLEtBQUssS0FBSyxpQkFBaUIsR0FBRyxHQUFLO0FBQzdDLGFBQVcsUUFBUSxDQUFDLFdBQVcsZUFBZSxHQUFHO0FBQy9DLFVBQU0sU0FBUyxLQUFLLFVBQVUsSUFBSTtBQUNsQyxpQkFBYSxRQUFRLFdBQVcsSUFBSSxHQUFHLE1BQU07QUFDN0MsY0FBVSxRQUFRLEdBQUs7QUFBQSxFQUN6QjtBQUNGLFVBQUU7QUFDQSxTQUFPLFNBQVMsRUFBRSxXQUFXLE1BQU0sT0FBTyxLQUFLLENBQUM7QUFDbEQ7IiwibmFtZXMiOlsicmVhbHBhdGhTeW5jIiwiaXNBYnNvbHV0ZSIsInJlbGF0aXZlIiwibG9jayIsImRpcmVjdG9yeSIsImxvY2siLCJpc0Fic29sdXRlIiwicmVhbHBhdGhTeW5jIiwicmVsYXRpdmUiXSwiZmlsZSI6ImV4YW1wbGVzL2xhbmd1YWdlcy9oYXNrZWxsL3NjcmlwdHMvbWFuYWdlZC1yZWxlYXNlLm1qcyJ9
