import { rewriteScopedReferences } from "../../records/scope-references.js";

/** Rewrite complete scoped identities, preserving similarly named plans and external URLs. */
export function rewritePlanReferences(contents: string, mapping: ReadonlyMap<string, string>): string {
  if (!mapping.size) return contents;
  return rewriteScopedReferences(contents, (reference, _scope, _suffix, following) =>
    following === "/" ? reference : (mapping.get(reference) ?? reference),
  );
}
