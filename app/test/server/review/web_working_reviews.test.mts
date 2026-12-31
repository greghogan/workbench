import { expect, test } from "vitest";
import { mkdirSync, readFileSync, writeFileSync, rmSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { parseDOM } from "../../fixtures/dom.mjs";
import {
  ReviewSource,
  reviewStatus,
  reviewReceipt,
  approveReviewFiles,
  reviewedBaselines,
  workingReviewContents,
} from "../../../src/core/review/review-service.ts";
import { checkReview } from "../../../src/core/review/review-check.js";
import { WorkspaceCollector, WorkspaceIndex } from "../../../src/server/workspace/workspace-service.ts";
import { webServers, readWebPage, postWebForm, hiddenValue } from "../../fixtures/web.mjs";
import { git } from "../../fixtures/adoption.mjs";
const fixture = webServers();
const path = "workbench/decisions/ADR-00.md";
const text = (body: string) => `---\nsummary: Review files.\n---\n\n# ADR-0: Files\n\n${body}\n`;
const workingChange = (root: string, file = path) => {
  const change = reviewStatus(root, ReviewSource.Working).changes.find((change) => change.path === file);
  if (!change) throw new Error("missing working review fixture");
  return change;
};
test("review sections and confirmation navigation put the main scope before nested subprojects", async () => {
  const root = fixture.project();
  writeFileSync(
    join(root, "workbench/projects.toml"),
    `[[project]]
id="demo"
name="Main"
path="."
[[project]]
id="kernel"
name="Kernel"
path="a/kernel"
[[project]]
id="ui"
name="UI"
path="a"
`,
  );
  for (const directory of ["a", "a/kernel"]) {
    mkdirSync(join(root, directory, "workbench/decisions"), { recursive: true });
    writeFileSync(join(root, directory, "workbench/CHARTER.md"), "Human subproject intent.\n");
    writeFileSync(join(root, directory, path), text("Baseline scoped decision."));
  }
  git(root, "add", ".");
  git(root, "commit", "-qm", "Scope fixtures");
  writeFileSync(join(root, path), text("Root revision."));
  writeFileSync(join(root, "a", path), text("Subproject revision."));
  rmSync(join(root, "a/kernel", path));
  const web = await fixture.start(root);
  const queue = parseDOM((await readWebPage(web, "/reviews")).html).window.document;
  const sections = [...queue.querySelectorAll("main [data-review-source]")];
  expect(sections.map((section) => section.querySelector("h2")?.textContent)).toEqual([
    "Main",
    "Main/UI",
    "Main/UI/Kernel",
  ]);
  expect(sections.map((section) => section.querySelector(".file-path")?.textContent)).toEqual([
    path,
    "a/" + path,
    "a/kernel/" + path,
  ]);
  let location = sections[0]?.querySelector("a[data-card-link]")?.getAttribute("href") ?? "";
  for (const expected of [path, "a/" + path, "a/kernel/" + path]) {
    const document = parseDOM((await readWebPage(web, location)).html).window.document;
    expect(hiddenValue(document.documentElement.outerHTML, "path")).toBe(expected);
    const form = document.querySelector<HTMLFormElement>("form[data-review]");
    if (!form) throw new Error("Missing scoped review confirmation");
    const fields = Object.fromEntries(
      [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((input) => [input.name, input.value]),
    );
    const response = await postWebForm(web, form.getAttribute("action") ?? "", fields);
    expect(response.status).toBe(200);
    location = ((await response.json()) as { redirect: string }).redirect;
  }
  const finished = parseDOM((await readWebPage(web, location)).html).window.document;
  expect(finished.querySelector("[data-review-source]")).toBeNull();
  expect(finished.querySelector("main")?.textContent).toContain("No reviews awaiting attention");
});
test("working approval carries over only when the exact reviewed contents are staged", () => {
  const root = fixture.project();
  writeFileSync(join(root, path), text("Reviewed working contents."));
  const change = workingChange(root);
  approveReviewFiles(root, [change], false, ReviewSource.Working);
  expect(reviewStatus(root, ReviewSource.Staged).changes).toEqual([]);
  expect(workingChange(root).approved).toBe(true);
  git(root, "add", path);
  checkReview(root);
  writeFileSync(join(root, path), text("Later unreviewed edit."));
  expect(workingChange(root).approved).toBe(false);
  checkReview(root); // the unchanged staged version remains approved
  git(root, "add", path);
  expect(() => {
    checkReview(root);
  }).toThrow(/human review/);
  expect(() => {
    approveReviewFiles(root, [change], false, ReviewSource.Working);
  }).toThrow(/digest changed/);
});
test("differing staged and working versions retain independent approvals and the latest review baseline", () => {
  const root = fixture.project();
  writeFileSync(join(root, path), text("Staged version."));
  git(root, "add", path);
  const staged = reviewStatus(root, ReviewSource.Staged).changes[0];
  if (!staged) throw new Error("missing staged fixture");
  writeFileSync(join(root, path), text("Working version."));
  const working = workingChange(root);
  approveReviewFiles(root, [working], false, ReviewSource.Working);
  expect(reviewStatus(root, ReviewSource.Staged).changes[0]?.approved).toBe(false);
  approveReviewFiles(root, [staged], false);
  checkReview(root);
  expect(workingChange(root).approved).toBe(true);
  expect(reviewedBaselines(root).get(path)?.contents).toBe(text("Staged version."));
  approveReviewFiles(root, [working], false, ReviewSource.Working);
  expect(reviewedBaselines(root).get(path)?.contents).toBe(text("Working version."));
  checkReview(root);
});
test("working review resets at each retained commit while prior units keep their acknowledgments", () => {
  const root = fixture.project();
  writeFileSync(join(root, path), text("First reviewed sentence."));
  approveReviewFiles(root, [workingChange(root)], false, ReviewSource.Working);
  git(root, "add", path);
  git(root, "commit", "-qm", "First provisional version\n\nWorkbench-Provisional: true");
  const first = git(root, "rev-parse", "HEAD");
  let snapshot = new WorkspaceCollector(root).collect();
  expect(new WorkspaceIndex(snapshot).select({}).document("demo:ADR-0").reviewed.difference).toMatchObject({
    before: text("First reviewed sentence."),
    after: text("First reviewed sentence."),
  });
  expect(snapshot.commitReviews.map(({ revision, paths }) => ({ revision, paths }))).toEqual([
    { revision: first, paths: [] },
  ]);
  writeFileSync(join(root, path), text("Second revised sentence."));
  snapshot = new WorkspaceCollector(root).collect();
  expect(new WorkspaceIndex(snapshot).select({}).document("demo:ADR-0").reviewed.difference).toMatchObject({
    before: text("First reviewed sentence."),
    after: text("Second revised sentence."),
  });
  approveReviewFiles(root, [workingChange(root)], false, ReviewSource.Working);
  git(root, "add", path);
  checkReview(root);
  git(root, "commit", "-qm", "Second provisional version\n\nWorkbench-Provisional: true");
  const second = git(root, "rev-parse", "HEAD");
  expect(
    new WorkspaceCollector(root).collect().commitReviews.map(({ revision, paths }) => ({ revision, paths })),
  ).toEqual([
    { revision: first, paths: [] },
    { revision: second, paths: [] },
  ]);
  git(root, "commit", "--amend", "-qm", "New commit baseline");
  expect(reviewedBaselines(root).has(path)).toBe(false);
  expect(
    new WorkspaceIndex(new WorkspaceCollector(root).collect()).select({}).document("demo:ADR-0").reviewed.difference,
  ).toMatchObject({
    before: text("Second revised sentence."),
    after: text("Second revised sentence."),
  });
  const added = "workbench/decisions/ADR-01.md";
  writeFileSync(join(root, added), text("New record."));
  expect(new WorkspaceCollector(root).collect().documents.get("demo:ADR-1")?.reviewed.difference).toMatchObject({
    before: "",
    after: text("New record."),
  });
});
test("the working document compares to the last acknowledgment when it differs from HEAD", () => {
  const root = fixture.project();
  writeFileSync(join(root, path), text("Reviewed sentence."));
  approveReviewFiles(root, [workingChange(root)], false, ReviewSource.Working);
  writeFileSync(join(root, path), text("Revised sentence."));
  const document = new WorkspaceCollector(root).collect().documents.get("demo:ADR-0");
  expect(document?.reviewed).toMatchObject({
    state: "available",
    difference: { before: text("Reviewed sentence."), after: text("Revised sentence.") },
  });
});
test("working additions, deletions, and supporting files have individual acknowledgments and charter attestation", () => {
  const root = fixture.project();
  const charter = "workbench/CHARTER.md",
    support = "workbench/experiments/EXP-00/evidence.bin";
  writeFileSync(join(root, charter), "# Human intent\n\nChanged purpose.\n");
  mkdirSync(join(root, "workbench/experiments/EXP-00"), { recursive: true });
  writeFileSync(join(root, support), Buffer.from([1, 0, 2, 3]));
  rmSync(join(root, path));
  const changes = reviewStatus(root, ReviewSource.Working).changes;
  expect(changes.map((change) => change.path)).toEqual([charter, path, support]);
  const human = workingChange(root, charter);
  expect(() => {
    approveReviewFiles(root, [human], false, ReviewSource.Working);
  }).toThrow(/human authorship/);
  for (const change of changes) approveReviewFiles(root, [change], change.charter, ReviewSource.Working);
  git(root, "add", "-A");
  checkReview(root);
  expect(workingReviewContents(root, workingChange(root, support))).toEqual(Buffer.from([1, 0, 2, 3]));
});
test("review shows current contents independently of the staged commit", async () => {
  const root = fixture.project();
  writeFileSync(join(root, path), "# ADR-0: Staged title\n\nStaged sentence.\n");
  git(root, "add", path);
  const working = "# ADR-0: Working title\n\nWorking sentence.\n";
  writeFileSync(join(root, path), working);
  const web = await fixture.start(root);
  let { html } = await readWebPage(web, "/reviews");
  const dom = parseDOM(html, { url: web.url }).window.document;
  const rows = [...dom.querySelectorAll("article.record-row")];
  expect(rows).toHaveLength(1);
  expect(rows[0]?.querySelectorAll("a[data-card-link]")).toHaveLength(1);
  expect(rows[0]?.textContent).not.toMatch(/Working file|Staged file/);
  ({ html } = await readWebPage(web, `/review?path=${path}`));
  const document = parseDOM(html).window.document;
  expect(document.querySelector(".document-diff")?.textContent).toContain("Working sentence.");
  expect([...document.querySelectorAll("main h1")].map((heading) => heading.textContent)).toEqual([
    "ADR-0: Working title",
  ]);
  const breadcrumbs = [...document.querySelectorAll('nav[aria-label="Breadcrumb"] a')];
  expect(breadcrumbs.map((link) => link.textContent)).toEqual(["demo", "Reviews"]);
  expect(new URL(breadcrumbs.at(-1)?.getAttribute("href") ?? "", web.url).searchParams.has("path")).toBe(false);
  expect(html).not.toContain("Staged sentence.");
  const legacy = await readWebPage(web, `/review?path=${path}&review_source=staged`);
  expect(legacy.response.redirected).toBe(true);
  const legacyDiff = parseDOM(legacy.html).window.document.querySelector(".document-diff")?.textContent;
  expect(legacyDiff).toContain("Working sentence.");
  expect(legacyDiff).not.toContain("Staged sentence.");
  const values = {
    csrf: hiddenValue(html, "csrf"),
    path,
    digest: hiddenValue(html, "digest"),
    reviewed: "yes",
  };
  const response = await postWebForm(web, "/actions/approve", values);
  expect(response.status).toBe(200);
  expect(workingChange(root).approved).toBe(true);
  expect(reviewStatus(root, ReviewSource.Staged).changes[0]?.approved).toBe(false);
  expect(
    new URL(((await response.json()) as { redirect: string }).redirect, web.url).searchParams.get("path"),
  ).toBeNull();
  expect(() => {
    checkReview(root);
  }).toThrow(/human review/);
  writeFileSync(join(root, path), text("Changed after opening review."));
  const saved = readFileSync(reviewReceipt(root));
  const stale = await postWebForm(web, "/actions/approve", values);
  expect(stale.status).toBe(200);
  expect(readFileSync(reviewReceipt(root))).toEqual(saved);
  expect(workingChange(root).approved).toBe(false);
  const download = await fetch(`${web.url}/review-file?path=${path}&digest=${values.digest}&side=after`);
  expect(download.status).toBe(200);
  expect(await download.text()).toBe(working);
});

test("working inspection preserves Git's index and never executes clean filters", () => {
  const root = fixture.project();
  writeFileSync(join(root, path), text("Raw working bytes."));
  writeFileSync(join(root, ".gitattributes"), "workbench/decisions/*.md filter=workbench-forbidden\n");
  git(root, "config", "filter.workbench-forbidden.clean", "exit 99");
  git(root, "config", "filter.workbench-forbidden.required", "true");
  const index = join(root, ".git/index"),
    bytes = readFileSync(index),
    stat = lstatSync(index);
  expect(workingChange(root).after).toMatch(/^100644:[a-f0-9]+$/);
  expect(readFileSync(index)).toEqual(bytes);
  expect(lstatSync(index).mtimeMs).toBe(stat.mtimeMs);
});
test("Git content conversions require review of the resulting staged bytes", () => {
  const root = fixture.project();
  writeFileSync(join(root, ".gitattributes"), "workbench/decisions/*.md text eol=lf\n");
  writeFileSync(join(root, path), text("CRLF working contents.").replaceAll("\n", "\r\n"));
  const change = workingChange(root);
  approveReviewFiles(root, [change], false, ReviewSource.Working);
  git(root, "add", path);
  expect(reviewStatus(root, ReviewSource.Staged).changes[0]?.digest).not.toBe(change.digest);
  expect(() => {
    checkReview(root);
  }).toThrow(/human review/);
});
test("working review supports a repository without a first commit", () => {
  const root = fixture.project();
  git(root, "update-ref", "-d", "HEAD");
  const change = workingChange(root);
  expect(change.before).toMatch(/^000000:0+$/);
  approveReviewFiles(root, [change], false, ReviewSource.Working);
  git(root, "add", path);
  expect(reviewStatus(root, ReviewSource.Staged).changes.find((change) => change.path === path)?.approved).toBe(true);
});

test("staging a permission change does not create a web review, while the commit still requires review", async () => {
  const root = fixture.project();
  git(root, "update-index", "--chmod=+x", path);
  const web = await fixture.start(root);
  expect((await readWebPage(web, "/reviews")).html).toContain("No reviews awaiting attention.");
  expect((await readWebPage(web, `/review?path=${path}`)).response.status).toBe(404);
  expect(reviewStatus(root, ReviewSource.Staged).changes[0]?.approved).toBe(false);
  expect(() => {
    checkReview(root);
  }).toThrow(/human review/);
});

test("ADR review compares the last acknowledgment in two complete, navigable layouts", async () => {
  const root = fixture.project();
  writeFileSync(join(root, path), text("A reviewed version."));
  approveReviewFiles(root, [workingChange(root)], false, ReviewSource.Working);
  writeFileSync(join(root, path), text("A revised version."));
  const web = await fixture.start(root);
  const first = parseDOM((await readWebPage(web, `/review?path=${path}`)).html, { url: web.url }).window.document;
  const control = first.querySelector('[aria-label="Difference layout"]');
  expect(control?.querySelector('[aria-pressed="true"]')?.textContent).toBe("Auto");
  expect(first.querySelector('nav[aria-label="Reviewed file views"]')).toBeNull();
  expect(first.querySelector("details.source-comparison")).toBeNull();
  expect(first.querySelector('main a[href*="/review-file"]')).toBeNull();
  expect(first.querySelector("h1")?.textContent).toBe("ADR-0: Files");
  expect([...first.querySelectorAll("main a")].filter((link) => link.textContent.includes("Reviews"))).toHaveLength(1);
  const paragraph = first.querySelector(".document-diff p")?.cloneNode(true) as Element;
  for (const added of paragraph.querySelectorAll("ins,.diff-separator")) added.remove();
  expect(paragraph.textContent.trim()).toBe("A reviewed version.");
  expect(first.querySelector(".document-diff")?.textContent).toContain("revised");
  const second = parseDOM((await readWebPage(web, "/records/demo:ADR-0/review", "split")).html).window.document;
  expect(second.querySelector('[aria-label="Difference layout"] [aria-pressed="true"]')?.textContent).toBe(
    "Side-by-side",
  );
  expect(second.querySelector('[data-diff-side="before"] .document')?.textContent).toContain("A reviewed version.");
  expect(second.querySelector('[data-diff-side="after"] .document')?.textContent).toContain("A revised version.");
  expect(second.querySelector("form[data-review]")).not.toBeNull();
  expect(workingChange(root).approved).toBe(false);
  for (const view of ["previous", "current", "raw", "invalid"])
    expect((await readWebPage(web, `/review?path=${path}&view=${view}`)).response.status).toBe(400);
  const legacy = await readWebPage(web, `/review?path=${path}&baseline=head`, "split");
  expect(legacy.response.redirected).toBe(true);
  const cleanedReview = parseDOM(legacy.html).window.document;
  expect(cleanedReview.querySelector('[data-diff-side="before"] .document')?.textContent).toContain(
    "A reviewed version.",
  );
  expect(cleanedReview.querySelector('[data-diff-side="after"] .document')?.textContent).toContain(
    "A revised version.",
  );
});

test.each([false, true])(
  "review navigation advances through files, skips prior approvals (%s), and ends at the queue",
  async (skipMiddle) => {
    const root = fixture.project();
    const middle = "workbench/decisions/ADR-01.md",
      last = "workbench/experiments/EXP-00.md";
    writeFileSync(join(root, path), text("First revision."));
    writeFileSync(join(root, middle), "# ADR-1: Second\n\nSecond revision.\n");
    mkdirSync(join(root, "workbench/experiments"), { recursive: true });
    writeFileSync(join(root, last), "---\nstatus: Planned\n---\n\n# EXP-0: Evidence\n\nReview evidence.\n");
    if (skipMiddle) approveReviewFiles(root, [workingChange(root, middle)], false, ReviewSource.Working);
    const web = await fixture.start(root);
    let location = "/records/demo:ADR-0/review";
    for (const expected of skipMiddle ? [path, last] : [path, middle, last]) {
      const document = parseDOM((await readWebPage(web, location)).html, { url: web.url }).window.document;
      expect(document.querySelector('input[name="path"]')?.getAttribute("value")).toBe(expected);
      const navigation = document.querySelector(".record-pane");
      expect(navigation?.querySelector('button:disabled[aria-label="Previous review"]') ?? null).not.toBeNull();
      expect(navigation?.querySelector('a[rel="prev"]')).toBeNull();
      expect(Boolean(navigation?.querySelector('a[rel="next"]'))).toBe(expected !== last);
      expect(Boolean(navigation?.querySelector('button:disabled[aria-label="Next review"]'))).toBe(expected === last);
      const form = document.querySelector("form[data-review]");
      const values = Object.fromEntries(
        [...(form?.querySelectorAll<HTMLInputElement>('input[type="hidden"]') ?? [])].map((input) => [
          input.name,
          input.value,
        ]),
      );
      const response = await postWebForm(web, "/actions/approve", { ...values, reviewed: "yes" });
      expect(response.status).toBe(200);
      const result = (await response.json()) as { redirect: string };
      location = result.redirect;
      expect(workingChange(root, expected).approved).toBe(true);
      expect(new URL(location, web.url).searchParams.has("layout")).toBe(false);
    }
    expect(new URL(location, web.url).pathname).toBe("/reviews");
    expect(new URL(location, web.url).searchParams.has("path")).toBe(false);
  },
);

test("supporting file reviews offer only applicable views and keep binary inspection explicit", async () => {
  const root = fixture.project();
  mkdirSync(join(root, "workbench/decisions/ADR-00"), { recursive: true });
  const files = [
    ["workbench/decisions/ADR-00.md", Buffer.from("# ADR-0: Evidence\n\nInspect this evidence.\n")],
    ["workbench/decisions/ADR-00/evidence.txt", Buffer.from("Plain evidence.\n")],
    ["workbench/decisions/ADR-00/evidence.bin", Buffer.from([0xc3, 0x28])],
  ] as const;
  for (const [file, bytes] of files) writeFileSync(join(root, file), bytes);
  const web = await fixture.start(root);
  const queue = parseDOM((await readWebPage(web, "/reviews")).html, { url: web.url }).window.document;
  const links = [...queue.querySelectorAll("article.record-row a[data-card-link]")];
  expect(links).toHaveLength(1);
  let location = links[0]?.getAttribute("href") ?? "";
  for (const [index, [file]] of [files[0], files[2], files[1]].entries()) {
    const document = parseDOM((await readWebPage(web, location)).html, { url: web.url }).window.document;
    expect(document.querySelectorAll("form[data-review]")).toHaveLength(1);
    const section = document.querySelector(`[data-review-file="${file}"]`);
    expect(section).not.toBeNull();
    expect(section?.querySelector('nav[aria-label="Reviewed file views"]')).toBeNull();
    if (file.endsWith(".md")) {
      expect(section?.textContent).toContain("Inspect this evidence.");
      expect(document.querySelector('[aria-label="Supporting file reviews"]')?.textContent).toContain("evidence.bin");
      expect(document.querySelector('[aria-label="Supporting file reviews"]')?.textContent).toContain("evidence.txt");
    }
    if (file.endsWith(".bin")) expect(section?.textContent).toContain("Download and inspect it");
    if (file.endsWith(".txt")) expect(section?.querySelector("pre")?.textContent).toBe("Plain evidence.\n");
    const form = section?.querySelector("form[data-review]");
    const values = Object.fromEntries(
      [...(form?.querySelectorAll<HTMLInputElement>('input[type="hidden"]') ?? [])].map((input) => [
        input.name,
        input.value,
      ]),
    );
    const response = await postWebForm(web, "/actions/approve", { ...values, reviewed: "yes" });
    expect(response.status).toBe(200);
    expect(workingChange(root, file).approved).toBe(true);
    location = ((await response.json()) as { redirect: string }).redirect;
    if (index === 2) expect(new URL(location, web.url).pathname).toBe("/reviews");
  }
});

test("an attachment-only edit keeps the experiment visible and confirms all evidence together", async () => {
  const root = fixture.project(),
    owner = "workbench/experiments/EXP-00.md",
    supporting = "workbench/experiments/EXP-00/notes.txt";
  mkdirSync(join(root, "workbench/experiments/EXP-00"), { recursive: true });
  writeFileSync(join(root, owner), "# EXP-0: Search protocol\n\nThe unchanged protocol.\n");
  writeFileSync(join(root, supporting), "Original notes.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Protocol baseline");
  writeFileSync(join(root, supporting), "Revised notes.\n");
  const web = await fixture.start(root);
  const queue = parseDOM((await readWebPage(web, "/reviews")).html, { url: web.url }).window.document;
  const href = queue.querySelector("article.record-row a[data-card-link]")?.getAttribute("href") ?? "";
  const document = parseDOM((await readWebPage(web, href)).html, { url: web.url }).window.document;
  expect(document.querySelector(".document")?.textContent).toContain("The unchanged protocol.");
  expect(document.querySelectorAll("form[data-review]")).toHaveLength(1);
  expect(document.querySelector(".experiment-files pre")).toBeNull();
  expect(document.querySelector(".experiment-files [hidden]")).toBeTruthy();
  const file = parseDOM((await readWebPage(web, "/review?path=" + supporting)).html).window.document;
  expect(file.querySelector(".experiment-files pre")?.textContent).toContain("Revised notes.");
  expect(file.querySelector('.experiment-files [aria-expanded="true"]')?.textContent).toContain("notes.txt");
});

test("large experiment samples have bounded previews and a stale attachment set cannot be confirmed", async () => {
  const root = fixture.project(),
    owner = "workbench/experiments/EXP-00.md",
    dir = join(root, "workbench/experiments/EXP-00");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(root, owner), "# EXP-0: Evidence\n\nCollected results.\n");
  writeFileSync(join(dir, "samples.jsonl"), "first\n" + "a".repeat(3 * 1024 * 1024) + "\nlast");
  writeFileSync(join(dir, "data.csv"), "a,b\r\n1,2\r\n");
  writeFileSync(join(dir, "output.bin"), Buffer.from([0, 255]));
  const web = await fixture.start(root);
  const load = async () => {
    const { html } = await readWebPage(web, "/review?path=" + owner);
    expect(html.length).toBeLessThan(200000);
    const doc = parseDOM(html).window.document;
    const rows = Array.from(doc.querySelectorAll("[data-attachment-row]"));
    expect(rows.map((row) => row.children[2]?.textContent)).toEqual(["2", "—", "3"]);
    expect(doc.querySelector(".experiment-files pre")).toBeNull();
    const preview = doc.querySelectorAll("button[data-preview]")[2]?.getAttribute("data-preview");
    if (!preview) throw new Error("missing preview");
    const expanded = parseDOM((await readWebPage(web, preview)).html).window.document;
    expect(expanded.querySelectorAll("[data-attachment-row]")[2]?.children[2]?.textContent).toBe("3");
    expect(expanded.querySelector(".experiment-files")?.textContent).toContain("omitted");
    expect(expanded.querySelector(".experiment-files")?.textContent).toContain("last");
    const forms = doc.querySelectorAll("form[data-review]");
    expect(forms.length).toBe(1);
    const form = forms[0];
    if (!form) throw new Error("Missing experiment confirmation");
    return () =>
      postWebForm(
        web,
        form.getAttribute("action") ?? "",
        Object.fromEntries(Array.from(form.querySelectorAll<HTMLInputElement>("input"), (i) => [i.name, i.value])),
      );
  };
  const confirm = await load();
  const direct = await readWebPage(web, "/review?path=" + owner.slice(0, -3) + "/samples.jsonl");
  expect(direct.response.status).toBe(200);
  const doc = parseDOM(direct.html, { url: web.url }).window.document;
  const open = doc.querySelector(".experiment-files button[aria-expanded=true]")?.getAttribute("aria-controls") ?? "";
  const download = doc.getElementById(open)?.querySelector("a")?.getAttribute("href");
  const response = await fetch(new URL(download ?? "", web.url));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-disposition")).toContain("attachment");
  expect(Buffer.from(await response.arrayBuffer()).equals(readFileSync(join(dir, "samples.jsonl")))).toBe(true);
  const original = readFileSync(join(dir, "samples.jsonl"));
  writeFileSync(join(dir, "samples.jsonl"), "replaced");
  expect((await fetch(new URL(download ?? "", web.url))).status).toBe(409);
  writeFileSync(join(dir, "samples.jsonl"), original);
  writeFileSync(join(dir, "late.txt"), "unseen");
  expect((await confirm()).status).toBe(409);
  expect(reviewStatus(root, ReviewSource.Working).changes.filter((c) => c.approved)).toEqual([]);
  rmSync(join(dir, "late.txt"));
  const fresh = await load();
  expect((await fresh()).status).toBe(200);
  expect(reviewStatus(root, ReviewSource.Working).changes.filter((c) => c.approved)).toHaveLength(4);
});

test("comparison choice is a session setting and never changes the review destination", async () => {
  const root = fixture.project();
  writeFileSync(join(root, path), text("Revised rationale."));
  const web = await fixture.start(root);
  const destination = "/records/demo:ADR-0/review?scope=demo";
  const { html } = await readWebPage(web, destination);
  const csrf = hiddenValue(html, "csrf");
  const action = "/actions/comparison-choice";
  for (const mode of ["split", "unified", "auto"]) {
    const result = await postWebForm(web, action, { csrf, mode, destination });
    expect(result.status).toBe(303);
    expect(result.headers.get("location")).toBe(destination);
    expect(result.headers.get("set-cookie")).toBe("workbench-layout=" + mode + "; Path=/; HttpOnly; SameSite=Strict");
  }
  for (const bad of [
    { mode: "other", destination },
    { mode: "split", destination: "//example.org/" },
  ])
    expect((await postWebForm(web, action, { csrf, ...bad })).status).toBe(400);
});
