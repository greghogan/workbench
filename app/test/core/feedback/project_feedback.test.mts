import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  addFeedback,
  exportFeedback,
  importFeedback,
  queryFeedback,
  readFeedback,
  resolveFeedback,
} from "../../../src/core/feedback/feedback.ts";

test("project feedback keeps its routing and ID through transfer and resolution", () => {
  const scratch = mkdtempSync(join(tmpdir(), "workbench-project-feedback-"));
  try {
    vi.stubEnv("WORKBENCH_DATA_HOME", join(scratch, "sender"));
    const evidence = "A failed check reported a command name without its project scope.";
    const id = basename(
      addFeedback("Identify the failing scope", {
        source: "tokamak",
        target: "workbench",
        revision: "f".repeat(40),
        body: evidence + "\n## Resolution\nQuoted output.",
      }),
      ".md",
    );
    addFeedback("Verify the sampling interval", { source: "tokamak", target: "benchd" });
    expect(queryFeedback({ target: "workbench", source: "tokamak" }, "scope")).toMatchObject([
      { id, source: "tokamak", target: "workbench", disposition: "New" },
    ]);
    expect(queryFeedback({ target: "workbench", source: "benchd" })).toEqual([]);
    const exported = exportFeedback(id);
    expect(exported.contents).toContain(evidence);
    expect(exported.contents).toContain("Workbench: " + "f".repeat(40));
    for (const contents of [
      exported.contents + "unexpected",
      exported.contents.replace("Target:", "Source: other\nTarget:"),
      exported.contents.replace("New", "Accepted"),
    ])
      expect(() => importFeedback({ ...exported, contents })).toThrow(/resolution|duplicate|explanation/);
    writeFileSync(join(scratch, "sender/feedback/100.md"), "corrupted");
    expect(queryFeedback({})).toHaveLength(2);

    expect(exported).not.toHaveProperty("path");

    vi.stubEnv("WORKBENCH_DATA_HOME", join(scratch, "recipient"));
    expect(queryFeedback({ target: "workbench" })).toEqual([]);
    const received = importFeedback(exported);
    expect(importFeedback(exported)).toEqual(received);
    expect(received.id).toBe(id);
    expect(() => importFeedback({ ...exported, id: "../outside" })).toThrow(/Invalid feedback export/);
    expect(() =>
      importFeedback({ ...exported, contents: exported.contents.replace(evidence, "Different details.") }),
    ).toThrow(/Different feedback/);
    expect(() => resolveFeedback(scratch, id, "accepted", "## Resolution", [])).toThrow(/explanation/);
    expect(exportFeedback(id)).toEqual(exported);
    resolveFeedback(scratch, id, "accepted", "Include the scope with the command.", []);
    expect(queryFeedback({ target: "workbench" })).toEqual([]);
    expect(queryFeedback({ target: "workbench", all: true })).toMatchObject([{ id, disposition: "Accepted" }]);
    expect(readFeedback(id).contents).toContain("Include the scope with the command.");
  } finally {
    vi.unstubAllEnvs();
    rmSync(scratch, { force: true, recursive: true });
  }
});
