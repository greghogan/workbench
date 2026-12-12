import type { SetupFinding } from "../../core/projects/project-status.js";

export function setupFindings(input: unknown): input is SetupFinding[] {
  const text = (value: unknown) => typeof value === "string" && value.length > 0;
  return (
    Array.isArray(input) &&
    input.every((row: unknown) => {
      if (!row || typeof row !== "object") return false;
      const { area, detail, state, next, actor } = row as Record<string, unknown>;
      return (
        text(area) &&
        text(detail) &&
        typeof state === "string" &&
        ["current", "optional", "unknown", "action"].includes(state) &&
        (next === undefined ? actor === undefined : text(next) && (actor === "developer" || actor === "agent"))
      );
    })
  );
}
