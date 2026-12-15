import { kinds } from "./record-identity.js";

const externalURL = String.raw`(?:[a-z][a-z\d+.-]*://|mailto:)[^\s<>()\[\]"'\x60]+`;
const record = String.raw`(?:${kinds.join("|")})-[0-9a-z_]+`;
const plan = String.raw`plan/[a-z0-9][a-z0-9_-]*`;
const reference = String.raw`(?<![\p{L}\p{N}_:/-])([a-z][a-z0-9_-]*):((?:${record}|${plan}))(?![\p{L}\p{N}_-])`;
const scopedReference = new RegExp(`${externalURL}|${reference}`, "giu");

export const scopeTextExtensions = new Set([".md", ".toml", ".yaml", ".yml", ".json"]);
export const scopeTextLimit = 2 * 1024 * 1024;

export function rewriteScopedReferences(
  contents: string,
  replace: (reference: string, scope: string, suffix: string, following: string | undefined) => string,
): string {
  return contents.replace(
    scopedReference,
    (match: string, scope: string | undefined, suffix: string | undefined, offset: number) =>
      scope && suffix ? replace(match, scope, suffix, contents[offset + match.length]) : match,
  );
}

/** Replace complete scope prefixes while leaving ordinary project names and paths alone. */
export function renameScopeReferences(contents: string, scopes: ReadonlyMap<string, string>): string {
  return rewriteScopedReferences(contents, (reference, scope, suffix) => {
    const renamed = scopes.get(scope.toLowerCase());
    return renamed === undefined ? reference : `${renamed}:${suffix}`;
  });
}
