import { expect, test } from "vitest";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { webServers, readReconciledWebPage, postWebForm, hiddenValue } from "../../fixtures/web.mjs";
import { git, provider } from "../../fixtures/adoption.mjs";
import { applyCollection, previewCollection } from "../../../src/server/projects/collection-service.ts";
import { parseDOM } from "../../fixtures/dom.mjs";
import { reviewStatus, ReviewSource } from "../../../src/core/review/review-service.ts";
import { checkReview } from "../../../src/core/review/review-check.ts";

const servers = webServers();
test("charter creation records human authorship without staging", async () => {
  const root = servers.project(),
    path = join(root, "workbench/CHARTER.md");
  git(root, "rm", "-q", "workbench/CHARTER.md");
  git(root, "commit", "-qm", "Fixture without a charter");
  const web = await servers.start(root);
  const home = await readReconciledWebPage(web, "/");
  const landing = parseDOM(home.html).window.document;
  expect(landing.querySelector("main h1")?.textContent).toBe("Charters");
  const navigation = landing.querySelector('[aria-label="Main navigation"]');
  expect(navigation?.querySelector('a[aria-current="page"] > span')?.textContent).toBe("Charters");
  expect(navigation?.textContent).not.toContain("Overview");
  expect(home.html).toContain("Get started");
  expect(home.html).toContain("Create charter for demo");
  expect(home.html).toContain("workbench init --records-only");
  const page = await readReconciledWebPage(web, "/charter/new?project=demo");
  const csrf = hiddenValue(page.html, "csrf");
  const text = "# Human fixture charter\n\n<!-- Keep this comment. -->\n\nPreserve local documents.\n";
  const missing = await postWebForm(
    web,
    "/actions/charter-create",
    { csrf, project: "demo", contents: text },
    { Accept: "text/html" },
  );
  expect(missing.status).toBe(400);
  expect(await missing.text()).toContain("Your draft is preserved below");
  expect(existsSync(path)).toBe(false);
  const saved = await postWebForm(
    web,
    "/actions/charter-create",
    {
      csrf,
      project: "demo",
      contents: text.replaceAll("\n", "\r\n"),
      human_written: "yes",
    },
    { Accept: "text/html" },
  );
  expect(saved.status).toBe(303);
  expect(readFileSync(path, "utf8")).toBe(text);
  expect(git(root, "diff", "--cached", "--name-only")).toBe("");
  git(root, "add", "workbench/CHARTER.md");
  expect(() => {
    checkReview(root);
  }).not.toThrow();
  expect((await readReconciledWebPage(web, "/charter/new?project=demo")).response.status).toBe(409);
  expect((await readReconciledWebPage(web, "/records/demo:CHARTER")).html).toContain("Human fixture charter");
  expect((await readReconciledWebPage(web, "/")).html).toContain("Human fixture charter");
});
test("a charter written on disk can be attested in the editor without changing it", async () => {
  const root = servers.project(),
    path = join(root, "workbench/CHARTER.md"),
    text = "# Human charter edit\n\nMaintain local records.\n";
  writeFileSync(path, text);
  const web = await servers.start(root);
  const read = await readReconciledWebPage(web, "/records/demo:CHARTER");
  const editLink = [...parseDOM(read.html).window.document.querySelectorAll("a")].find(
    (link) => link.textContent.trim() === "Open the editor to confirm authorship.",
  );
  expect(editLink).toBeDefined();
  const editor = await readReconciledWebPage(web, editLink?.getAttribute("href") ?? "");
  const form = {
    csrf: hiddenValue(editor.html, "csrf"),
    id: "demo:CHARTER",
    expected: hiddenValue(editor.html, "expected"),
    contents: text,
  };
  expect((await postWebForm(web, "/actions/save", form)).status).toBe(400);
  expect(existsSync(join(root, ".git/workbench/review.json"))).toBe(false);
  expect((await postWebForm(web, "/actions/save", { ...form, human_written: "yes" })).status).toBe(200);
  expect(readFileSync(path, "utf8")).toBe(text);
  expect(reviewStatus(root, ReviewSource.Working).changes).toEqual([
    expect.objectContaining({ path: "workbench/CHARTER.md", approved: true }),
  ]);
  expect((await readReconciledWebPage(web, "/records/demo:CHARTER")).html).not.toContain(
    "Open the editor to confirm authorship.",
  );

  const changed = "# A later edit\n";
  writeFileSync(path, changed);
  expect((await postWebForm(web, "/actions/save", { ...form, human_written: "yes" })).status).toBe(409);
  expect(readFileSync(path, "utf8")).toBe(changed);
  git(root, "add", "workbench/CHARTER.md");
  expect(() => {
    checkReview(root);
  }).toThrow(/attest to charter authorship/);
});
test("concurrent charter creation preserves the external file and the submitted draft", async () => {
  const root = servers.project(),
    path = join(root, "workbench/CHARTER.md");
  rmSync(path);
  const web = await servers.start(root);
  const page = await readReconciledWebPage(web, "/charter/new?project=demo");
  writeFileSync(path, "# External human charter\n");
  const failed = await postWebForm(
    web,
    "/actions/charter-create",
    {
      csrf: hiddenValue(page.html, "csrf"),
      project: "demo",
      contents: "# Browser draft retained\n",
      human_written: "yes",
    },
    { Accept: "text/html" },
  );
  expect(failed.status).toBe(409);
  expect(await failed.text()).toContain("# Browser draft retained");
  expect(readFileSync(path, "utf8")).toBe("# External human charter\n");
});
test("the unified review queue includes project-owned collection records", async () => {
  const root = servers.project(),
    source = provider(root);
  const request = { source: source.directory, commit: source.commit, collection: ".", visibility: "public" as const };
  await applyCollection(root, request, (await previewCollection(root, request)).digest);
  git(root, "add", "workbench");
  const web = await servers.start(root);
  const page = await readReconciledWebPage(web, "/reviews");
  expect(page.html).toContain('aria-label="Record sources"');
  expect(
    [...parseDOM(page.html).window.document.querySelectorAll("main article.record-row a[data-card-link]")].some(
      (link) => link.closest("[data-record-id]")?.getAttribute("data-record-id") === "company:ADR-0",
    ),
  ).toBe(true);
});
test("record pages expose one primary heading and the document body", async () => {
  const root = servers.project(),
    web = await servers.start(root);
  const page = await readReconciledWebPage(web, "/records/demo:ADR-0");
  expect(page.html.match(/<h1(?:\s|>)/g)).toHaveLength(1);
  const document = parseDOM(page.html).window.document;
  expect(document.querySelector("main .document")?.textContent).toContain("Keep files authoritative.");
});
