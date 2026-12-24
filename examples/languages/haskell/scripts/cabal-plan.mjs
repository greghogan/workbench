// Generated from cabal-plan.mts; edit the TypeScript source.
import { realpathSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { cabalFlags, hackageRegistry, object } from "./hackage-lock.mts";
function lockedFlags(value = {}) {
  return JSON.stringify(Object.entries(value).sort());
}
function validateCabalPlan(contents, directory, lock, localRepository, lockedExecutable) {
  const plan = JSON.parse(contents);
  if (!object(plan) || !Array.isArray(plan["install-plan"])) throw new Error("Invalid Cabal install plan");
  const allowed = new Map(lock.packages.map((entry) => [entry.name, entry]));
  const pending = new Set(allowed.keys());
  const root = realpathSync(directory);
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
      if (allowed.has(name)) throw new Error(`Cabal replaced locked package ${name}`);
      continue;
    }
    const source = object(entry["pkg-src"]) ? entry["pkg-src"] : void 0;
    if (source?.type === "local" && typeof source.path === "string") {
      const local = relative(root, realpathSync(source.path));
      if (isAbsolute(local) || /^\.\.(?:[/\\]|$)/.test(local))
        throw new Error(`Cabal plan contains a package outside the selected root: ${name}`);
      localPackage = true;
      const component = entry["component-name"];
      const file = entry["bin-file"];
      if (typeof component === "string" && component.startsWith("exe:")) {
        if (typeof file !== "string") throw new Error(`Cabal executable output is missing for ${component}`);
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
      throw new Error(`Cabal plan departs from the Hackage lock at ${name}-${entry["pkg-version"]}`);
    if (name === lockedExecutable && entry["component-name"] === `exe:${name}`) {
      const file = entry["bin-file"];
      if (typeof file !== "string") throw new Error(`Cabal executable output is missing for ${name}`);
      executables.push({ name, file });
    }
    pending.delete(name);
  }
  if (!localPackage) throw new Error("Cabal plan contains no local project packages");
  if (pending.size) throw new Error(`Cabal plan did not use locked packages: ${[...pending].join(", ")}`);
  return executables;
}
export { validateCabalPlan };
