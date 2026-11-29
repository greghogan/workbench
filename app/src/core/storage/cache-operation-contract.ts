import type { CacheSize } from "./cache-size.js";

export const cacheOperationActions = ["install", "delete", "replace"] as const;
export type CacheOperationAction = (typeof cacheOperationActions)[number];

export interface CacheOperation {
  directory: string;
  location: "operation" | "unowned";
  target?: string;
  action: CacheOperationAction | "unknown";
  state: "pending" | "active" | "uncertain";
  digest: string;
  problem?: string;
  bytes?: number | undefined;
  measurement?: CacheSize;
}
export function cacheOperations(report: {
  operations?: CacheOperation[];
  tools?: { operations?: CacheOperation[] };
}): CacheOperation[] {
  return [...(report.operations ?? []), ...(report.tools?.operations ?? [])];
}
