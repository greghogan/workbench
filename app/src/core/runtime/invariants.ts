export { required } from "./values.mjs";

/** Human-facing widths count grapheme clusters, including composed characters and emoji. */
export function textLength(value: string): number {
  return Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(value)).length;
}

/** Persisted identities must not depend on a runner's collation settings. */
export function compareOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
