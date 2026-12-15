import { approveReviewFiles, reviewStatus, ReviewSource } from "../../../src/core/review/review-service.ts";
import { reviewDelivery } from "../../fixtures/review-units.mjs";
import { displayedSource } from "../../fixtures/file-diff.mjs";
import { filePreviewByteLimit } from "../../../src/server/review/file-comparison.ts";
import { expect, test } from "vitest";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { webServers, readWebPage, readReconciledWebPage, postWebForm, hiddenValue } from "../../fixtures/web.mjs";
import { breadcrumbLinks, parseDOM } from "../../fixtures/dom.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { commitVersion, committedReview } from "../../../src/core/review/review-units.ts";
import { updatedReviewTree, writeReviewBlobs } from "../../../src/core/git/git-snapshot.ts";
import { ReviewInventory } from "../../../src/server/projects/review-inventory.ts";
import { taskCommits } from "../../../src/core/git/history.ts";
import { changeTaskQueue } from "../../../src/core/tasks/task-queue.ts";
import { pendingFinalizationStatus } from "../../../src/core/git/finalization-requests.ts";

import { repositoryStatePath } from "../../../src/core/git/repository-state.ts";

const fixtures = webServers();

test("Reviews confirms authorship of the exact charter in a provisional commit", async () => {
  const root = fixtures.project(),
    path = "workbench/CHARTER.md";
  writeFileSync(join(root, path), "# Charter\n\nIntent in the retained commit.\n");
  git(root, "add", path);
  git(root, "commit", "-qm", "Retain charter\n\nWorkbench-Provisional: true");
  const revision = git(root, "rev-parse", "HEAD");
  expect(committedReview(root, revision).pending).toBe(1);
  writeFileSync(join(root, path), "# Charter\n\nNewer intent on disk.\n");

  const web = await fixtures.start(root);
  const queue = parseDOM((await readReconciledWebPage(web, "/reviews")).html).window.document;
  const link = queue.querySelector(`[data-review-commit="${revision}"] a[data-card-link]`)?.getAttribute("href");
  if (!link) throw new Error("Missing charter in the retained commit review queue");
  const page = await readWebPage(web, link);
  const document = parseDOM(page.html).window.document;
  expect(document.querySelector(".record-pane")?.textContent).toContain("Intent in the retained commit.");
  expect(document.querySelector(".record-pane")?.textContent).not.toContain("Newer intent on disk.");
  const form = document.querySelector("form[data-review]");
  if (!form) throw new Error("Missing charter authorship form");
  expect(form.querySelector("button")?.textContent).toBe("Confirm authorship");
  expect(form.querySelector('input[name="human_written"]')?.hasAttribute("required")).toBe(true);
  const fields = Object.fromEntries(
    [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map(({ name, value }) => [name, value]),
  );
  const action = form.getAttribute("action") ?? "";
  expect((await postWebForm(web, action, fields)).status).toBe(400);
  expect(committedReview(root, revision).pending).toBe(1);
  const approved = await postWebForm(web, action, { ...fields, human_written: "yes" });
  expect(approved.status, await approved.clone().text()).toBe(200);
  expect(committedReview(root, revision).pending).toBe(0);

  const pending = parseDOM((await readReconciledWebPage(web, "/reviews")).html).window.document;
  expect(pending.querySelector(`[data-review-commit="${revision}"]`)).toBeNull();
  expect(pending.querySelector('[data-record-id="demo:CHARTER"] a[data-card-link]')).not.toBeNull();
});

test("a browser merge review shows both parents and finalizes once an unrelated merge ends", async () => {
  const root = fixtures.project(),
    path = "workbench/decisions/ADR-00.md",
    base = git(root, "rev-parse", "HEAD"),
    branch = git(root, "branch", "--show-current");
  git(root, "switch", "-qc", "side");
  writeFileSync(join(root, path), "# Side recommendation\n");
  git(root, "commit", "-qam", "Propose another decision");
  const side = git(root, "rev-parse", "HEAD");
  git(root, "switch", "-q", branch);
  const merge = git(
    root,
    "commit-tree",
    `${base}^{tree}`,
    "-p",
    base,
    "-p",
    side,
    "-m",
    "Keep the baseline decision\n\nWorkbench-Provisional: true",
  );
  git(root, "update-ref", `refs/heads/${branch}`, merge, base);
  reviewDelivery(root, base);
  git(root, "switch", "-qc", "upcoming", base);
  git(root, "commit", "--allow-empty", "-qm", "A separate branch with the same files");
  git(root, "switch", "-q", branch);
  git(root, "merge", "--no-commit", "--no-ff", "upcoming");

  const web = await fixtures.start(root, { backgroundFinalization: true });
  const page = await readWebPage(web, `/history?commit=${merge}&path=${encodeURIComponent(path)}`);
  expect(page.response.status).toBe(200);
  const document = parseDOM(page.html).window.document;
  const headings = [...document.querySelectorAll(".record-pane h2")].map((element) => element.textContent);
  expect(headings).toEqual(expect.arrayContaining([`Parent 1 ${base.slice(0, 12)}`, `Parent 2 ${side.slice(0, 12)}`]));
  expect(document.querySelector(".record-pane")?.textContent).toContain("Matches the merge result");
  expect(document.querySelector(".record-pane")?.textContent).toContain("Side recommendation");
  const response = await postWebForm(web, "/actions/approve", {
    csrf: hiddenValue(page.html, "csrf"),
    digest: hiddenValue(page.html, "digest"),
    path,
    review_commit: merge,
    reviewed: "yes",
  });
  expect(response.status).toBe(200);
  expect(committedReview(root, merge).pending).toBe(0);
  const requests = repositoryStatePath(root, "finalization-requests");
  await expect
    .poll(
      () => {
        // The worker records its blocker in the request before returning.
        return (
          existsSync(requests) &&
          readdirSync(requests)
            .filter((name) => name.endsWith(".json"))
            .some((name) => readFileSync(join(requests, name), "utf8").includes("active Git operation"))
        );
      },
      { timeout: 15000 },
    )
    .toBe(true);
  expect(pendingFinalizationStatus(root)).toMatch(/active Git operation/);
  expect(git(root, "rev-parse", "HEAD")).toBe(merge);

  await web.monitor.reconcileAfterChange();
  const visible = web.monitor.revision;
  let wakingRevision: string | undefined;
  web.monitor.once("gitOperationFinished", () => {
    wakingRevision = web.monitor.revision;
  });
  const finished = once(web.monitor, "gitOperationFinished", { signal: AbortSignal.timeout(15000) });
  git(root, "merge", "--abort");
  await finished;
  await expect.poll(() => readdirSync(requests).some((name) => name.endsWith(".json")), { timeout: 15000 }).toBe(false);
  expect(wakingRevision).toBe(visible);
  expect(git(root, "rev-parse", "HEAD")).not.toBe(merge);
  expect(commitVersion(root, "HEAD")).toMatchObject({ provisional: false, tree: commitVersion(root, merge).tree });
});

test("task acceptance links only its deliveries, preserving scope, literal diffs and immutable inspection", async () => {
  const root = fixtures.project(),
    taskPath = "app/workbench/tasks/TSK-00.md",
    sourcePath = "app/main.ts";
  mkdirSync(join(root, "app/workbench/tasks/TSK-00"), { recursive: true });
  writeFileSync(join(root, "app/workbench/tasks/TSK-00/evidence.txt"), "Supporting evidence.\n");
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n[[project]]\nid="api"\npath="app"\n',
  );
  writeFileSync(join(root, "app/workbench/CHARTER.md"), "# Charter\n\nApplication intent.\n");
  mkdirSync(join(root, "app/workbench/decisions"));
  writeFileSync(
    join(root, "app/workbench/decisions/ADR-00.md"),
    "---\nsummary: Scope-specific authority.\n---\n\n# ADR-0: Application policy\n\nApplication policy.\n",
  );
  const deliver = (summary: string, source: string) => {
    writeFileSync(
      join(root, taskPath),
      `---\nstatus: Approved\n---\n\n# TSK-0: Deliver application\n\n${summary}\n\nFollow api:ADR-0.\n`,
    );
    writeFileSync(join(root, sourcePath), source);
    git(root, "add", ".");
    git(root, "commit", "-qm", `${summary}\n\nExplain ${summary.toLowerCase()}.\n\nWorkbench-Provisional: true`);
    return git(root, "rev-parse", "HEAD");
  };
  const first = deliver("First delivery", 'export const text = "<script>old()</script>";\n');
  writeFileSync(join(root, "other.txt"), "Unrelated work.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Unrelated delivery");
  const unrelated = git(root, "rev-parse", "HEAD"),
    second = deliver("Second delivery", 'export const text = "<script>new()</script>";\n'),
    index = git(root, "write-tree");
  changeTaskQueue(root, { action: "add", references: ["api:TSK-0"] });
  changeTaskQueue(root, { action: "start", reference: "api:TSK-0" });
  changeTaskQueue(root, { action: "implemented", reference: "api:TSK-0", detail: "Delivery verified." });
  const web = await fixtures.start(root),
    record = parseDOM((await readWebPage(web, "/records/api:TSK-0")).html).window.document,
    links = [...record.querySelectorAll<HTMLAnchorElement>('[aria-label="Task commits"] a')];
  const sections = [...record.querySelectorAll('main .record-pane, main [aria-label="Task actions"], main h2')]
    .map(
      (element) =>
        element.getAttribute("aria-label") ?? (element.matches(".record-pane") ? "Document" : element.textContent),
    )
    .filter((name) => ["Document", "Task actions", "Commits", "Supporting files", "Referenced records"].includes(name));
  expect(sections).toEqual(["Document", "Task actions", "Commits", "Supporting files", "Referenced records"]);
  expect(record.querySelector('[aria-label="Task actions"] .task-primary-action button')?.textContent).toBe(
    "Accept outcome",
  );
  expect(links.map((link) => link.textContent)).toEqual([
    `Second delivery${second.slice(0, 12)}`,
    `First delivery${first.slice(0, 12)}`,
  ]);
  expect(record.querySelector('.sidebar a[href*="/history"]')).toBeNull();
  const commitURL = links[0]?.getAttribute("href");
  if (!commitURL) throw new Error("Task commit link unavailable");
  expect(commitURL).toContain("/records/api:TSK-0/history");
  expect(commitURL).toContain("scope=api");
  const commit = parseDOM((await readWebPage(web, commitURL)).html).window.document,
    file = [...commit.querySelectorAll<HTMLAnchorElement>(".commit-navigation a")].find(
      (link) => link.title === sourcePath,
    );
  expect(commit.querySelector('[data-commit-file="app/workbench/tasks/TSK-00.md"] [data-record-reference]')).toBeNull();
  expect(
    commit.querySelector('nav.commit-navigation[aria-label="Changed files"] .commit-navigation-list'),
  ).not.toBeNull();
  expect(file?.closest("[data-commit-file-path]")?.getAttribute("data-commit-file-path")).toBe(sourcePath);
  const anchor = file?.getAttribute("href");
  if (!anchor?.startsWith("#")) throw new Error("Missing comparison anchor");
  expect(commit.getElementById(anchor.slice(1))?.getAttribute("data-commit-file")).toBe(sourcePath);
  const message = commit.querySelector('[aria-label="Commit message"]');
  expect(message?.textContent).toBe("Explain second delivery.");
  expect(message?.closest("details")).toBeNull();
  expect(message?.textContent).not.toContain("Workbench-Provisional");
  const fileURL = new URL(commitURL, web.url);
  fileURL.searchParams.set("path", sourcePath);
  const diff = parseDOM((await readWebPage(web, fileURL.pathname + fileURL.search)).html).window.document;
  expect(diff.querySelector('.commit-navigation a[aria-current="page"]')?.getAttribute("title")).toBe(sourcePath);
  expect(diff.querySelector(".file-diff .diff-removed")?.textContent).toContain("old()");
  expect(diff.querySelector(".file-diff .diff-added")?.textContent).toContain("new()");
  expect(diff.querySelector(".file-diff script")).toBeNull();
  expect(diff.querySelector(".file-diff")?.textContent).not.toContain("diff --git");
  expect(diff.querySelector("form[data-review]")).toBeNull();
  expect(diff.querySelector('[data-diff-layout="split"]')).not.toBeNull();
  const split = parseDOM((await readWebPage(web, fileURL.pathname + fileURL.search, "split")).html).window.document;
  expect(displayedSource(split, "before")).toContain("old()");
  expect(displayedSource(split, "after")).toContain("new()");
  expect(breadcrumbLinks(split).slice(0, 4)).toEqual([
    ["demo", "/?scope=demo"],
    ["api", "/?scope=api"],
    ["Tasks", "/records?type=TSK&scope=api"],
    ["TSK-0: Deliver application", "/records/api:TSK-0?scope=api"],
  ]);
  expect(breadcrumbLinks(split).at(-1)?.[0]).toBe("Commits");
  expect((await readWebPage(web, commitURL.replace(second, unrelated))).response.status).toBe(404);
  expect((await readWebPage(web, "/history")).response.status).toBe(400);
  expect(git(root, "rev-parse", "HEAD")).toBe(second);
  expect(git(root, "write-tree")).toBe(index);
});

test("task history pages follow renames without crossing reused task identities or moving page boundaries", () => {
  const root = fixtures.project(),
    path = "workbench/tasks/TSK-00.md";
  mkdirSync(join(root, "workbench/tasks"));
  writeFileSync(join(root, path), "An earlier unrelated task.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Earlier task");
  git(root, "rm", path);
  git(root, "commit", "-qm", "Remove earlier task");
  expect(taskCommits(root, path).commits).toEqual([]);
  mkdirSync(join(root, "workbench/tasks"), { recursive: true });
  for (let number = 0; number < 52; number++) {
    writeFileSync(join(root, path), `New task delivery ${String(number)}.\n`);
    git(root, "add", path);
    git(root, "commit", "-qm", `Delivery ${String(number)}`);
  }
  const renamed = "workbench/tasks/TSK-01.md";
  git(root, "mv", path, renamed);
  git(root, "commit", "-qm", "Renumber task");
  const first = taskCommits(root, renamed);
  git(root, "gc", "--quiet");
  expect(first.commits).toHaveLength(50);
  expect(first.commits[0]?.subject).toBe("Renumber task");
  expect(first.next).toBe(50);
  writeFileSync(join(root, renamed), "Later edit.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Later delivery");
  const second = taskCommits(root, renamed, first.tip, first.next);
  expect(second.commits.map((commit) => commit.subject)).toEqual(["Delivery 2", "Delivery 1", "Delivery 0"]);
  expect(second.next).toBeUndefined();
  expect(taskCommits(root, renamed).commits[0]?.subject).toBe("Later delivery");
  expect(() => taskCommits(root, renamed, first.tip, -1)).toThrow("Invalid task history page");
});
test("a task created from a retained template starts at its own introduction", () => {
  const root = fixtures.project(),
    path = "workbench/tasks/TSK-00.md";
  mkdirSync(join(root, "workbench/tasks"));
  writeFileSync(join(root, "template.md"), "Example task description.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Provide a template");
  writeFileSync(join(root, path), readFileSync(join(root, "template.md")));
  git(root, "add", path);
  git(root, "commit", "-qm", "Create task");
  expect(taskCommits(root, path).commits.map((commit) => commit.subject)).toEqual(["Create task"]);
});

test("standalone reviews retain every pending commit version and count supporting files once", async () => {
  const root = fixtures.project(),
    firstPath = "workbench/decisions/ADR-00.md",
    secondPath = "workbench/decisions/ADR-01.md";
  writeFileSync(
    join(root, firstPath),
    "---\nsummary: First choice.\n---\n\n# ADR-0: First decision\n\nFirst version.\n",
  );
  writeFileSync(
    join(root, secondPath),
    "---\nsummary: Second choice.\n---\n\n# ADR-1: Second decision\n\nA separate choice.\n",
  );
  mkdirSync(join(root, "workbench/decisions/ADR-00"));
  writeFileSync(join(root, "workbench/decisions/ADR-00/evidence.txt"), "Supporting evidence.\n");
  mkdirSync(join(root, "workbench/tasks"));
  writeFileSync(join(root, "workbench/tasks/TSK-00.md"), "---\nstatus: Canceled\n---\n\n# TSK-0: Policy adoption\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "First retained choices\n\nWorkbench-Provisional: true");
  const first = git(root, "rev-parse", "HEAD");
  writeFileSync(
    join(root, firstPath),
    "---\nsummary: Revised choice.\n---\n\n# ADR-0: First decision\n\nRevised version.\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Second retained choice\n\nWorkbench-Provisional: true");
  writeFileSync(join(root, "workbench/tasks/TSK-00.md"), "---\nstatus: Canceled\n---\n\n# TSK-0: Later task title\n");
  const second = git(root, "rev-parse", "HEAD"),
    web = await fixtures.start(root),
    inventory = new ReviewInventory(root),
    page = parseDOM((await readWebPage(web, "/reviews")).html).window.document,
    firstUnit = page.querySelector(`[data-review-commit="${first}"]`),
    secondUnit = page.querySelector(`[data-review-commit="${second}"]`);
  expect(web.monitor.index?.select({}).pendingReviews).toBe(3);
  expect((await inventory.collect()).count).toBe(3);
  expect(page.querySelectorAll("[data-review-record]")).toHaveLength(3);
  expect(firstUnit?.querySelectorAll("[data-review-record]")).toHaveLength(2);
  expect(secondUnit?.querySelectorAll("[data-review-record]")).toHaveLength(1);
  expect(firstUnit?.querySelector(".panel-heading")?.textContent).toContain("demo:TSK-0: Policy adoption");
  expect(firstUnit?.querySelector(".panel-heading")?.textContent).not.toContain("Later task title");
  expect(firstUnit?.querySelector(".panel-heading a")).toBeNull();
  const links = [...page.querySelectorAll<HTMLAnchorElement>("[data-review-record] a[data-card-link]")];
  const destinations = links.map((link) => new URL(link.getAttribute("href") ?? "", web.url));
  expect(destinations.map((url) => [url.searchParams.get("commit"), url.searchParams.get("path")])).toEqual([
    [first, firstPath],
    [first, secondPath],
    [second, firstPath],
  ]);
  const firstURL = links[0]?.getAttribute("href");
  if (!firstURL) throw new Error("Missing first document review");
  const displayed = parseDOM((await readWebPage(web, firstURL)).html).window.document,
    confirm = displayed.querySelector<HTMLFormElement>("form[data-review]");
  if (!confirm) throw new Error("Missing document confirmation");
  expect(displayed.querySelector("main")?.textContent).toContain("First version.");
  expect(displayed.querySelector("main")?.textContent).not.toContain("Revised version.");
  expect(displayed.querySelector(".commit-review-context")?.textContent).toContain("demo:TSK-0: Policy adoption");
  const commitLink = displayed.querySelector(".commit-review-context a");
  expect(commitLink?.textContent).toBe(`Commit ${first.slice(0, 12)}`);
  const commitHref = commitLink?.getAttribute("href");
  if (!commitHref) throw new Error("Missing commit inspection link");
  expect(Object.fromEntries(new URL(commitHref, web.url).searchParams)).toMatchObject({
    commit: first,
    scope: "demo",
    view: "files",
  });
  const inspection = await readWebPage(web, commitHref);
  expect(inspection.response.status).toBe(200);
  const commitDocument = parseDOM(inspection.html).window.document;
  expect(commitDocument.querySelector(`[data-commit-file="${firstPath}"]`)).not.toBeNull();
  expect(commitDocument.querySelector(`[data-commit-file="${secondPath}"]`)).not.toBeNull();
  expect(commitDocument.querySelector("form[data-review]")).toBeNull();
  expect(
    [...displayed.querySelectorAll("summary")].some((element) => element.textContent.includes("changed files")),
  ).toBe(false);
  const values = Object.fromEntries(
    [...confirm.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((input) => [input.name, input.value]),
  );
  const confirmation = await postWebForm(web, confirm.getAttribute("action") ?? "", values);
  expect(confirmation.status).toBe(200);
  expect(confirmation.headers.get("server-timing")).toMatch(/action;dur=\d+\.\d+/);
  expect(confirmation.headers.get("server-timing")).toMatch(/workspace;dur=\d+\.\d+/);
  const updated = parseDOM((await readWebPage(web, "/reviews")).html).window.document;
  expect(updated.querySelectorAll("[data-review-record]")).toHaveLength(3);
  expect(committedReview(root, first).changes.find((change) => change.path === firstPath)?.approved).toBe(true);
  expect(committedReview(root, second).changes.find((change) => change.path === firstPath)?.approved).toBe(false);
  const support = updated.querySelector<HTMLAnchorElement>(
    `[data-review-commit="${first}"] [data-review-record="${firstPath}"] a[data-card-link]`,
  );
  expect(new URL(support?.getAttribute("href") ?? "", web.url).searchParams.get("path")).toBe(
    "workbench/decisions/ADR-00/evidence.txt",
  );
  expect((await inventory.collect()).count).toBe(3);
  const supportURL = support?.getAttribute("href");
  if (!supportURL) throw new Error("Missing supporting-file review");
  const supporting = parseDOM((await readWebPage(web, supportURL)).html).window.document,
    supportForm = supporting.querySelector<HTMLFormElement>("form[data-review]");
  if (!supportForm) throw new Error("Missing supporting-file confirmation");
  const supportValues = Object.fromEntries(
    [...supportForm.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((input) => [
      input.name,
      input.value,
    ]),
  );
  expect((await postWebForm(web, supportForm.getAttribute("action") ?? "", supportValues)).status).toBe(200);
  const remaining = parseDOM((await readWebPage(web, "/reviews")).html).window.document;
  expect(remaining.querySelectorAll("[data-review-record]")).toHaveLength(2);
  expect(remaining.querySelector(`[data-review-commit="${first}"] [data-review-record="${firstPath}"]`)).toBeNull();
  expect(web.monitor.index?.select({}).pendingReviews).toBe(2);
  expect((await inventory.collect()).count).toBe(2);
});

test("browser reviews immutable commit versions independently and advances through the selected unit", async () => {
  const root = fixtures.project(),
    path = "workbench/decisions/ADR-00.md";
  const commit = (body: string) => {
    writeFileSync(join(root, path), `---\nsummary: Scoped review.\n---\n\n# ADR-0: Files\n\n${body}\n`);
    git(root, "add", path);
    git(root, "commit", "-qm", `${body}\n\nWorkbench-Provisional: true`);
    return git(root, "rev-parse", "HEAD");
  };
  const first = commit("First retained choice."),
    second = commit("Second retained choice.");
  writeFileSync(join(root, path), "---\nsummary: Current work.\n---\n\n# ADR-0: Files\n\nUncommitted third choice.\n");
  const web = await fixtures.start(root);
  const queue = (await readWebPage(web, "/reviews")).html;
  expect(queue).toContain(first);
  expect(queue).toContain(second);
  const blob = writeReviewBlobs(root, [
    Buffer.from("---\nsummary: Branch policy.\n---\n\n# ADR-0: Files\n\nAnother branch's choice.\n"),
  ])[0];
  if (!blob) throw new Error("Missing branch document");
  const tree = updatedReviewTree(root, first, [{ path, entry: { mode: "100644", oid: blob } }]),
    other = git(root, "commit-tree", tree, "-p", first, "-m", "Other branch\n\nWorkbench-Provisional: true");
  git(root, "update-ref", "refs/heads/feature/another", other);
  await web.monitor.reconcile();
  expect(web.monitor.index?.snapshot.commitReviews.map((unit) => unit.revision)).toEqual([first, second]);
  const page = await readWebPage(web, `/history?commit=${first}`, "split"),
    doc = parseDOM(page.html).window.document;
  expect(page.response.status).toBe(200);
  expect(doc.querySelector("main")?.textContent).toContain("First retained choice.");
  expect(doc.querySelector("main")?.textContent).not.toContain("Uncommitted third choice.");
  const form = doc.querySelector<HTMLFormElement>("form[data-review]");
  if (!form) throw new Error("Commit confirmation unavailable");
  const fields = Object.fromEntries(
    [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((input) => [input.name, input.value]),
  );
  const approved = await postWebForm(web, form.getAttribute("action") ?? "", fields);
  expect(approved.status).toBe(200);
  expect(committedReview(root, first).pending).toBe(0);
  expect(committedReview(root, second).pending).toBe(1);
  const redirect = ((await approved.json()) as { redirect: string }).redirect;
  expect(redirect).toContain(second);
  expect(redirect).not.toContain("layout=");
  const next = parseDOM((await readWebPage(web, redirect)).html).window.document;
  expect(next.querySelector("main")?.textContent).toContain("Second retained choice.");
  const bytes = Buffer.from([0xff, 0xfe, 0x61]),
    unsupported = writeReviewBlobs(root, [bytes])[0];
  if (!unsupported) throw new Error("Missing binary document");
  const binaryTree = updatedReviewTree(root, second, [{ path, entry: { mode: "100644", oid: unsupported } }]),
    binaryCommit = git(
      root,
      "commit-tree",
      binaryTree,
      "-p",
      second,
      "-m",
      "Encoded document\n\nWorkbench-Provisional: true",
    );
  git(root, "update-ref", "refs/heads/feature/encoded", binaryCommit);
  const encoded = parseDOM((await readReconciledWebPage(web, `/history?commit=${binaryCommit}`)).html).window.document;
  expect(encoded.querySelector("main")?.textContent).toContain("download and inspect");
  const download = [...encoded.querySelectorAll<HTMLAnchorElement>("a")].find(
      (link) => link.textContent === "Download current file",
    ),
    previous = [...encoded.querySelectorAll<HTMLAnchorElement>("a")].find(
      (link) => link.textContent === "Download previous file",
    );
  const currentURL = download?.getAttribute("href"),
    previousURL = previous?.getAttribute("href");
  if (!currentURL || !previousURL) throw new Error("Both immutable downloads must remain available");
  const currentFile = await fetch(web.url + currentURL, { headers: { connection: "close" } });
  expect(currentFile.status).toBe(200);
  expect(Buffer.from(await currentFile.arrayBuffer())).toEqual(bytes);
  const oldFile = await fetch(web.url + previousURL, { headers: { connection: "close" } });
  expect(oldFile.status).toBe(200);
  expect(await oldFile.text()).toContain("Second retained choice.");
});

test("feature source inspection preserves literal Markdown and immutable supporting and unchanged files", async () => {
  const root = fixtures.project(),
    head = git(root, "rev-parse", "HEAD"),
    index = git(root, "write-tree"),
    path = "workbench/tasks/TSK-00.md",
    support = "workbench/tasks/TSK-00/notes.md",
    blobs = writeReviewBlobs(root, [
      Buffer.from(
        "---\nstatus: Planned\n---\n\n# TSK-0: Branch planning\n\nUse ADR-0 and [the notes](TSK-00/notes.md).\n",
      ),
      Buffer.from("# Branch notes\n\nPreserved supporting context.\n"),
    ]);
  const document = blobs[0],
    note = blobs[1];
  if (!document || !note) throw new Error("Missing branch fixture objects");
  const tree = updatedReviewTree(root, head, [
      { path, entry: { mode: "100644", oid: document } },
      { path: support, entry: { mode: "100644", oid: note } },
    ]),
    branch = git(root, "commit-tree", tree, "-p", head, "-m", "Feature history"),
    web = await fixtures.start(root);
  git(root, "update-ref", "refs/heads/feature/history", branch);
  const rendered = parseDOM(
      (await readReconciledWebPage(web, `/history?commit=${branch}&path=${encodeURIComponent(path)}`)).html,
    ).window.document,
    links = [...rendered.querySelectorAll<HTMLAnchorElement>(".commit-navigation a")];
  expect(rendered.querySelector("form[data-review]")).toBeNull();
  expect(rendered.querySelector(".document a")).toBeNull();
  expect(displayedSource(rendered, "after")).toContain("Use ADR-0 and [the notes](TSK-00/notes.md).");
  const policyURL = `/history?commit=${branch}&path=workbench%2Fdecisions%2FADR-00.md`,
    notesURL = links.find((link) => link.title === support)?.getAttribute("href");
  if (!notesURL) throw new Error("Missing supporting-file navigation");
  expect(notesURL).toContain(`commit=${branch}`);
  const policy = await readWebPage(web, policyURL + "&context=all"),
    linked = await readWebPage(web, notesURL),
    comparisons = parseDOM(linked.html).window.document,
    noteComparison = comparisons.getElementById(new URL(notesURL, web.url).hash.slice(1));
  expect(policy.response.status).toBe(200);
  expect(displayedSource(parseDOM(policy.html).window.document, "after")).toContain("Keep files authoritative");
  expect(linked.response.status).toBe(200);
  expect(comparisons.querySelectorAll("[data-commit-file]")).toHaveLength(2);
  expect(noteComparison?.getAttribute("data-commit-file")).toBe(support);
  if (!noteComparison) throw new Error("Missing supporting-file comparison");
  expect(displayedSource(noteComparison, "after")).toContain("Preserved supporting context.");
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(git(root, "write-tree")).toBe(index);
});

test("scoped commit reviews keep traversal, progress and confirmation within the selected subproject", async () => {
  const root = fixtures.project();
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n\n[[project]]\nid="api"\npath="api"\n',
  );
  mkdirSync(join(root, "api/workbench/decisions"), { recursive: true });
  mkdirSync(join(root, "api/src"));
  writeFileSync(join(root, "api/workbench/CHARTER.md"), "API project.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Add subproject");
  writeFileSync(join(root, "api/src/main.ts"), 'export const greeting = "Hello from the API";\n');
  const paths = [
    "api/workbench/decisions/ADR-00.md",
    "api/workbench/decisions/ADR-01.md",
    "workbench/decisions/ADR-00.md",
  ];
  for (const [index, path] of paths.entries())
    writeFileSync(
      join(root, path),
      `---\nsummary: Scoped choice.\n---\n\n# ADR-${String(index === 1 ? 1 : 0)}: Choice\n\nScoped policy.\n`,
    );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Mixed-scope policies\n\nWorkbench-Provisional: true");
  const commit = git(root, "rev-parse", "HEAD"),
    web = await fixtures.start(root);
  const fullQueue = parseDOM((await readWebPage(web, "/reviews?scope=demo")).html).window.document;
  expect(
    [...fullQueue.querySelectorAll("[data-review-record]")].map((item) => item.getAttribute("data-review-record")),
  ).toEqual([paths[2], paths[0], paths[1]]);
  const projectHistory = parseDOM((await readWebPage(web, `/history?scope=demo&commit=${commit}`)).html).window
    .document;
  expect(projectHistory.querySelector<HTMLInputElement>('input[name="path"]')?.value).toBe(paths[2]);
  const projectNext = projectHistory.querySelector('a[rel="next"]')?.getAttribute("href") ?? "";
  const projectReview = parseDOM((await readWebPage(web, projectNext)).html).window.document;
  expect(projectReview.querySelector<HTMLInputElement>('input[name="path"]')?.value).toBe(paths[0]);
  expect(breadcrumbLinks(projectReview)).toEqual([
    ["demo", "/?scope=demo"],
    ["Reviews", "/reviews?scope=demo"],
  ]);
  const queue = parseDOM((await readWebPage(web, "/reviews?scope=api")).html).window.document;
  expect(queue.querySelectorAll("[data-review-record]")).toHaveLength(2);
  const sourcePage = await readWebPage(web, `/history?scope=api&commit=${commit}&path=api%2Fsrc%2Fmain.ts`),
    sourceDocument = parseDOM(sourcePage.html).window.document;
  expect(sourcePage.response.status).toBe(200);
  expect(sourceDocument.querySelector("h1")?.textContent).toBe("Mixed-scope policies");
  expect(sourceDocument.querySelector("main")?.textContent).toContain("Hello from the API");
  const policyLink = [...sourceDocument.querySelectorAll<HTMLAnchorElement>(".commit-navigation a")]
    .find((link) => link.title === paths[0])
    ?.getAttribute("href");
  if (!policyLink) throw new Error("Missing policy comparison link");
  const filesURL = new URL(policyLink, web.url),
    filesPage = parseDOM((await readWebPage(web, policyLink, "split")).html).window.document;
  expect(Object.fromEntries(filesURL.searchParams)).toEqual({ commit, scope: "api", view: "files" });
  expect(filesPage.querySelectorAll("[data-commit-file]")).toHaveLength(4);
  expect(filesPage.getElementById(filesURL.hash.slice(1))?.getAttribute("data-commit-file")).toBe(paths[0]);
  expect(filesPage.querySelector(".file-diff-split")).not.toBeNull();
  expect(filesPage.querySelector("form[data-review]")).toBeNull();
  const unscopedSource = await readWebPage(web, `/history?commit=${commit}&path=api%2Fsrc%2Fmain.ts`);
  expect(unscopedSource.response.status).toBe(200);
  const nextLink = (path: string) => `/history?scope=api&commit=${commit}&path=${encodeURIComponent(path)}`;
  const page = parseDOM((await readWebPage(web, nextLink(paths[1] ?? ""))).html).window.document;
  expect(page.querySelector("main")?.textContent).toContain("File 2 of 2");
  const navigation = [
    ...page.querySelectorAll<HTMLAnchorElement>('.record-navigation a, .record-nav a, [aria-label*="review file"]'),
  ];
  expect(
    navigation.map((link) => new URL(link.getAttribute("href") ?? "", web.url).searchParams.get("path")),
  ).not.toContain(paths[2]);
  const form = page.querySelector<HTMLFormElement>("form[data-review]");
  if (!form) throw new Error("Missing scoped review");
  const values = Object.fromEntries(
    [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((input) => [input.name, input.value]),
  );
  const response = await postWebForm(web, form.getAttribute("action") ?? "", values);
  const redirect = ((await response.json()) as { redirect: string }).redirect;
  expect(redirect).toContain("scope=api");
  const following = parseDOM((await readWebPage(web, redirect)).html).window.document;
  expect(following.querySelector("main")?.textContent).toContain("File 1 of 1");
  expect(following.querySelector<HTMLInputElement>('input[name="path"]')?.value).not.toBe(paths[2]);
  expect(committedReview(root, commit).changes.find((change) => change.path === paths[2])?.approved).toBe(false);
});

function policyDelivery(root: string) {
  const path = "workbench/decisions/ADR-00.md";
  const policy = "---\nsummary: Policy.\n---\n\n# ADR-0: Files\n\n";
  mkdirSync(join(root, "workbench/tasks"), { recursive: true });
  const deliver = (id: string, word: string) => {
    writeFileSync(
      join(root, "workbench/tasks/TSK-0" + id + ".md"),
      "---\nstatus: Approved\n---\n\n# TSK-" + id + ": Change policy\n",
    );
    writeFileSync(join(root, path), policy + word + " language.\n");
    git(root, "add", ".");
    git(root, "commit", "-qm", "Deliver " + word + " policy\n\nWorkbench-Provisional: true");
    return git(root, "rev-parse", "HEAD");
  };
  return { deliver, path, policy };
}

test("confirming a working ADR skips its replaced commit and advances within the task", async () => {
  const root = fixtures.project();
  const taskPath = "workbench/tasks/TSK-01.md";
  const path = "workbench/decisions/ADR-00.md";
  mkdirSync(join(root, "workbench/tasks"), { recursive: true });
  const earlier = "workbench/tasks/TSK-00.md";
  writeFileSync(join(root, earlier), "---\nstatus: Approved\n---\n\n# TSK-0: Earlier task\n");
  git(root, "add", earlier);
  git(root, "commit", "-qm", "Earlier outcome\n\nWorkbench-Provisional: true");
  changeTaskQueue(root, { action: "add", references: ["demo:TSK-0"] });
  changeTaskQueue(root, { action: "start", reference: "demo:TSK-0" });
  changeTaskQueue(root, { action: "implemented", reference: "demo:TSK-0", detail: "Earlier outcome verified." });
  writeFileSync(join(root, taskPath), "---\nstatus: Approved\n---\n\n# TSK-1: Change policy\n");
  const policy = "---\nsummary: Policy.\n---\n\n# ADR-0: Files\n\n";
  writeFileSync(join(root, path), policy + "Committed language.\n");
  writeFileSync(
    join(root, "workbench/decisions/ADR-01.md"),
    "---\nsummary: Another policy.\n---\n\n# ADR-1: Earlier record\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Deliver policy\n\nWorkbench-Provisional: true");
  const commit = git(root, "rev-parse", "HEAD");
  writeFileSync(join(root, path), policy + "Working language.\n");
  changeTaskQueue(root, { action: "add", references: ["demo:TSK-1"] });
  changeTaskQueue(root, { action: "start", reference: "demo:TSK-1" });
  changeTaskQueue(root, { action: "implemented", reference: "demo:TSK-1", detail: "Verified." });
  const web = await fixtures.start(root);
  const read = async (href: string) => parseDOM((await readWebPage(web, href)).html).window.document;
  const href = (await read("/reviews?scope=demo"))
    .querySelector('a[data-card-link][href*="fromCommit="]')
    ?.getAttribute("href");
  if (!href) throw new Error("Missing paired decision");
  const pending = await read("/reviews");
  const rows = pending.querySelectorAll("a[data-card-link]");
  expect((await new ReviewInventory(root).collect()).count).toBe(web.monitor.index?.select({}).pendingReviews);
  expect(rows.length).toBeGreaterThan(0);
  expect(pending.querySelectorAll('a[data-card-link][href*="fromCommit="]')).toHaveLength(1);
  const working = await read(href);
  const form = working.querySelector<HTMLFormElement>("form[data-review]");
  if (!form) throw new Error("Missing working copy confirmation");
  const fields = Object.fromEntries(
    [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map(({ name, value }) => [name, value]),
  );
  expect(fields).not.toHaveProperty("review_commit");
  const ambiguous = await postWebForm(web, form.getAttribute("action") ?? "", { ...fields, review_commit: commit });
  expect(ambiguous.status).toBe(400);
  expect(reviewStatus(root, ReviewSource.Working).changes.find((file) => file.path === path)?.approved).toBe(false);
  const response = await postWebForm(web, form.getAttribute("action") ?? "", fields);
  expect(response.status, await response.clone().text()).toBe(200);
  const { redirect } = (await response.json()) as { redirect: string };
  const nextPath = "workbench/decisions/ADR-01.md";
  expect(Object.fromEntries(new URL(redirect, web.url).searchParams)).toMatchObject({ commit, path: nextPath });
  const next = await read(redirect);
  expect(next.querySelector("main")?.textContent).toContain("Earlier record");
  const queued = await read("/reviews?scope=demo");
  expect(queued.querySelector('[data-record-id="demo:ADR-0"]')).toBeNull();
  expect(queued.querySelector('[data-record-id="demo:ADR-1"]')).not.toBeNull();
  expect((await new ReviewInventory(root).collect()).count).toBe(web.monitor.index?.select({}).pendingReviews);
  // Hiding the older text from the human queue cannot grant approval to publish that commit.
  expect(committedReview(root, commit).pendingFiles.map((file) => file.path)).toContain(path);
  expect(reviewStatus(root, ReviewSource.Working).changes.find((change) => change.path === path)?.approved).toBe(true);

  writeFileSync(join(root, path), policy + "Further edits.\n");
  const reopened = parseDOM((await readReconciledWebPage(web, "/reviews?scope=demo")).html).window.document;
  const reopenedLink = reopened.querySelector('[data-record-id="demo:ADR-0"] a[data-card-link]');
  expect(reopenedLink?.getAttribute("href")).toBe(href);
  expect((await new ReviewInventory(root).collect()).count).toBe(web.monitor.index?.select({}).pendingReviews);
  // Restore exactly the confirmed text, then fold it into the provisional delivery.
  // Its old bytes still need a receipt; the amended tip must present only new changes.
  writeFileSync(join(root, path), policy + "Working language.\n");
  git(root, "add", path);
  git(root, "commit", "--amend", "--no-edit");
  const amended = git(root, "rev-parse", "HEAD");
  expect(amended).not.toBe(commit);
  const updated = parseDOM((await readReconciledWebPage(web, "/reviews?scope=demo")).html).window.document;
  expect(updated.querySelector('a[data-card-link][href*="fromCommit="]')).toBeNull();
  expect((await new ReviewInventory(root).collect()).count).toBe(web.monitor.index?.select({}).pendingReviews);
  const delivery = committedReview(root, amended);
  expect(delivery.changes.find((change) => change.path === path)?.after.split(":")[1]).toBe(
    git(root, "rev-parse", amended + ":" + path),
  );
  expect(delivery.pendingFiles.some((file) => file.path === nextPath)).toBe(true);
});

test("working ADR comparisons use the selected delivery even when a later commit changed the same file", async () => {
  const root = fixtures.project();
  const { deliver, path, policy } = policyDelivery(root);
  const keys = new Set<string | null | undefined>();
  const first = deliver("0", "Initial");
  const second = deliver("1", "Revised");
  writeFileSync(join(root, path), policy + "Working language.\n");
  const web = await fixtures.start(root);
  const read = async (href: string) => parseDOM((await readWebPage(web, href)).html).window.document;
  const queue = await read("/reviews?scope=demo");
  for (const [commit, oldWord] of [
    [first, "Initial"],
    [second, "Revised"],
  ] as const) {
    const href = queue.querySelector('a[data-card-link][href*="fromCommit=' + commit + '"]')?.getAttribute("href");
    if (!href) throw new Error("Missing paired decision for " + commit);
    const page = await read(href);
    const key = page.querySelector("[data-reading-content]")?.getAttribute("data-reading-content");
    expect(key).toBeTruthy();
    keys.add(key);
    expect(page.querySelector(".document-diff del")?.textContent).toContain(oldWord);
    expect(page.querySelector(".document-diff ins")?.textContent).toContain("Working");
    const sideBySide = parseDOM((await readWebPage(web, href, "split")).html).window.document;
    expect(sideBySide.querySelector(".document-diff")?.textContent).toContain(oldWord);
    expect(sideBySide.querySelector(".document-diff")?.textContent).toContain("Working");
    expect(sideBySide.querySelector('input[name="review_from_commit"]')?.getAttribute("value")).toBe(commit);
    expect(sideBySide.querySelector("[data-reading-content]")?.getAttribute("data-reading-content")).toBe(key);
  }
  expect(keys.size).toBe(2);

  // A working confirmation supersedes only the version it was edited from.
  const files = reviewStatus(root, ReviewSource.Working).changes.filter((file) => file.path === path);
  approveReviewFiles(root, files, false, ReviewSource.Working);
  const remaining = parseDOM((await readReconciledWebPage(web, "/reviews?scope=demo")).html).window.document;
  expect(remaining.querySelector('[data-review-commit="' + first + '"]')).not.toBeNull();
  expect(remaining.querySelector('[data-review-commit="' + second + '"]')).toBeNull();
  expect((await new ReviewInventory(root).collect()).count).toBe(web.monitor.index?.select({}).pendingReviews);

  const stale = await fetch(new URL("/records/demo:ADR-0/review?scope=demo&fromCommit=" + "0".repeat(40), web.url));
  expect(stale.status).toBe(409);
  expect(await stale.text()).toContain("Open Reviews");
});

test("a task decision opens its working copy with a reversible commit selection", async () => {
  const root = fixtures.project();
  const { deliver, path, policy } = policyDelivery(root);
  const commit = deliver("0", "Committed");
  writeFileSync(join(root, path), policy + "Working language.\n");
  const web = await fixtures.start(root);
  const read = async (href: string) => parseDOM((await readWebPage(web, href)).html).window.document;
  const before = await read("/reviews?scope=demo");
  const standalone = before.querySelectorAll('[data-record-id="demo:ADR-0"]');
  expect(standalone).toHaveLength(1);
  expect(standalone[0]?.closest("[data-review-commit]")?.getAttribute("data-review-commit")).toBe(commit);
  expect(standalone[0]?.querySelector("a[data-card-link]")?.getAttribute("href")).toContain("fromCommit=" + commit);
  changeTaskQueue(root, { action: "add", references: ["demo:TSK-0"] });
  changeTaskQueue(root, { action: "start", reference: "demo:TSK-0" });
  changeTaskQueue(root, { action: "implemented", reference: "demo:TSK-0", detail: "Verified." });
  const page = parseDOM((await readReconciledWebPage(web, "/reviews?scope=demo")).html).window.document;
  const cards = page.querySelectorAll('[data-record-id="demo:ADR-0"]');
  expect(cards).toHaveLength(1);
  expect(cards[0]?.textContent).toContain("Unstaged");
  const href = cards[0]?.querySelector("a[data-card-link]")?.getAttribute("href");
  if (!href) throw new Error("Missing ADR");
  const working = await read(href);
  const toggle = (page: Document) => page.querySelector<HTMLInputElement>('.panel-controls-end [role="switch"]');
  expect(toggle(working)?.checked).toBe(true);
  expect(working.querySelector(".document-diff ins")?.textContent).toContain("Working");
  expect(working.querySelector('[name="review_commit"]')).toBeNull();
  const history = toggle(working)?.dataset.workingCopy;
  if (!history) throw new Error("Missing committed version");
  const original = await read(history);
  expect(toggle(original)?.checked).toBe(false);
  expect(original.querySelector("main")?.textContent).toContain("Committed language.");
  expect(original.querySelector("main")?.textContent).not.toContain("Working language.");
  expect(original.querySelector<HTMLInputElement>('[name="review_commit"]')?.value).toBe(commit);
  expect(toggle(original)?.dataset.workingCopy).toBe(href);
  const form = working.querySelector<HTMLFormElement>("form[data-reading-form]");
  if (!form) throw new Error("Missing working review form");
  const fields = Object.fromEntries([...form.querySelectorAll("input")].map((field) => [field.name, field.value]));
  expect((await postWebForm(web, "/actions/document-review", { ...fields, operation: "start" })).status).toBe(200);
  expect(toggle(await read(href))?.disabled).toBe(true);
  expect(toggle(await read(history))?.disabled).toBe(false);
});

test("cross-scope reviews stay with the task across commits and return to the selected queue", async () => {
  const root = fixtures.project(),
    taskPath = "app/workbench/tasks/TSK-01.md",
    adrPath = "workbench/decisions/ADR-00.md",
    appPath = "app/workbench/decisions/ADR-00.md",
    nextPath = "app/workbench/decisions/ADR-01.md";
  mkdirSync(join(root, "app/workbench/tasks"), { recursive: true });
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n[[project]]\nid="app"\npath="app"\n',
  );
  const earlierTask = "app/workbench/tasks/TSK-00.md";
  writeFileSync(join(root, earlierTask), "---\nstatus: Approved\n---\n\n# TSK-0: Earlier outcome\n");
  const charterPath = "app/workbench/CHARTER.md";
  writeFileSync(join(root, charterPath), "# Charter\n\nApplication intent.\n");
  git(root, "add", "workbench/projects.toml", earlierTask, charterPath);
  git(root, "commit", "-qm", "Deliver earlier outcome");
  mkdirSync(join(root, "app/workbench/decisions"));
  writeFileSync(join(root, appPath), "---\nsummary: Application policy.\n---\n\n# ADR-0: API\n\nApplication policy.\n");
  writeFileSync(join(root, taskPath), "---\nstatus: Approved\n---\n\n# TSK-1: Shared policy change\n");
  writeFileSync(
    join(root, adrPath),
    "---\nsummary: Changed shared policy.\n---\n\n# ADR-0: Files\n\nA changed shared policy.\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Deliver shared policy\n\nWorkbench-Provisional: true");
  const first = git(root, "rev-parse", "HEAD");
  writeFileSync(
    join(root, nextPath),
    "---\nsummary: Related application policy.\n---\n\n# ADR-1: Outcome\n\nRelated application policy.\n",
  );
  writeFileSync(join(root, taskPath), readFileSync(join(root, taskPath), "utf8") + "\nDeliver application policy.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Deliver application policy\n\nWorkbench-Provisional: true");
  const second = git(root, "rev-parse", "HEAD");
  changeTaskQueue(root, { action: "add", references: ["app:TSK-0", "app:TSK-1"] });
  changeTaskQueue(root, { action: "start", reference: "app:TSK-0" });
  changeTaskQueue(root, { action: "implemented", reference: "app:TSK-0", detail: "Earlier outcome verified." });
  changeTaskQueue(root, { action: "start", reference: "app:TSK-1" });
  changeTaskQueue(root, { action: "implemented", reference: "app:TSK-1", detail: "Shared policy verified." });
  writeFileSync(
    join(root, "workbench/decisions/ADR-01.md"),
    "---\nsummary: A root-only review.\n---\n\n# ADR-1: Root-only review\n",
  );
  const web = await fixtures.start(root),
    page = parseDOM((await readWebPage(web, "/reviews?scope=app")).html).window.document;
  const group = page.querySelector('[data-task-group="task:app:TSK-1"]');
  expect(
    [...(group?.querySelectorAll(":scope > [data-task-group-items] > [data-task-node] > [data-record-id]") ?? [])].map(
      (item) => item.getAttribute("data-record-id"),
    ),
  ).toEqual(["demo:ADR-0", "app:ADR-0", "app:ADR-1", "app:TSK-1"]);
  const project = parseDOM((await readWebPage(web, "/reviews?scope=demo")).html).window.document;
  const sections = [...project.querySelectorAll("[data-review-source]")];
  expect(sections.map((section) => section.getAttribute("data-review-source"))).toEqual([
    "project:demo",
    "project:app",
  ]);
  expect(sections[0]?.querySelector('[data-record-id="demo:ADR-1"]')).not.toBeNull();
  expect(sections[1]?.querySelector('[data-task-group="task:app:TSK-1"]')).not.toBeNull();
  expect(
    [...page.querySelectorAll("[data-review-source]")].map((section) => section.getAttribute("data-review-source")),
  ).toEqual(["project:app"]);
  expect(project.querySelectorAll(`[data-review-record="${adrPath}"]`)).toHaveLength(1);
  expect(
    project
      .querySelector(`[data-review-record="${adrPath}"]`)
      ?.closest("[data-task-group]")
      ?.getAttribute("data-task-group"),
  ).toBe("task:app:TSK-1");
  const badge = project.querySelector('[data-source-review-count="app"]');
  expect(badge?.getAttribute("aria-label")).toBe("2 pending reviews in demo/app");
  expect(badge?.getAttribute("href")).toBe("/reviews?scope=app");
  const earlier = parseDOM((await readWebPage(web, "/reviews?scope=app&phase=reviews&before=app%3ATSK-1")).html).window
    .document;
  const earlierGroup = earlier.querySelector('[data-task-group="task:app:TSK-1"]');
  expect(earlierGroup?.querySelector(".panel-heading h3")?.textContent).toContain("Shared policy change");
  expect(earlierGroup?.querySelector('[data-record-id="demo:ADR-0"]')).not.toBeNull();
  const read = async (href: string) => parseDOM((await readWebPage(web, href)).html).window.document;
  const step = (current: Document, direction: "next" | "prev") => {
    const href = current.querySelector<HTMLAnchorElement>(`a[rel="${direction}"]`)?.getAttribute("href");
    if (!href) throw new Error(`Missing ${direction} review`);
    return href;
  };
  const earlierOutcome = page.querySelector('[data-record-id="app:TSK-0"] a[data-card-link]')?.getAttribute("href");
  if (!earlierOutcome) throw new Error("Missing first outcome link");
  const firstFile = step(await read(earlierOutcome), "next");
  expect(Object.fromEntries(new URL(firstFile, web.url).searchParams)).toMatchObject({
    task: "app:TSK-1",
    commit: first,
    path: adrPath,
    scope: "app",
  });
  const shared = await read(firstFile);
  expect(shared.querySelector(".page-heading h1")?.textContent).toBe("demo:ADR-0: Files");
  const inspected = shared.querySelector(".commit-review-context a")?.getAttribute("href");
  if (!inspected) throw new Error("Missing task commit inspection link");
  const inspectionURL = new URL(inspected, web.url);
  expect(inspectionURL.pathname).toBe("/records/app:TSK-1/history");
  expect(Object.fromEntries(inspectionURL.searchParams)).toEqual({
    commit: first,
    tip: first,
    scope: "app",
    workflow: "1",
  });
  const inspection = parseDOM((await readWebPage(web, inspected, "split")).html).window.document;
  expect(inspection.querySelector(".page-heading h1")?.textContent).toBe("Deliver shared policy");
  expect(inspection.querySelector(`[data-commit-file="${adrPath}"] .file-diff-split`)).not.toBeNull();
  expect(inspection.querySelector(`[data-commit-file="${appPath}"]`)).not.toBeNull();
  expect(inspection.querySelector("form[data-review]")).toBeNull();
  const backToEarlier = new URL(step(shared, "prev"), web.url);
  expect(backToEarlier.pathname).toBe("/records/app:TSK-0");
  expect(Object.fromEntries(backToEarlier.searchParams)).toEqual({ workflow: "1", scope: "app" });
  const appPolicy = step(shared, "next");
  expect(new URL(appPolicy, web.url).searchParams.get("path")).toBe(appPath);
  const appDocument = await read(appPolicy);
  expect(appDocument.querySelector(".page-heading h1")?.textContent).toBe("app:ADR-0: API");
  const nextPolicy = step(appDocument, "next");
  expect(new URL(nextPolicy, web.url).searchParams.get("path")).toBe(nextPath);
  const taskOutcome = step(await read(nextPolicy), "next");
  expect(new URL(taskOutcome, web.url).pathname).toBe("/records/app:TSK-1");
  expect(step(await read(taskOutcome), "prev")).toBe(nextPolicy);
  const link = group?.querySelector<HTMLAnchorElement>(
    '[data-review-record="workbench/decisions/ADR-00.md"] a[data-card-link]',
  );
  expect(link).toBeDefined();
  const href = link?.getAttribute("href") ?? "";
  const query = new URL(href, web.url).searchParams;
  expect(Object.fromEntries(query)).toEqual({ scope: "app", task: "app:TSK-1", commit: first, path: adrPath });
  const review = await readWebPage(web, href);
  expect(review.response.status).toBe(200);
  const document = parseDOM(review.html).window.document;
  expect(document.querySelector("main")?.textContent).toContain("A changed shared policy.");
  expect(breadcrumbLinks(document)).toEqual([
    ["demo", "/?scope=demo"],
    ["app", "/?scope=app"],
    ["Reviews", "/reviews?scope=app"],
    ["TSK-1: Shared policy change", "/records/app:TSK-1?workflow=1&scope=app"],
  ]);
  const commitContext = document.querySelector(".commit-review-context");
  expect(commitContext?.textContent).toContain("Deliver shared policy");
  expect(commitContext?.textContent).not.toContain("Shared policy change");
  expect(commitContext?.textContent).toContain("File 1 of 3");
  expect(commitContext?.textContent).toContain(first.slice(0, 12));
  expect(document.querySelector('nav[aria-label="Breadcrumb"]')?.textContent).not.toContain(first.slice(0, 8));
  const next = document.querySelector('a[rel="next"]')?.getAttribute("href");
  if (!next) throw new Error("Missing next task review");
  expect(Object.fromEntries(new URL(next, web.url).searchParams)).toMatchObject({
    scope: "app",
    task: "app:TSK-1",
    commit: first,
    path: appPath,
  });
  const submitReview = (reviewed: Document) => {
    const form = reviewed.querySelector("form[data-review]");
    if (!form) throw new Error("Missing scoped confirmation");
    const values = Object.fromEntries(
      [...form.querySelectorAll<HTMLInputElement>('input[type="hidden"]')].map((input) => [input.name, input.value]),
    );
    return postWebForm(web, form.getAttribute("action") ?? "", values);
  };
  const redirectAfter = async (response: Response) => {
    expect(response.status, await response.clone().text()).toBe(200);
    return ((await response.json()) as { redirect: string }).redirect;
  };
  const confirm = async (pageURL: string) => redirectAfter(await submitReview(await read(pageURL)));
  const replaced = (tree: string, parent: string) =>
    git(root, "commit-tree", tree, "-p", parent, "-m", "Retained delivery\n\nWorkbench-Provisional: true");
  const base = git(root, "rev-parse", `${first}^`);
  const rewrittenBase = git(root, "commit-tree", `${base}^{tree}`, "-p", `${base}^`, "-m", "Finalized earlier outcome");
  const rewrittenFirst = replaced(`${first}^{tree}`, rewrittenBase);
  const rewrittenSecond = replaced(`${second}^{tree}`, rewrittenFirst);
  git(root, "update-ref", "HEAD", rewrittenSecond, second);
  await web.monitor.reconcileAfterChange();
  const redirected = await redirectAfter(await submitReview(document));
  expect(Object.fromEntries(new URL(redirected, web.url).searchParams)).toMatchObject({
    commit: rewrittenFirst,
    path: appPath,
    scope: "app",
  });
  expect(committedReview(root, rewrittenFirst).changes.find((change) => change.path === adrPath)?.approved).toBe(true);
  const oldPolicy = await read(redirected);
  const newParagraph = "Verify each deployed policy.";
  const contents = readFileSync(join(root, appPath), "utf8") + `\n${newParagraph}\n`;
  const [blob] = writeReviewBlobs(root, [Buffer.from(contents)]);
  if (!blob) throw new Error("Missing revised policy blob");
  const edit = { path: appPath, entry: { mode: "100644", oid: blob } };
  const revisedFirst = replaced(updatedReviewTree(root, rewrittenFirst, [edit]), rewrittenBase);
  const revisedSecond = replaced(updatedReviewTree(root, rewrittenSecond, [edit]), revisedFirst);
  git(root, "update-ref", "HEAD", revisedSecond, rewrittenSecond);
  writeFileSync(join(root, appPath), contents);
  git(root, "add", appPath);
  changeTaskQueue(root, { action: "implemented", reference: "app:TSK-1", detail: "Revised policy verified." });
  await web.monitor.reconcileAfterChange();
  const remainingPolicy = await redirectAfter(await submitReview(oldPolicy));
  expect(Object.fromEntries(new URL(remainingPolicy, web.url).searchParams)).toMatchObject({
    commit: revisedFirst,
    path: appPath,
    scope: "app",
  });
  expect(committedReview(root, revisedFirst).changes.find((change) => change.path === appPath)?.approved).toBe(false);
  const difference = await read(remainingPolicy);
  expect([...difference.querySelectorAll(".document-diff ins")].map((change) => change.textContent)).toEqual([
    newParagraph,
  ]);
  const last = await confirm(remainingPolicy);
  expect(Object.fromEntries(new URL(last, web.url).searchParams)).toMatchObject({
    commit: revisedSecond,
    path: nextPath,
  });
  const finalDocument = last;
  const outcomeLink = step(await read(finalDocument), "next");
  expect(await confirm(finalDocument)).toBe(outcomeLink);
  expect(Object.fromEntries(new URL(outcomeLink, web.url).searchParams)).toEqual({
    workflow: "1",
    scope: "app",
  });
  expect((await readWebPage(web, href)).response.status).toBe(404);
  const remaining = parseDOM((await readWebPage(web, "/reviews?scope=demo")).html).window.document;
  expect(remaining.querySelector(`[data-review-record="${adrPath}"]`)).toBeNull();
  expect(remaining.querySelector('[data-task-group="task:app:TSK-1"] [data-record-id="app:TSK-1"]')).not.toBeNull();
});

test("inline task commits list every file with budgeted initial previews and batched small diffs", async () => {
  const root = fixtures.project(),
    taskPath = "workbench/tasks/TSK-00.md";
  mkdirSync(join(root, "workbench/tasks"));
  writeFileSync(join(root, taskPath), "---\nstatus: Approved\n---\n\n# TSK-0: Inspect delivery\n");
  writeFileSync(join(root, "a.ts"), 'const value = "before";\n');
  git(root, "add", ".");
  git(root, "commit", "-qm", "Start delivery");
  writeFileSync(join(root, "a.ts"), 'const value = "<script>after()</script>";\n');
  writeFileSync(join(root, "b.md"), "# Notes\n\nReadable **formatting**.\n");
  writeFileSync(join(root, "c.bin"), Buffer.from([0, 1, 2]));
  writeFileSync(join(root, "d.txt"), "x".repeat(filePreviewByteLimit + 1));
  for (let index = 0; index < 51; index++)
    writeFileSync(join(root, `e-${String(index).padStart(3, "0")}.py`), `value = ${String(index)}\n`);
  writeFileSync(
    join(root, taskPath),
    readFileSync(join(root, taskPath), "utf8") + "\n## Implementation account\n\nDelivered the comparisons.\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Inspect delivery\n\nExplain the changed files.\n\nWorkbench-Provisional: true");
  const revision = git(root, "rev-parse", "HEAD"),
    web = await fixtures.start(root);
  const base = `/records/demo:TSK-0/history?commit=${revision}`;
  const first = await readWebPage(web, base),
    document = parseDOM(first.html).window.document;
  expect(document.querySelectorAll("[data-commit-file]")).toHaveLength(56);
  expect(document.querySelector("[data-commit-more]")).toBeNull();
  expect(document.querySelector("[data-commit-file] script")).toBeNull();
  expect(document.querySelector("[data-commit-file] form[data-review]")).toBeNull();
  expect(document.querySelector('[data-commit-file="a.ts"] .hljs-keyword')).not.toBeNull();
  expect(document.querySelector('[data-commit-file="a.ts"] .diff-added')?.textContent).toContain("after()");
  expect(document.querySelector('[data-commit-file="b.md"] strong')).toBeNull();
  expect(document.querySelector('[data-commit-file="b.md"]')?.textContent).toContain("**formatting**");
  expect(document.querySelector('[data-commit-file="c.bin"]')?.textContent).toContain("Binary file");
  expect(document.querySelector('[data-commit-file="d.txt"] [data-file-diff-auto]')).toBeNull();
  const initiallyLoaded = document.querySelector('[data-commit-file="e-011.py"]');
  expect(initiallyLoaded && displayedSource(initiallyLoaded, "after")).toBe("value = 11\n");
  expect(document.querySelector('[data-commit-file="e-050.py"] [data-file-diff-auto]')).not.toBeNull();
  const continuation = document.getElementById("commit-file-list")?.dataset.fileDiffBatch;
  if (!continuation) throw new Error("The last small files need a continuation");
  const batchPage = await readWebPage(web, continuation);
  expect(batchPage.response.status).toBe(200);
  const batch = parseDOM(batchPage.html).window.document.querySelector(`[data-file-diff-result="${revision}"]`);
  if (!batch) throw new Error("Missing diff batch");
  const lastFile = batch.querySelector('[data-file-path="e-050.py"]');
  expect(lastFile && displayedSource(lastFile, "after")).toBe("value = 50\n");
  expect(batch.querySelectorAll("[data-file-path]").length).toBeGreaterThan(1);
  expect(batch.querySelector('[data-file-path="d.txt"]')).toBeNull();
  expect(batch.getAttribute("data-file-diff-batch")).toBeNull();
  const fullLink = document
    .querySelector<HTMLAnchorElement>('[data-commit-file="d.txt"] [data-file-diff-link]')
    ?.getAttribute("href");
  if (!fullLink) throw new Error("Large file must remain explicitly loadable");
  const large = parseDOM((await readWebPage(web, fullLink)).html).window.document;
  expect(displayedSource(large, "after")).toBe("x".repeat(filePreviewByteLimit + 1));
  const split = parseDOM((await readWebPage(web, base, "split")).html).window.document;
  expect(split.querySelectorAll("[data-commit-file]")).toHaveLength(56);
  expect(displayedSource(split.querySelector('[data-commit-file="a.ts"]') ?? split, "before")).toBe(
    'const value = "before";\n',
  );
  expect(displayedSource(split.querySelector('[data-commit-file="a.ts"]') ?? split, "after")).toBe(
    'const value = "<script>after()</script>";\n',
  );
});

test("Markdown commit inspection expands literal context while record acknowledgment retains the whole formatted document", async () => {
  const root = fixtures.project(),
    path = "workbench/decisions/ADR-00.md",
    task = "workbench/tasks/TSK-00.md";
  mkdirSync(join(root, "workbench/tasks"));
  writeFileSync(join(root, task), "---\nstatus: Approved\n---\n\n# TSK-0: Inspect policy\n");
  const before =
    "---\nsummary: Review context.\n---\n\n# ADR-0: Context\n\n" +
    Array.from({ length: 80 }, (_, i) => `Paragraph ${String(i + 1)} **remains** available.\n\n`).join("");
  writeFileSync(join(root, path), before);
  git(root, "add", ".");
  git(root, "commit", "-qm", "Establish review context");
  const after = before.replace("Paragraph 40 **remains**", "Paragraph 40 **changes**");
  writeFileSync(join(root, path), after);
  writeFileSync(
    join(root, task),
    readFileSync(join(root, task), "utf8") + "\n## Implementation account\n\nUpdated the policy.\n",
  );
  git(root, "add", ".");
  git(root, "commit", "-qm", "Update policy\n\nWorkbench-Provisional: true");
  const revision = git(root, "rev-parse", "HEAD"),
    web = await fixtures.start(root),
    base = `/records/demo:TSK-0/history?commit=${revision}&path=${encodeURIComponent(path)}`,
    inspection = parseDOM((await readWebPage(web, base)).html).window.document;
  expect(inspection.querySelector("form[data-review]")).toBeNull();
  expect(inspection.querySelector(".document-diff")).toBeNull();
  expect(displayedSource(inspection, "after")).toContain("Paragraph 40 **changes**");
  expect(displayedSource(inspection, "after")).not.toContain("Paragraph 1 ");
  const expand = inspection
    .querySelector<HTMLAnchorElement>('[aria-label="Show more lines above"]')
    ?.getAttribute("href");
  if (!expand) throw new Error("Missing context expansion");
  const expanded = parseDOM((await readWebPage(web, expand)).html).window.document;
  expect(displayedSource(expanded, "after").length).toBeGreaterThan(displayedSource(inspection, "after").length);
  const full = parseDOM((await readWebPage(web, base + "&context=all")).html).window.document;
  expect(displayedSource(full, "before")).toBe(before);
  expect(displayedSource(full, "after")).toBe(after);
  expect((await readWebPage(web, base + "&context=bad")).response.status).toBe(400);
  const review = parseDOM((await readWebPage(web, `/history?commit=${revision}&path=${encodeURIComponent(path)}`)).html)
    .window.document;
  expect(review.querySelector("main h1")?.textContent).toBe("demo:ADR-0: Context");
  expect(review.querySelector(".document-diff")?.textContent).toContain("Paragraph 1 ");
  expect(review.querySelector(".document-diff")?.textContent).not.toContain("ADR-0: Context");
  expect(review.querySelector("form[data-review]")).not.toBeNull();
  expect(committedReview(root, revision).changes.find((change) => change.path === path)?.approved).toBe(false);
  const split = parseDOM(
    (await readWebPage(web, `/history?commit=${revision}&path=${encodeURIComponent(path)}`, "split")).html,
  ).window.document;
  expect(split.querySelector("main h1")?.textContent).toBe("demo:ADR-0: Context");
  expect(split.querySelector(".document-diff.split")?.textContent).toContain("Paragraph 1 ");
  expect(split.querySelector(".document-diff.split")?.textContent).not.toContain("ADR-0: Context");
});

test("historical task inspection retains removed metadata without changing the current task", async () => {
  const root = fixtures.project(),
    path = "workbench/tasks/TSK-00.md";
  mkdirSync(join(root, "workbench/tasks"), { recursive: true });
  const current = "---\nstatus: Approved\n---\n\n# TSK-0: Deliver the project\n";
  writeFileSync(
    join(root, path),
    current.replace("status: Approved", "status: Approved\nreview_records: [demo:ADR-0]"),
  );
  git(root, "add", path);
  git(root, "commit", "-qm", "Deliver the original task");
  const commit = git(root, "rev-parse", "HEAD");
  writeFileSync(join(root, path), current);
  git(root, "add", path);
  git(root, "commit", "-qm", "Adopt the current schema");
  const web = await fixtures.start(root);
  const page = await readWebPage(web, "/history?commit=" + commit + "&path=" + encodeURIComponent(path));
  expect(page.response.status).toBe(200);
  const text = parseDOM(page.html).window.document.querySelector("main")?.textContent;
  expect(text).toContain("demo:ADR-0");
  expect(text).toMatch(/review.records/i);
  expect(readFileSync(join(root, path), "utf8")).toBe(current);
});
