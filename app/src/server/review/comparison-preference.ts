import { comparisonPreferenceForRequest } from "../routes/project-paths.js";
import { compareFileLines } from "./file-comparison.js";

export interface ComparisonPreference {
  mode: "auto" | "unified" | "split";
  threshold: number;
  controls?: { csrf: string; path: string };
}

export function comparisonPreference(
  cookie: string | undefined,
  threshold: number,
  controls?: ComparisonPreference["controls"],
): ComparisonPreference {
  const value = /(?:^|;\s*)workbench-layout=([^;]*)/.exec(cookie ?? "")?.[1];
  return {
    mode: value === "split" || value === "unified" ? value : "auto",
    threshold,
    ...(controls ? { controls } : {}),
  };
}

/** One substantial replacement benefits from parallel reading. Disjoint edits and one-sided changes do not. */
export function splitComparison(compare: () => ReturnType<typeof compareFileLines>): boolean {
  const { mode, threshold } = comparisonPreferenceForRequest() ?? { mode: "auto", threshold: 6 };
  if (mode !== "auto") return mode === "split";
  const comparison = compare();
  return (
    comparison.detailed &&
    comparison.sections.some((part) => !part.same && part.before.length >= threshold && part.after.length >= threshold)
  );
}
