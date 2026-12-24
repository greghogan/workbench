// Generated from managed-inputs.mts; edit the TypeScript source.
var __freeze = Object.freeze;
var __defProp = Object.defineProperty;
var __template = (cooked, raw) => __freeze(__defProp(cooked, "raw", { value: __freeze(raw || cooked.slice()) }));

// examples/languages/haskell/scripts/managed-inputs.mts
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

// app/src/core/toolchains/hackage-lock.mts
var hackageRegistry = "https://hackage-content.haskell.org/";
var cabalMetadataLimit = 16 * 1024 ** 2;
var hackageArchiveLimit = 512 * 1024 ** 2;
var digest = /^[a-f0-9]{64}$/;
function parseHackageLock(contents2) {
  const lock2 = JSON.parse(contents2);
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

// examples/languages/haskell/scripts/managed-inputs.mts
var root = resolve(import.meta.dirname, "..");
var read = (file) => readFileSync(join(root, file), "utf8");
var lock = parseHackageLock(read("hackage-lock.json"));
validateCabalProject(read("cabal.project.freeze"), read("cabal.project"), lock);
var declaration = {
  schema_version: 1,
  source_hashes: Object.fromEntries(
    ["cabal.project.freeze", "hackage-lock.json"].map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(join(root, file)))
        .digest("hex"),
    ]),
  ),
  inputs: lock.packages.flatMap(hackageArchives).map(({ file, url, sha256 }) => ({
    url,
    hash: "sha256-".concat(Buffer.from(sha256, "hex").toString("base64")),
    destination: "hackage/".concat(file),
  })),
};
var manifest = join(root, "managed-extra-inputs.json");
var contents = JSON.stringify(declaration, null, 2) + "\n";
var args = process.argv.slice(2);
if (args.length === 0) writeFileSync(manifest, contents);
else if (args.length === 1 && args[0] === "--check") {
  if (readFileSync(manifest, "utf8") !== contents)
    throw new Error("Regenerate the Haskell managed inputs from the lock");
} else throw new Error("Use --check to check the generated Haskell managed inputs");
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtaW5wdXRzLm10cyIsIi4uLy4uLy4uLy4uL2FwcC9zcmMvY29yZS90b29sY2hhaW5zL2hhY2thZ2UtbG9jay5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHsgcmVhZEZpbGVTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4sIHJlc29sdmUgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQge1xuICBoYWNrYWdlQXJjaGl2ZXMsXG4gIHBhcnNlSGFja2FnZUxvY2ssXG4gIHZhbGlkYXRlQ2FiYWxQcm9qZWN0LFxufSBmcm9tIFwiLi4vLi4vLi4vLi4vYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvaGFja2FnZS1sb2NrLm10c1wiO1xuXG5jb25zdCByb290ID0gcmVzb2x2ZShpbXBvcnQubWV0YS5kaXJuYW1lLCBcIi4uXCIpO1xuY29uc3QgcmVhZCA9IChmaWxlOiBzdHJpbmcpID0+IHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIGZpbGUpLCBcInV0ZjhcIik7XG5jb25zdCBsb2NrID0gcGFyc2VIYWNrYWdlTG9jayhyZWFkKFwiaGFja2FnZS1sb2NrLmpzb25cIikpO1xudmFsaWRhdGVDYWJhbFByb2plY3QocmVhZChcImNhYmFsLnByb2plY3QuZnJlZXplXCIpLCByZWFkKFwiY2FiYWwucHJvamVjdFwiKSwgbG9jayk7XG5cbmNvbnN0IGRlY2xhcmF0aW9uID0ge1xuICBzY2hlbWFfdmVyc2lvbjogMSxcbiAgc291cmNlX2hhc2hlczogT2JqZWN0LmZyb21FbnRyaWVzKFxuICAgIFtcImNhYmFsLnByb2plY3QuZnJlZXplXCIsIFwiaGFja2FnZS1sb2NrLmpzb25cIl0ubWFwKChmaWxlKSA9PiBbXG4gICAgICBmaWxlLFxuICAgICAgY3JlYXRlSGFzaChcInNoYTI1NlwiKVxuICAgICAgICAudXBkYXRlKHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIGZpbGUpKSlcbiAgICAgICAgLmRpZ2VzdChcImhleFwiKSxcbiAgICBdKSxcbiAgKSxcbiAgaW5wdXRzOiBsb2NrLnBhY2thZ2VzLmZsYXRNYXAoaGFja2FnZUFyY2hpdmVzKS5tYXAoKHsgZmlsZSwgdXJsLCBzaGEyNTYgfSkgPT4gKHtcbiAgICB1cmwsXG4gICAgaGFzaDogYHNoYTI1Ni0ke0J1ZmZlci5mcm9tKHNoYTI1NiwgXCJoZXhcIikudG9TdHJpbmcoXCJiYXNlNjRcIil9YCxcbiAgICBkZXN0aW5hdGlvbjogYGhhY2thZ2UvJHtmaWxlfWAsXG4gIH0pKSxcbn07XG5jb25zdCBtYW5pZmVzdCA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLWV4dHJhLWlucHV0cy5qc29uXCIpO1xuY29uc3QgY29udGVudHMgPSBKU09OLnN0cmluZ2lmeShkZWNsYXJhdGlvbiwgbnVsbCwgMikgKyBcIlxcblwiO1xuY29uc3QgYXJncyA9IHByb2Nlc3MuYXJndi5zbGljZSgyKTtcbmlmIChhcmdzLmxlbmd0aCA9PT0gMCkgd3JpdGVGaWxlU3luYyhtYW5pZmVzdCwgY29udGVudHMpO1xuZWxzZSBpZiAoYXJncy5sZW5ndGggPT09IDEgJiYgYXJnc1swXSA9PT0gXCItLWNoZWNrXCIpIHtcbiAgaWYgKHJlYWRGaWxlU3luYyhtYW5pZmVzdCwgXCJ1dGY4XCIpICE9PSBjb250ZW50cylcbiAgICB0aHJvdyBuZXcgRXJyb3IoXCJSZWdlbmVyYXRlIHRoZSBIYXNrZWxsIG1hbmFnZWQgaW5wdXRzIGZyb20gdGhlIGxvY2tcIik7XG59IGVsc2UgdGhyb3cgbmV3IEVycm9yKFwiVXNlIC0tY2hlY2sgdG8gY2hlY2sgdGhlIGdlbmVyYXRlZCBIYXNrZWxsIG1hbmFnZWQgaW5wdXRzXCIpO1xuIiwiZXhwb3J0IGNvbnN0IGhhY2thZ2VSZWdpc3RyeSA9IFwiaHR0cHM6Ly9oYWNrYWdlLWNvbnRlbnQuaGFza2VsbC5vcmcvXCI7XG5leHBvcnQgY29uc3QgY2FiYWxNZXRhZGF0YUxpbWl0ID0gMTYgKiAxMDI0ICoqIDI7XG5leHBvcnQgY29uc3QgaGFja2FnZUFyY2hpdmVMaW1pdCA9IDUxMiAqIDEwMjQgKiogMjtcbmNvbnN0IGRpZ2VzdCA9IC9eW2EtZjAtOV17NjR9JC87XG5cbmV4cG9ydCBpbnRlcmZhY2UgSGFja2FnZVBhY2thZ2Uge1xuICBuYW1lOiBzdHJpbmc7XG4gIHZlcnNpb246IHN0cmluZztcbiAgcmV2aXNpb246IG51bWJlcjtcbiAgYXJjaGl2ZV9zaGEyNTY6IHN0cmluZztcbiAgY2FiYWxfc2hhMjU2OiBzdHJpbmc7XG4gIGZsYWdzPzogUmVjb3JkPHN0cmluZywgYm9vbGVhbj47XG59XG5cbmV4cG9ydCBpbnRlcmZhY2UgSGFja2FnZUxvY2sge1xuICBzY2hlbWFfdmVyc2lvbjogMTtcbiAgaW5kZXhfc3RhdGU6IHN0cmluZztcbiAgcGFja2FnZXM6IEhhY2thZ2VQYWNrYWdlW107XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBwYXJzZUhhY2thZ2VMb2NrKGNvbnRlbnRzOiBzdHJpbmcpOiBIYWNrYWdlTG9jayB7XG4gIGNvbnN0IGxvY2s6IHVua25vd24gPSBKU09OLnBhcnNlKGNvbnRlbnRzKTtcbiAgaWYgKFxuICAgICFvYmplY3QobG9jaykgfHxcbiAgICBsb2NrLnNjaGVtYV92ZXJzaW9uICE9PSAxIHx8XG4gICAgdHlwZW9mIGxvY2suaW5kZXhfc3RhdGUgIT09IFwic3RyaW5nXCIgfHxcbiAgICAhL15cXGR7NH0tXFxkezJ9LVxcZHsyfVRcXGR7Mn06XFxkezJ9OlxcZHsyfVokLy50ZXN0KGxvY2suaW5kZXhfc3RhdGUpIHx8XG4gICAgIUFycmF5LmlzQXJyYXkobG9jay5wYWNrYWdlcylcbiAgKVxuICAgIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgaGFja2FnZS1sb2NrLmpzb25cIik7XG4gIGNvbnN0IG5hbWVzID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGNvbnN0IHBhY2thZ2VzID0gbG9jay5wYWNrYWdlcy5tYXAoKGVudHJ5OiB1bmtub3duKTogSGFja2FnZVBhY2thZ2UgPT4ge1xuICAgIGlmIChcbiAgICAgICFvYmplY3QoZW50cnkpIHx8XG4gICAgICB0eXBlb2YgZW50cnkubmFtZSAhPT0gXCJzdHJpbmdcIiB8fFxuICAgICAgIS9eW2EtekEtWjAtOV0rKD86LVthLXpBLVowLTldKykqJC8udGVzdChlbnRyeS5uYW1lKSB8fFxuICAgICAgdHlwZW9mIGVudHJ5LnZlcnNpb24gIT09IFwic3RyaW5nXCIgfHxcbiAgICAgICEvXlxcZCsoPzpcXC5cXGQrKSokLy50ZXN0KGVudHJ5LnZlcnNpb24pIHx8XG4gICAgICB0eXBlb2YgZW50cnkucmV2aXNpb24gIT09IFwibnVtYmVyXCIgfHxcbiAgICAgICFOdW1iZXIuaXNTYWZlSW50ZWdlcihlbnRyeS5yZXZpc2lvbikgfHxcbiAgICAgIGVudHJ5LnJldmlzaW9uIDwgMCB8fFxuICAgICAgdHlwZW9mIGVudHJ5LmFyY2hpdmVfc2hhMjU2ICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAhZGlnZXN0LnRlc3QoZW50cnkuYXJjaGl2ZV9zaGEyNTYpIHx8XG4gICAgICB0eXBlb2YgZW50cnkuY2FiYWxfc2hhMjU2ICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAhZGlnZXN0LnRlc3QoZW50cnkuY2FiYWxfc2hhMjU2KSB8fFxuICAgICAgKGVudHJ5LmZsYWdzICE9PSB1bmRlZmluZWQgJiYgIWNhYmFsRmxhZ3MoZW50cnkuZmxhZ3MpKSB8fFxuICAgICAgbmFtZXMuaGFzKGVudHJ5Lm5hbWUpXG4gICAgKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBvciBkdXBsaWNhdGUgbG9ja2VkIEhhY2thZ2UgcGFja2FnZVwiKTtcbiAgICBuYW1lcy5hZGQoZW50cnkubmFtZSk7XG4gICAgcmV0dXJuIHtcbiAgICAgIG5hbWU6IGVudHJ5Lm5hbWUsXG4gICAgICB2ZXJzaW9uOiBlbnRyeS52ZXJzaW9uLFxuICAgICAgcmV2aXNpb246IGVudHJ5LnJldmlzaW9uLFxuICAgICAgYXJjaGl2ZV9zaGEyNTY6IGVudHJ5LmFyY2hpdmVfc2hhMjU2LFxuICAgICAgY2FiYWxfc2hhMjU2OiBlbnRyeS5jYWJhbF9zaGEyNTYsXG4gICAgICAuLi4oZW50cnkuZmxhZ3MgPT09IHVuZGVmaW5lZCA/IHt9IDogeyBmbGFnczogZW50cnkuZmxhZ3MgfSksXG4gICAgfTtcbiAgfSk7XG4gIHJldHVybiB7IHNjaGVtYV92ZXJzaW9uOiAxLCBpbmRleF9zdGF0ZTogbG9jay5pbmRleF9zdGF0ZSwgcGFja2FnZXMgfTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHZhbGlkYXRlQ2FiYWxQcm9qZWN0KGZyZWV6ZTogc3RyaW5nLCBwcm9qZWN0OiBzdHJpbmcsIGxvY2s6IEhhY2thZ2VMb2NrKSB7XG4gIGNvbnN0IGNvbW1lbnRzID0gL15bIFxcdF0qLS0uKiQvZ207XG4gIGNvbnN0IGNvbnN0cmFpbnRzID0gZnJlZXplLnJlcGxhY2UoY29tbWVudHMsIFwiXCIpO1xuICBjb25zdCBzb3VyY2UgPSBwcm9qZWN0LnJlcGxhY2UoY29tbWVudHMsIFwiXCIpO1xuICBjb25zdCBzdGF0ZSA9IC9eaW5kZXgtc3RhdGU6XFxzKig/OmhhY2thZ2VcXC5oYXNrZWxsXFwub3JnICspPyhcXFMrKVxccyokL20uZXhlYyhjb25zdHJhaW50cyk/LlsxXTtcbiAgaWYgKHN0YXRlICE9PSBsb2NrLmluZGV4X3N0YXRlKSB0aHJvdyBuZXcgRXJyb3IoXCJDYWJhbCBmcmVlemUgYW5kIEhhY2thZ2UgbG9jayBpbmRleCBzdGF0ZXMgZGlmZmVyXCIpO1xuICBmb3IgKGNvbnN0IGVudHJ5IG9mIGxvY2sucGFja2FnZXMpIHtcbiAgICBjb25zdCB2ZXJzaW9uID0gZW50cnkudmVyc2lvbi5yZXBsYWNlQWxsKFwiLlwiLCBcIlxcXFwuXCIpO1xuICAgIGNvbnN0IHBpbm5lZCA9IG5ldyBSZWdFeHAoU3RyaW5nLnJhd2AoPzpefFtcXHMsXSkoPzphbnlcXC4pPyR7ZW50cnkubmFtZX1cXHMqPT1cXHMqJHt2ZXJzaW9ufSg/PVtcXHMsXXwkKWAsIFwibVwiKTtcbiAgICBpZiAoIXBpbm5lZC50ZXN0KGNvbnN0cmFpbnRzKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgQ2FiYWwgZnJlZXplIGlzIG1pc3NpbmcgdGhlIGV4YWN0ICR7ZW50cnkubmFtZX0tJHtlbnRyeS52ZXJzaW9ufSBjb25zdHJhaW50YCk7XG4gIH1cbiAgaWYgKFxuICAgIFtzb3VyY2UsIGNvbnN0cmFpbnRzXS5zb21lKFxuICAgICAgKHRleHQpID0+XG4gICAgICAgIC9eXFxzKig/OnNvdXJjZS1yZXBvc2l0b3J5LXBhY2thZ2VcXGJ8cmVwb3NpdG9yeVxcYnxpbXBvcnRcXHMqOnxwYWNrYWdlLWRic1xccyo6fHN0b3JlLWRpclxccyo6KS9pbS50ZXN0KHRleHQpIHx8XG4gICAgICAgIC9cXGIoPzpodHRwcz98ZmlsZXxnaXR8c3NoKTpcXC9cXC8vaS50ZXN0KHRleHQpLFxuICAgIClcbiAgKVxuICAgIHRocm93IG5ldyBFcnJvcihcIldvcmtiZW5jaCBDYWJhbCBjaGVja3MgcmVxdWlyZSBjb250YWluZWQgbG9jYWwgcHJvamVjdCBwYWNrYWdlcyBhbmQgbG9ja2VkIEhhY2thZ2UgZGVwZW5kZW5jaWVzXCIpO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gaGFja2FnZUFyY2hpdmVzKGVudHJ5OiBIYWNrYWdlUGFja2FnZSkge1xuICBjb25zdCBpZCA9IGAke2VudHJ5Lm5hbWV9LSR7ZW50cnkudmVyc2lvbn1gO1xuICByZXR1cm4gW1xuICAgIHsgZmlsZTogYCR7aWR9LnRhci5nemAsIHVybDogYCR7aGFja2FnZVJlZ2lzdHJ5fXBhY2thZ2UvJHtpZH0vJHtpZH0udGFyLmd6YCwgc2hhMjU2OiBlbnRyeS5hcmNoaXZlX3NoYTI1NiB9LFxuICAgIHtcbiAgICAgIGZpbGU6IGAke2lkfS5jYWJhbGAsXG4gICAgICB1cmw6IGAke2hhY2thZ2VSZWdpc3RyeX1wYWNrYWdlLyR7aWR9L3JldmlzaW9uLyR7U3RyaW5nKGVudHJ5LnJldmlzaW9uKX0uY2FiYWxgLFxuICAgICAgc2hhMjU2OiBlbnRyeS5jYWJhbF9zaGEyNTYsXG4gICAgfSxcbiAgXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIG9iamVjdCh2YWx1ZTogdW5rbm93bik6IHZhbHVlIGlzIFJlY29yZDxzdHJpbmcsIHVua25vd24+IHtcbiAgcmV0dXJuIHZhbHVlICE9PSBudWxsICYmIHR5cGVvZiB2YWx1ZSA9PT0gXCJvYmplY3RcIiAmJiAhQXJyYXkuaXNBcnJheSh2YWx1ZSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjYWJhbEZsYWdzKHZhbHVlOiB1bmtub3duKTogdmFsdWUgaXMgUmVjb3JkPHN0cmluZywgYm9vbGVhbj4ge1xuICByZXR1cm4gb2JqZWN0KHZhbHVlKSAmJiBPYmplY3QudmFsdWVzKHZhbHVlKS5ldmVyeSgoZmxhZykgPT4gdHlwZW9mIGZsYWcgPT09IFwiYm9vbGVhblwiKTtcbn1cbiJdLCJtYXBwaW5ncyI6Ijs7Ozs7O0FBQUEsU0FBUyxrQkFBa0I7QUFDM0IsU0FBUyxjQUFjLHFCQUFxQjtBQUM1QyxTQUFTLE1BQU0sZUFBZTs7O0FDRnZCLElBQU0sa0JBQWtCO0FBQ3hCLElBQU0scUJBQXFCLEtBQUssUUFBUTtBQUN4QyxJQUFNLHNCQUFzQixNQUFNLFFBQVE7QUFDakQsSUFBTSxTQUFTO0FBaUJSLFNBQVMsaUJBQWlCQSxXQUErQjtBQUM5RCxRQUFNQyxRQUFnQixLQUFLLE1BQU1ELFNBQVE7QUFDekMsTUFDRSxDQUFDLE9BQU9DLEtBQUksS0FDWkEsTUFBSyxtQkFBbUIsS0FDeEIsT0FBT0EsTUFBSyxnQkFBZ0IsWUFDNUIsQ0FBQyx5Q0FBeUMsS0FBS0EsTUFBSyxXQUFXLEtBQy9ELENBQUMsTUFBTSxRQUFRQSxNQUFLLFFBQVE7QUFFNUIsVUFBTSxJQUFJLE1BQU0sMkJBQTJCO0FBQzdDLFFBQU0sUUFBUSxvQkFBSSxJQUFZO0FBQzlCLFFBQU0sV0FBV0EsTUFBSyxTQUFTLElBQUksQ0FBQyxVQUFtQztBQUNyRSxRQUNFLENBQUMsT0FBTyxLQUFLLEtBQ2IsT0FBTyxNQUFNLFNBQVMsWUFDdEIsQ0FBQyxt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
