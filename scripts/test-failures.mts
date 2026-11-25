import { relative } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { isRecord } from "../app/src/core/runtime/values.mjs";
import { boundedText, redact } from "../app/src/core/diagnostics/diagnostic-text.mjs";

/** Keep the useful failed assertions inside the gate's bounded failure excerpt. */
export function testFailureSummary(value: unknown): string {
  if (!isRecord(value) || !Array.isArray(value.testResults)) return "";
  const failures: string[] = [];
  let omitted = 0;
  for (const suite of value.testResults) {
    if (!isRecord(suite) || !Array.isArray(suite.assertionResults)) continue;
    for (const result of suite.assertionResults) {
      if (!isRecord(result) || result.status !== "failed") continue;
      if (failures.length >= 6) {
        omitted++;
        continue;
      }
      const name =
        typeof result.fullName === "string"
          ? result.fullName
          : typeof result.title === "string"
            ? result.title
            : "Unnamed test";
      const messages = Array.isArray(result.failureMessages)
        ? result.failureMessages.filter((entry): entry is string => typeof entry === "string")
        : [];
      const message = stripVTControlCharacters(messages.join(" "))
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .slice(0, 2)
        .join(" ");
      failures.push(boundedText(redact(`${name}: ${message}`).replace(/\s+/g, " "), 500).text);
    }
  }
  return failures.length
    ? `Failed tests:\n${failures.map((line) => `- ${line}`).join("\n")}${omitted ? `\n${String(omitted)} additional failed tests; see the retained test report and full log.` : ""}`
    : "";
}

/** Suite spans include setup. Count concurrent files using interval boundaries, never summed wall time. */
export function suiteProfile(results: Record<string, unknown>, workspace: string) {
  if (!Array.isArray(results.testResults)) return undefined;
  const files = results.testResults.flatMap((suite) => {
    if (
      !isRecord(suite) ||
      typeof suite.name !== "string" ||
      typeof suite.startTime !== "number" ||
      typeof suite.endTime !== "number" ||
      !Number.isFinite(suite.startTime) ||
      !Number.isFinite(suite.endTime) ||
      suite.endTime <= suite.startTime
    )
      return [];
    return [
      { path: relative(workspace, suite.name).replaceAll("\\", "/"), start: suite.startTime, finish: suite.endTime },
    ];
  });
  if (!files.length) return undefined;
  const boundaries = files
    .flatMap(({ start, finish }) => [
      { time: start, delta: 1 },
      { time: finish, delta: -1 },
    ])
    .sort((a, b) => a.time - b.time || a.delta - b.delta);
  let last = boundaries[0]?.time ?? 0,
    active = 0;
  const occupancy: number[] = [0];

  for (const { time, delta } of boundaries) {
    occupancy[active] = (occupancy[active] ?? 0) + time - last;
    active += delta;
    if (active === occupancy.length) occupancy.push(0);
    last = time;
  }
  const longest = files
    .map(({ path, start, finish }) => ({ path, durationMs: finish - start }))
    .sort((a, b) => b.durationMs - a.durationMs || a.path.localeCompare(b.path))
    .slice(0, 20);
  return { files: files.length, millisecondsByActiveSuites: occupancy, longest };
}
