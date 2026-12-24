// Generated from hackage-lock.mts; edit the TypeScript source.
const hackageRegistry = "https://hackage-content.haskell.org/";
const cabalMetadataLimit = 16 * 1024 ** 2;
const hackageArchiveLimit = 512 * 1024 ** 2;
const digest = /^[a-f0-9]{64}$/;
function parseHackageLock(contents) {
  const lock = JSON.parse(contents);
  if (
    !object(lock) ||
    lock.schema_version !== 1 ||
    typeof lock.index_state !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(lock.index_state) ||
    !Array.isArray(lock.packages)
  )
    throw new Error("Invalid hackage-lock.json");
  const names = /* @__PURE__ */ new Set();
  const packages = lock.packages.map((entry) => {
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
  return { schema_version: 1, index_state: lock.index_state, packages };
}
function validateCabalProject(freeze, project, lock) {
  const comments = /^[ \t]*--.*$/gm;
  const constraints = freeze.replace(comments, "");
  const source = project.replace(comments, "");
  const state = /^index-state:\s*(?:hackage\.haskell\.org +)?(\S+)\s*$/m.exec(constraints)?.[1];
  if (state !== lock.index_state) throw new Error("Cabal freeze and Hackage lock index states differ");
  for (const entry of lock.packages) {
    const version = entry.version.replaceAll(".", "\\.");
    const pinned = new RegExp(String.raw`(?:^|[\s,])(?:any\.)?${entry.name}\s*==\s*${version}(?=[\s,]|$)`, "m");
    if (!pinned.test(constraints))
      throw new Error(`Cabal freeze is missing the exact ${entry.name}-${entry.version} constraint`);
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
  const id = `${entry.name}-${entry.version}`;
  return [
    { file: `${id}.tar.gz`, url: `${hackageRegistry}package/${id}/${id}.tar.gz`, sha256: entry.archive_sha256 },
    {
      file: `${id}.cabal`,
      url: `${hackageRegistry}package/${id}/revision/${String(entry.revision)}.cabal`,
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
export {
  cabalFlags,
  cabalMetadataLimit,
  hackageArchiveLimit,
  hackageArchives,
  hackageRegistry,
  object,
  parseHackageLock,
  validateCabalProject,
};
