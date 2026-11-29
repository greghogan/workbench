import { existsSync, readFileSync } from "node:fs";
import type { CoverageSourceMap } from "./node-coverage-reports.mjs";

const inlineSourceMap = /^\/\/# sourceMappingURL=data:application\/json(?:;charset=utf-8)?;base64,([\w+/=]+)$/m;

export function readInlineSourceMap(code: string): CoverageSourceMap | undefined {
  const encoded = inlineSourceMap.exec(code)?.[1];
  return encoded ? (JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as CoverageSourceMap) : undefined;
}

export function sourceMatchesMap(
  path: string,
  embedded: string | null | undefined,
  observed: Map<string, string | undefined>,
): boolean {
  if (typeof embedded !== "string") return false;
  if (!observed.has(path)) observed.set(path, existsSync(path) ? readFileSync(path, "utf8") : undefined);
  return observed.get(path) === embedded;
}
