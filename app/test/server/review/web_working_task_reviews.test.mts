import { expect, test } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { webServers, readWebPage, postWebForm } from "../../fixtures/web.mjs";
import { parseDOM } from "../../fixtures/dom.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { ReviewInventory } from "../../../src/server/projects/review-inventory.ts";
import { changeTaskQueue } from "../../../src/core/tasks/task-queue.ts";

const fixtures = webServers();

test("explicit working reviews follow their task across scopes and continue to acceptance", async () => {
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
  writeFileSync(
    join(root, "app/workbench/tasks/TSK-00.md"),
    "---\nstatus: Approved\nreview_records:\n  - demo:ADR-0\n  - api:EXP-0\n---\n\n# TSK-0: Measure application\n\nMeasure the application.\n",
  );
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
  ).toEqual(["demo:ADR-0", "api:EXP-0", task]);
  expect(listing.querySelectorAll('[data-record-id="api:EXP-0"]')).toHaveLength(1);
  expect((await new ReviewInventory(root).collect()).count).toBe(1);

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
  const adr = panel?.querySelector('[data-record-id="demo:ADR-0"] a')?.getAttribute("href");
  if (!adr) throw new Error("Missing task ADR review");
  const next = await confirm(adr);
  expect(new URL(next, web.url).pathname).toBe("/records/api:EXP-0/review");
  expect(new URL(next, web.url).searchParams.get("scope")).toBe("api");
  const outcome = await confirm(next);
  expect(new URL(outcome, web.url).pathname).toBe("/records/api:TSK-0");
  expect(new URL(outcome, web.url).searchParams.get("workflow")).toBe("1");
});
