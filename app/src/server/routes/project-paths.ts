import type { ComparisonPreference } from "../review/comparison-preference.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { routeScope } from "./routes.js";
const scope = new AsyncLocalStorage<{ base: string; comparison?: ComparisonPreference | undefined }>();
/** A request owns its URL scope; shared assets and the project index remain global. */
export function withProjectPaths<T>(base: string, render: () => T, comparison?: ComparisonPreference): T {
  return scope.run({ base, comparison }, render);
}
export function projectPath(path: string, base = scope.getStore()?.base ?? ""): string {
  if (
    !base ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    routeScope(path) === "global" ||
    path.startsWith(base + "/")
  )
    return path;
  return base + path;
}

export function projectAssetPath(path: string): string {
  const base = scope.getStore()?.base;
  return base?.includes("/_release/") ? base + path : path;
}

export function comparisonPreferenceForRequest() {
  return scope.getStore()?.comparison;
}
