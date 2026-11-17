import { expect, test } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { webServers, readWebPage, postWebForm } from "../../fixtures/web.mjs";
import { parseDOM } from "../../fixtures/dom.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { ReviewInventory } from "../../../src/server/projects/review-inventory.ts";
import { changeTaskQueue } from "../../../src/core/tasks/task-queue.ts";

const fixtures = webServers();

test("uncommitted records remain independently reviewable while a task awaits acceptance", async () => {
  const root = fixtures.project();
  const task = "api:TSK-0";
  const path = "workbench/decisions/ADR-00.md";
  const experiment = "app/workbench/experiments/EXP-00.md";
  mkdirSync(join(root, "app/workbench/tasks"), { recursive: true });
  mkdirSync(join(root, "app/workbench/experiments"), { recursive: true });
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n[[project]]\nid="api"\npath="app"\n',
  );
  writeFileSync(join(root, "app/workbench/CHARTER.md"), "# Charter\n\nApplication intent.\n");
  writeFileSync(
    join(root, "app/workbench/tasks/TSK-00.md"),
    "---\nstatus: Approved\n---\n\n# TSK-0: Measure application\n\nMeasure the application.\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Record the approved plan");
  changeTaskQueue(root, { action: "add", references: [task] });
  changeTaskQueue(root, { action: "start", reference: task });
  writeFileSync(join(root, path), "---\nsummary: Adopt measured behavior.\n---\n\n# ADR-0: Adopt measured behavior\n");
  writeFileSync(
    join(root, experiment),
    "---\nenvironment: null\nstatus: Accepted\n---\n\n# EXP-0: Application measurements\n\nComparison evidence.\n",
  );
  changeTaskQueue(root, { action: "implemented", reference: task, detail: "Measured and verified." });
  const web = await fixtures.start(root);
  const listing = parseDOM((await readWebPage(web, "/reviews?scope=api")).html).window.document;
  const panel = listing.querySelector(`[data-task-group="task:${task}"]`);
  expect(
    [...(panel?.querySelectorAll("[data-record-id]") ?? [])].map((row) => row.getAttribute("data-record-id")),
  ).toEqual([task]);
  expect(listing.querySelector('[data-record-id="demo:ADR-0"]')).toBeNull();
  expect(listing.querySelectorAll('[data-record-id="api:EXP-0"]')).toHaveLength(1);
  expect((await new ReviewInventory(root).collect()).count).toBe(3);

  const confirm = async (url: string) => {
    const page = await readWebPage(web, url);
    expect(page.response.status).toBe(200);
    const form = parseDOM(page.html).window.document.querySelector("form[data-review]");
    if (!form) throw new Error("Missing document acknowledgment");
    const fields = Object.fromEntries([...form.querySelectorAll("input")].map((input) => [input.name, input.value]));
    const response = await postWebForm(web, form.getAttribute("action") ?? "", fields);
    expect(response.status).toBe(200);
    return ((await response.json()) as { redirect: string }).redirect;
  };
  const link = listing.querySelector('[data-record-id="api:EXP-0"] a')?.getAttribute("href");
  if (!link) throw new Error("Missing experiment review");
  await confirm(link);
  expect((await new ReviewInventory(root).collect()).count).toBe(2);
});
