import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stringify } from "smol-toml";
import { expect, test, vi } from "vitest";
import { git } from "../../fixtures/adoption.mjs";
import { approveReview } from "../../../src/core/review/review-approval.js";
import { checkReview } from "../../../src/core/review/review-check.js";
import { reviewStatus, ReviewSource } from "../../../src/core/review/review-service.ts";

test("records and supporting files in every adopted scope require exact staged approval", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-record-review-"));
  const locations = [
    ["workbench/collections/company/decisions", "ADR-00", "ADR-01"],
    ["workbench/experiments", "EXP-00", "EXP-01"],
    ["app/workbench/experiments", "EXP-00", "EXP-01"],
    ["workbench/environments", "ENV-00", "ENV-01"],
    ["app/workbench/environments", "ENV-00", "ENV-01"],
    ["workbench/environments/01", "ENV-0100", "ENV-0101"],
  ] as const;
  const entries = locations.map(([directory, id, addedId]) => ({
    record: `${directory}/${id}.md`,
    added: `${directory}/${addedId}.md`,
    attachment: `${directory}/${id}/capture-01/inventory.json`,
    binary: `${directory}/${id}/capture-01/profile.bin`,
  }));
  const output = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const put = (path: string, contents: string | Buffer) => {
    writeFileSync(join(root, path), contents);
  };
  const pending = (paths: string[]) => {
    expect(() => {
      checkReview(root);
    }).toThrow(/human review/);
    const review = reviewStatus(root, ReviewSource.Staged);
    expect(
      review.changes
        .filter((change) => !change.approved)
        .map(({ path }) => path)
        .sort(),
    ).toEqual(paths.toSorted());
    return review.digest;
  };
  const approve = (paths: string[]) => {
    approveReview(root, pending(paths), false);
    checkReview(root);
  };
  try {
    git(root, "init", "-q");
    mkdirSync(join(root, "workbench"), { recursive: true });
    put(
      "workbench/projects.toml",
      stringify({
        project: [
          { id: "root", path: "." },
          { id: "app", path: "app" },
        ],
      }),
    );
    put(
      "workbench/config.toml",
      stringify({
        collections: {
          sources: [
            {
              id: "company",
              revision: "1",
              sha256: "1".repeat(64),
              visibility: "public",
              scopes: ["."],
              source: root,
              commit: "1".repeat(40),
              collection: ".",
            },
          ],
        },
      }),
    );
    for (const { record, attachment } of entries) {
      mkdirSync(dirname(join(root, attachment)), { recursive: true });
      put(record, "original record\n");
      put(attachment, '{"cores": 8}\n');
    }
    git(root, "add", ".");
    git(root, "commit", "-qm", "Fixture");

    const records = entries.map(({ record }) => record);
    for (const record of records) put(record, "reviewed record\n");
    git(root, "add", "--", ...records);
    approve(records);

    put("implementation.txt", "unrelated\n");
    git(root, "add", "implementation.txt");
    checkReview(root);

    const attachments = entries.map(({ attachment }) => attachment);
    for (const attachment of attachments) put(attachment, '{"cores": 16}\n');
    git(root, "add", "--", ...attachments);
    approve(attachments);

    const binaries = entries.map(({ binary }) => binary);
    for (const binary of binaries) put(binary, Buffer.from([0, 1, 2, 255]));
    git(root, "add", "--", ...binaries);
    approve(binaries);
    for (const binary of binaries) put(binary, Buffer.from([0, 1, 3, 255]));
    checkReview(root);
    git(root, "add", "--", ...binaries);
    pending(binaries);
    git(root, "rm", "-f", "--", ...binaries);
    // Discarding an uncommitted addition leaves a subset of the approved changes.
    checkReview(root);

    const added = entries.map((entry) => entry.added);
    for (const record of added) put(record, "new record\n");
    git(root, "add", "--", ...added);
    approve(added);
    git(root, "rm", "-f", "--", ...records);
    approve(records);
  } finally {
    output.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
});
