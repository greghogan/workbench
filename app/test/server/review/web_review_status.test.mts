import { expect, test } from "vitest";
import { mkdirSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { requiredExperimentProtocol } from "../../../src/core/records/record-content.ts";
import { parseDOM } from "../../fixtures/dom.mjs";
import { webServers, readWebPage, postWebForm, hiddenValue } from "../../fixtures/web.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { approveReviewFiles, ReviewSource, reviewStatus } from "../../../src/core/review/review-service.ts";
import { checkReview } from "../../../src/core/review/review-check.js";

const fixture = webServers();
const adr = "workbench/decisions/ADR-00.md";
const experiment = "workbench/experiments/EXP-00.md";
const note = "workbench/experiments/EXP-00/notes.txt";
const text = (body: string) => `---\nsummary: File review.\n---\n\n# ADR-0: Files\n\n${body}\n`;
test("a new record opens as a complete file and gains a comparison only after its first review", async () => {
  const root = fixture.project(),
    path = "workbench/decisions/ADR-01.md";
  writeFileSync(join(root, path), "# ADR-1: New decision\n\nInitial complete text.\n");
  const web = await fixture.start(root);
  const initial = parseDOM((await readWebPage(web, `/review?path=${path}`)).html).window.document;
  expect(initial.querySelector('nav[aria-label="Reviewed file views"]')).toBeNull();
  expect(initial.querySelector(".document")?.textContent).toContain("Initial complete text.");
  expect(initial.querySelector(".document-diff")).toBeNull();
  const header = initial.querySelector(`[data-review-file="${path}"] > .file-path`);
  expect(header?.textContent).toContain(path);
  expect(header?.querySelector(".badge")?.textContent).toBe("New file");
  expect(initial.querySelector("[data-file-mode]")).toBeNull();
  expect(initial.querySelector("form[data-review]")).not.toBeNull();
  expect(initial.querySelector("[data-approve]")?.textContent).toBe("Confirm new file");
  const read = parseDOM((await readWebPage(web, "/records/demo:ADR-1")).html).window.document;
  expect([...read.querySelectorAll('nav[aria-label="Record views"] a')].map((link) => link.textContent)).not.toContain(
    "Changes",
  );
  approve(root, path);
  writeFileSync(join(root, path), "# ADR-1: New decision\n\nRevised complete text.\n");
  await web.monitor.reconcile(true);
  const revised = parseDOM((await readWebPage(web, `/review?path=${path}`)).html).window.document;
  expect(revised.querySelector('nav[aria-label="Reviewed file views"]')).toBeNull();
  expect(revised.querySelector(".document-diff del")?.textContent).toContain("Initial");
  expect(revised.querySelector("[data-approve]")?.textContent).toBe("Confirm changes");
  expect(revised.querySelector(`[data-review-file="${path}"] > .file-path`)?.textContent).not.toContain("New file");
  const previous = parseDOM((await readWebPage(web, "/records/demo:ADR-1/review", "split")).html).window.document;
  expect(previous.querySelector('[data-diff-side="before"] .document')?.textContent).toContain(
    "Initial complete text.",
  );
  expect(previous.querySelector('[data-diff-side="after"] .document')?.textContent).toContain("Revised complete text.");
  expect(previous.querySelector("form[data-review]")).not.toBeNull();
});
function approve(root: string, path: string, source = ReviewSource.Working) {
  const change = reviewStatus(root, source).changes.find((change) => change.path === path);
  if (!change) throw new Error("Missing review fixture");
  approveReviewFiles(root, [change], false, source);
}

test("record listing review links include supporting changes and disappear only after their exact review", async () => {
  const root = fixture.project();
  mkdirSync(join(root, "workbench/experiments/EXP-00"), { recursive: true });
  mkdirSync(join(root, "workbench/tasks"));
  writeFileSync(join(root, experiment), "# EXP-0: Protocol\n\nInspect the supporting notes.\n");
  writeFileSync(join(root, note), "Original notes.\n");
  writeFileSync(join(root, "workbench/tasks/TSK-00.md"), "---\nstatus: Planned\n---\n\n# TSK-0: Work\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Evidence baseline");
  writeFileSync(join(root, note), "Revised notes.\n");
  writeFileSync(join(root, adr), text("Revised decision."));
  const web = await fixture.start(root);
  const listing = async () => parseDOM((await readWebPage(web, "/records")).html).window.document;
  const reviewLink = (document: Document, id: string) =>
    document.querySelector<HTMLAnchorElement>(`[data-record-id="demo:${id}"] a.badge.pending`);
  let document = await listing();
  expect(reviewLink(document, "ADR-0")?.textContent).toBe("Needs review");
  const link = reviewLink(document, "EXP-0");
  expect(link?.textContent).toBe("Needs review");
  expect(reviewLink(document, "TSK-0")).toBeNull();
  expect(reviewLink(document, "CHARTER")).toBeNull();
  const review = parseDOM((await readWebPage(web, link?.getAttribute("href") ?? "")).html).window.document;
  expect(review.querySelector("form[data-review]")).toBeNull();
  const noteLink = review.querySelector('[aria-label="Supporting file reviews"] a')?.getAttribute("href") ?? "";
  const evidence = parseDOM((await readWebPage(web, noteLink)).html).window.document;
  expect(evidence.querySelector('input[name="path"]')?.getAttribute("value")).toBe(note);
  const status = await fetch(new URL(review.body.dataset.reviewStatusUrl ?? "", web.url));
  const refresh = new URL(review.body.dataset.readingNavigationUrl ?? "", web.url);
  refresh.searchParams.set("documents", "[]");
  const selection = new URL(review.body.dataset.reviewStatusUrl ?? "", web.url);
  for (const [key, value] of selection.searchParams) refresh.searchParams.set(key, value);
  const combined = await fetch(refresh);
  expect(combined.status).toBe(200);
  const snapshot = (await combined.json()) as { navigation: string; revision: string };
  expect(snapshot).toMatchObject({ ...((await status.clone().json()) as object), documents: [] });
  expect(snapshot.navigation).toEqual(expect.any(String));
  expect(snapshot.revision).toEqual(expect.any(String));
  expect(await status.json()).toMatchObject({ versions: [{ path: note }] });
  expect([...review.querySelectorAll("[data-review-file] .badge")].map((node) => node.textContent)).not.toContain(
    "Needs review",
  );
  approve(root, note);
  await web.monitor.reconcile(true);
  const acknowledged = parseDOM((await readWebPage(web, `/records/demo:EXP-0/review`)).html).window.document;
  expect(acknowledged.querySelectorAll("[data-review-file]")).toHaveLength(0);
  expect(acknowledged.querySelectorAll('a[data-card-link][href*="EXP-0"]')).toHaveLength(0);
  document = await listing();
  expect(reviewLink(document, "EXP-0")).toBeNull();
  expect(reviewLink(document, "ADR-0")).not.toBeNull();
  approve(root, adr);
  git(root, "add", ".");
  checkReview(root);
});

test("staged-only changes are absent from the UI and cannot bypass commit review", async () => {
  const root = fixture.project(),
    original = readFileSync(join(root, adr), "utf8");
  writeFileSync(join(root, adr), text("Staged-only proposal."));
  git(root, "add", adr);
  const candidate = reviewStatus(root, ReviewSource.Staged).changes[0];
  if (!candidate) throw new Error("Missing staged fixture");
  writeFileSync(join(root, adr), original);
  const web = await fixture.start(root);
  const queue = await readWebPage(web, "/reviews");
  expect(parseDOM(queue.html).window.document.querySelector("[data-review-source]")).toBeNull();
  expect((await readWebPage(web, `/review?path=${adr}`)).response.status).toBe(404);
  const legacy = await readWebPage(web, `/review?path=${adr}&review_source=staged`);
  expect(legacy.response.redirected).toBe(true);
  expect(legacy.response.status).toBe(404);
  const listing = await readWebPage(web, "/records?type=ADR");
  const document = parseDOM(listing.html).window.document;
  expect(document.querySelector("a.badge.pending")).toBeNull();
  const response = await postWebForm(web, "/actions/approve", {
    csrf: hiddenValue(listing.html, "csrf"),
    path: adr,
    digest: candidate.digest,
    review_source: "staged",
    reviewed: "yes",
  });
  expect(response.status).toBe(409);
  expect(await response.text()).toContain("no longer retained");
  expect(reviewStatus(root, ReviewSource.Staged).changes[0]?.approved).toBe(false);
  expect(() => {
    checkReview(root);
  }).toThrow(/human review/);
  approveReviewFiles(root, [candidate], false);
  checkReview(root);
});

test("the default ADR comparison uses the last review since HEAD and never the staged intermediate contents", async () => {
  const root = fixture.project();
  writeFileSync(join(root, adr), text("Intermediate staged sentence."));
  git(root, "add", adr);
  writeFileSync(join(root, adr), text("Reviewed current sentence."));
  const web = await fixture.start(root);
  const sides = (html: string) => {
    const document = parseDOM(html).window.document;
    const prose = document.querySelector(".document-diff");
    if (!prose) throw new Error("Missing document comparison");
    const paragraphs = (excluded: string) => {
      const side = prose.cloneNode(true) as Element;
      for (const element of side.querySelectorAll(excluded + ",.diff-separator")) element.remove();
      return [...side.querySelectorAll("p")].map((paragraph) => paragraph.textContent.trim()).join("\n");
    };
    return { before: paragraphs("ins,.diff-block-added"), after: paragraphs("del,.diff-block-removed") };
  };
  const difference = async () => {
    const review = sides((await readWebPage(web, `/review?path=${adr}`)).html);
    const record = (await readWebPage(web, "/records/demo:ADR-0?view=changes")).html;
    expect(sides(record)).toEqual(review);
    expect(parseDOM(record).window.document.querySelector('a[href*="baseline=head"]')).toBeNull();
    return review;
  };
  expect(await difference()).toEqual({ before: "Keep files authoritative.", after: "Reviewed current sentence." });
  approve(root, adr);
  writeFileSync(join(root, adr), text("New current sentence."));
  await web.monitor.reconcile(true);
  expect(await difference()).toEqual({ before: "Reviewed current sentence.", after: "New current sentence." });
  approve(root, adr);
  git(root, "add", adr);
  checkReview(root);
  git(root, "commit", "-qm", "New baseline");
  writeFileSync(join(root, adr), text("Latest current sentence."));
  await web.monitor.reconcile(true);
  expect(await difference()).toEqual({ before: "New current sentence.", after: "Latest current sentence." });
});

test("record and supporting-file review always show current contents regardless of the index", async () => {
  const root = fixture.project();
  mkdirSync(join(root, "workbench/experiments/EXP-00"), { recursive: true });
  writeFileSync(join(root, experiment), "# EXP-0: Protocol\n\nCommitted protocol.\n");
  writeFileSync(join(root, note), "Original evidence.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Protocol baseline");
  writeFileSync(join(root, note), "Staged evidence.\n");
  git(root, "add", note);
  writeFileSync(join(root, experiment), "# EXP-0: Current protocol title\n\nCurrent protocol.\n");
  writeFileSync(join(root, note), "Current evidence.\n");
  const web = await fixture.start(root);
  const current = parseDOM((await readWebPage(web, `/review?path=${experiment}`)).html).window.document;
  for (const removed of current.querySelectorAll(".document-diff del")) removed.remove();
  expect(current.querySelector(".document-diff")?.textContent).toContain("Current protocol.");
  expect(current.querySelectorAll("h1")).toHaveLength(1);
  expect(current.querySelector("h1")?.textContent).toBe("EXP-0: Current protocol title");
  expect(current.querySelector("main")?.textContent).not.toContain("Staged evidence.");
  const noteLink = current.querySelector('[aria-label="Supporting file reviews"] a')?.getAttribute("href") ?? "";
  const evidence = parseDOM((await readWebPage(web, noteLink)).html).window.document;
  expect(evidence.querySelector("pre.source")?.textContent).toBe("Current evidence.\n");
  expect(current.querySelectorAll("form[data-review]")).toHaveLength(1);
  expect(evidence.querySelectorAll("form[data-review]")).toHaveLength(1);
});

test("current-file approval ignores invalid staged declarations while the commit gate still rejects them", async () => {
  const root = fixture.project(),
    config = join(root, "workbench/config.toml");
  const valid = readFileSync(config, "utf8");
  writeFileSync(config, "invalid = [\n");
  git(root, "add", "workbench/config.toml");
  writeFileSync(config, valid);
  writeFileSync(join(root, adr), text("Review the valid current record."));
  const web = await fixture.start(root);
  const page = await readWebPage(web, `/review?path=${adr}`);
  const response = await postWebForm(web, "/actions/approve", {
    csrf: hiddenValue(page.html, "csrf"),
    path: adr,
    digest: hiddenValue(page.html, "digest"),
    reviewed: "yes",
  });
  expect(response.status).toBe(200);
  expect(reviewStatus(root, ReviewSource.Working).changes.find((change) => change.path === adr)?.approved).toBe(true);
  expect(() => {
    checkReview(root);
  }).toThrow(/array|syntax|parse|unexpected|invalid|expected/i);
  git(root, "add", "workbench/config.toml", adr);
  checkReview(root);
});

test("both formatted deletion layouts use the latest review rather than different committed text", async () => {
  const root = fixture.project();
  const reviewed = text("Latest acknowledged text to remove.");
  writeFileSync(join(root, adr), reviewed);
  approve(root, adr);
  rmSync(join(root, adr));
  const web = await fixture.start(root);
  for (const layout of ["unified", "split"]) {
    const page = parseDOM((await readWebPage(web, `/records/demo:ADR-0/review`, layout)).html).window.document;
    expect(page.querySelector(".document")?.textContent).toContain("Latest acknowledged text to remove.");
    expect(page.querySelector(".document")?.textContent).not.toContain("Keep files authoritative");
    expect(page.querySelector(".document-diff,.source-comparison")).toBeNull();
    expect(page.querySelector('nav[aria-label="Reviewed file views"],[aria-label="Difference layout"]')).toBeNull();
    expect(page.querySelector("[data-review-file] > .file-path .badge")?.textContent).toBe("Deleted file");
    expect(page.querySelector<HTMLButtonElement>("[data-approve]")?.disabled).toBe(false);
    expect(page.querySelector("[data-approve]")?.textContent).toBe("Confirm deletion");
  }

  approve(root, adr);
  git(root, "add", adr);
  checkReview(root);
});

test("numbered experiment protocols keep their ID from the review queue to the approval page", async () => {
  const root = fixture.project();
  mkdirSync(join(root, "workbench/experiments"), { recursive: true });
  writeFileSync(
    join(root, experiment),
    "---\nstatus: Planned\nenvironment: null\n---\n\n# EXP-0: Compare adapters\n\n" +
      requiredExperimentProtocol.map((h) => "## " + h + "\n\nUse the same fixture.\n").join("\n"),
  );
  const web = await fixture.start(root);
  const listing = parseDOM((await readWebPage(web, "/reviews")).html).window.document;
  const link = listing.querySelector<HTMLAnchorElement>('[data-record-id="demo:EXP-0"] a[data-card-link]');
  expect(link?.textContent.trim()).toBe("EXP-0: Compare adapters");
  const page = parseDOM((await readWebPage(web, link?.getAttribute("href") ?? "")).html).window.document;
  expect(page.querySelector("h1")?.textContent).toBe("EXP-0: Compare adapters");
});
test("completed files leave the queue and later edits return them without losing per-file review", async () => {
  const root = fixture.project();
  mkdirSync(join(root, "workbench/experiments/EXP-00"), { recursive: true });
  writeFileSync(join(root, experiment), "# EXP-0: Protocol\n\nReview the protocol.\n");
  writeFileSync(join(root, note), "Review the evidence.\n");
  writeFileSync(join(root, adr), text("Review this decision."));
  const web = await fixture.start(root);
  const queue = async () => parseDOM((await readWebPage(web, "/reviews")).html).window.document;
  const entries = (document: Document) =>
    [...document.querySelectorAll<HTMLAnchorElement>("a[data-card-link]")].map((link) =>
      link.closest("[data-record-id]")?.getAttribute("data-record-id"),
    );
  expect(entries(await queue())).toEqual(["demo:ADR-0", "demo:EXP-0"]);
  const page = parseDOM((await readWebPage(web, "/records/demo:ADR-0/review")).html).window.document;
  const form = page.querySelector<HTMLFormElement>("form[data-review]");
  if (!form) throw new Error("Missing review action");
  expect(form.querySelectorAll('input:not([type="hidden"])')).toHaveLength(0);
  expect(form.querySelectorAll("button:not([hidden])")).toHaveLength(1);
  expect(form.querySelector("[data-approve]")?.textContent).toBe("Confirm changes");
  expect(form.querySelector("[data-approve]")?.getAttribute("aria-label")).toBe("Confirm changes");
  expect(form.querySelector<HTMLButtonElement>("[data-review-refresh]")?.hidden).toBe(true);
  const values = Object.fromEntries(
    [...form.querySelectorAll<HTMLInputElement>("input")].map((input) => [input.name, input.value]),
  );
  const response = await postWebForm(web, form.getAttribute("action") ?? "", values);
  expect(response.status).toBe(200);
  expect(entries(await queue())).toEqual(["demo:EXP-0"]);
  approve(root, experiment);
  await web.monitor.reconcile(true);
  const remaining = parseDOM((await readWebPage(web, "/records/demo:EXP-0/review")).html).window.document;
  expect(remaining.querySelector("form[data-review]")).toBeNull();
  const noteLink = remaining.querySelector('[aria-label="Supporting file reviews"] a')?.getAttribute("href") ?? "";
  const evidence = parseDOM((await readWebPage(web, noteLink)).html).window.document;
  expect(evidence.querySelector<HTMLInputElement>('form[data-review] input[name="path"]')?.value).toBe(note);
  approve(root, note);
  await web.monitor.reconcile(true);
  const empty = await queue();
  expect(entries(empty)).toEqual([]);
  expect(empty.querySelector(".empty")?.textContent).toBe("No reviews awaiting attention.");
  writeFileSync(join(root, adr), text("A new decision edit."));
  writeFileSync(join(root, note), "Changed supporting evidence.\n");
  await web.monitor.reconcile(true);
  expect(entries(await queue())).toEqual(["demo:ADR-0", "demo:EXP-0"]);
  writeFileSync(join(root, "workbench/CHARTER.md"), "# Charter\n\nChanged human intent.\n");
  await web.monitor.reconcile(true);
  expect(entries(await queue())).toEqual(["demo:CHARTER", "demo:ADR-0", "demo:EXP-0"]);
  const authorship = await readWebPage(web, "/records/demo:CHARTER/review");
  expect(authorship.html).toContain("Confirm authorship");
  const charter = parseDOM((await readWebPage(web, "/records/demo:CHARTER?view=edit")).html).window.document;
  expect(charter.querySelector("#record-editor")).not.toBeNull();
});
