import { terminalTable } from "../core/diagnostics/terminal-table.js";
import type { ProjectStatus } from "../core/projects/project-status.js";

export function showProjectStatus(status: ProjectStatus, extra: string[] = []) {
  console.log(
    terminalTable(
      ["Setting", "Value"],
      [["Directory", status.path], ...status.findings.map((item) => [item.area, item.detail])],
    ),
  );
  const steps = [
    ...new Set([
      ...status.findings.flatMap((item) =>
        item.next ? [(item.actor === "developer" ? "Developer — " : "Agent — ") + item.next] : [],
      ),
      ...extra,
    ]),
  ];
  if (steps.length)
    console.log("\nNext steps\n" + steps.map((step, i) => "  " + String(i + 1) + ". " + step).join("\n"));
}
