import { type Validator, array, mapping, fail } from "../configuration/validation.js";
export const validateTemporaryBranchPrefixes: Validator = (value, location) => {
  mapping(value, location);
  for (const [remote, prefixes] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) fail(location, "a table keyed by remote names");
    array((prefix, field) => {
      if (
        typeof prefix !== "string" ||
        !/^(?:[A-Za-z0-9][A-Za-z0-9._-]*\/)+$/.test(prefix) ||
        prefix.includes("..") ||
        prefix.split("/").some((part) => part.endsWith(".lock"))
      )
        fail(field, "a branch prefix ending in '/'");
    })(prefixes, `${location}.${remote}`);
    if (new Set(prefixes as string[]).size !== (prefixes as string[]).length)
      fail(`${location}.${remote}`, "a list of distinct branch prefixes");
  }
};
