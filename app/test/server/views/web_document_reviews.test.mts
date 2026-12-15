import { checkoutStateId, ensureCheckoutStateId } from "../../../src/core/projects/project-registry.ts";
import { ReadingReviews, agentInstruction } from "../../../src/server/review/reading-reviews.ts";
import { initRefFormat } from "../../fixtures/ref-recovery.mts";
import { visitComments } from "../../../src/cli/review-comments.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { expect, test } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  DocumentReviewStore,
  commentListVersion,
  documentReviewKey,
  readingVersion,
  reviewHash,
} from "../../../src/core/review/document-reviews.ts";
import { hiddenValue, postWebForm, readReconciledWebPage, readWebPage, webServers } from "../../fixtures/web.mjs";
import { parseDOM } from "../../fixtures/dom.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { planIdentity } from "../../../src/core/tasks/planning/plan-model.ts";
import { savePlanDraft } from "../../../src/core/tasks/planning/planning-operations.ts";
import { changeApprovalRequest } from "../../../src/core/tasks/task-service.ts";
import { renamePlan } from "../../../src/core/tasks/planning/plan-rename.ts";
import { readPlan } from "../../../src/core/tasks/planning/planning-store.ts";

function openCommentIds(
  root: string,
  store: DocumentReviewStore,
  all: import("../../../src/core/review/review-workflow.ts").CommentSelection,
) {
  const ids: string[] = [];
  visitComments(root, store, { all }, (review) => ids.push(review.id));
  return ids;
}
const fixture = webServers();
const adr = "/records/demo:ADR-0/review?scope=demo";
const action = "/actions/document-review";

test("copied instructions use a review ID or describe the live selection", () => {
  const root = fixture.project();
  mkdirSync(join(root, "bin"), { recursive: true });
  writeFileSync(join(root, "bin/workbench.mjs"), "");
  const checkout = ensureCheckoutStateId(root);
  expect(agentInstruction("first", root)).toBe(
    `Read my comments with \`workbench review comments first\`, reply in chat, then run \`workbench review addressed first\`.`,
  );
  expect(agentInstruction({ project: "child" }, root)).toBe(
    `Read all comments from Plans and Reviews with \`workbench review comments --all --checkout ${checkout} --project child\`, reply in chat for each review, and run \`workbench review addressed REVIEW-ID\` for each one you resolve. Tell me which reviews remain open and why.`,
  );
  const distribution = process.env.WORKBENCH_DISTRIBUTION_ROOT;
  process.env.WORKBENCH_DISTRIBUTION_ROOT = root;
  try {
    expect(agentInstruction("first", root)).toContain(
      "Read my comments with `./bin/workbench review comments first`, reply in chat, then run `./bin/workbench review addressed first`",
    );
  } finally {
    if (distribution === undefined) delete process.env.WORKBENCH_DISTRIBUTION_ROOT;
    else process.env.WORKBENCH_DISTRIBUTION_ROOT = distribution;
  }
});

function reviewFields(html: string, document = parseDOM(html).window.document) {
  const form = document.querySelector<HTMLFormElement>("[data-reading-form]");
  expect(form, /<main[\s\S]*?<\/main>/.exec(html)?.at(0)?.slice(0, 1500) ?? html.slice(0, 600)).not.toBeNull();
  const fields = Object.fromEntries(
    [...(form?.querySelectorAll("input") ?? [])].map((input) => [input.name, input.value]),
  );
  return fields;
}

test("a stale draft saves the presented version and survives a listener restart", async () => {
  const root = fixture.project();
  let web = await fixture.start(root);
  const path = join(root, "workbench/decisions/ADR-00.md");
  const write = (word: string) => {
    writeFileSync(
      path,
      "---\nsummary: Keep files authoritative.\n---\n\n# ADR-0: Files\n\nKeep the " + word + " version.\n",
    );
  };
  write("first");
  let page = await readReconciledWebPage(web, adr);
  expect(page.response.status, page.html).toBe(200);
  const start = await postWebForm(web, action, { ...reviewFields(page.html), operation: "start" });
  expect(start.status).toBe(200);
  page = await readWebPage(web, adr);
  const active = parseDOM(page.html).window.document;
  const fields = reviewFields(page.html, active);
  const id = required(fields.draft, "Missing draft ID");
  expect(await start.json()).toMatchObject({ mode: { id, version: fields.version } });
  expect(active.querySelector("[hidden] form[data-review]")).not.toBeNull();
  const posted = {
    ...fields,
    operation: "add-passage",
    passage_comment: "Explain the first version.",
    passage: JSON.stringify({ quote: "Keep the first version.", side: "after", occurrence: 1 }),
  };
  expect((await postWebForm(web, action, posted)).status).toBe(200);
  expect((await postWebForm(web, action, { ...fields, operation: "clear" })).status).toBe(409);
  expect((await postWebForm(web, action, { ...fields, operation: "submit" })).status).toBe(409);
  const afterComment = await readWebPage(web, adr);
  const commented = parseDOM(afterComment.html).window.document;
  const commentId = required(
    commented.querySelector<HTMLButtonElement>("button[name=remove_comment]")?.value,
    "Missing comment ID",
  );
  expect((await postWebForm(web, action, { ...fields, remove_comment: commentId })).status).toBe(409);
  const edited = { edit_comment: commentId, edited_comment: "Explain the original first version." };
  expect((await postWebForm(web, action, { ...fields, ...edited })).status).toBe(409);
  const added = reviewFields(afterComment.html, commented);
  expect((await postWebForm(web, action, { ...added, ...edited })).status).toBe(200);
  const secondADR = "/records/demo:ADR-1/review";
  writeFileSync(join(root, "workbench/decisions/ADR-01.md"), "---\nsummary: Another policy.\n---\n\n# ADR-1: Policy\n");
  const second = await readReconciledWebPage(web, secondADR);
  expect((await postWebForm(web, action, { ...reviewFields(second.html), operation: "start" })).status).toBe(200);
  write("second");
  await web.close();
  web = await fixture.start(root);
  page = await readReconciledWebPage(web, adr);
  expect(page.html).toContain("This draft covers an earlier presentation.");
  expect(page.html).toContain("Explain the original first version.");
  const submit = { ...reviewFields(page.html), operation: "submit" };
  const result = await postWebForm(web, action, submit);
  expect(result.status, await result.clone().text()).toBe(200);
  const first: unknown = await result.json();
  expect(first).toEqual({
    kind: "submitted",
    instruction: agentInstruction(id, root),
    redirect: "/reviews?scope=demo",
  });
  expect(await (await postWebForm(web, action, submit)).json()).toEqual(first);
  expect((await postWebForm(web, action, { ...submit, comment: "An edit from a second tab" })).status).toBe(409);
  expect((await postWebForm(web, action, { ...submit, comments_version: commentListVersion([]) })).status).toBe(409);
  const store = new DocumentReviewStore(root);
  expect(store.open().map(({ id }) => id)).toEqual([id]);
  const visible = parseDOM((await readWebPage(web, adr)).html).window.document;
  expect(visible.querySelector(".document-diff del")?.textContent).toBe("first");
  expect(visible.querySelector(".document-diff ins")?.textContent).toBe("second");
  expect(visible.querySelector("form[data-review]")?.textContent).toContain("Confirm changes");
  const secondDraft = reviewFields((await readWebPage(web, secondADR)).html);
  expect(secondDraft.draft).toBeTruthy();
  const clear = await postWebForm(web, action, { ...secondDraft, operation: "clear" });
  expect(clear.status).toBe(200);
  expect(await clear.json()).toMatchObject({ mode: null });
  expect(store.open()).toHaveLength(1);
  const list = (await readWebPage(web, "/reviews?scope=demo")).html;
  expect(list).toContain("Awaiting agent");
  expect(list).toContain("Copy all instructions");
  expect(list).toContain(id);
  expect(list).toContain("Open review");
  const inspect = { csrf: hiddenValue(list, "csrf"), draft: id, operation: "inspect" };
  const opened = await postWebForm(web, action, inspect);
  const inspection: unknown = await opened.json();
  expect(inspection).toMatchObject({ kind: "inspect" });
  expect(JSON.stringify(inspection)).toContain(edited.edited_comment);
  const revise = { ...inspect, operation: "revise", note: "Please explain <this> instead." };
  const saved = await postWebForm(web, action, revise);
  const [revision] = store.open();
  if (!revision) throw new Error("Missing revised review");
  expect(revision.id).not.toBe(id);
  expect(await saved.json()).toEqual({
    kind: "submitted",
    instruction: agentInstruction(revision.id, root),
    redirect: "/reviews?scope=demo",
  });
  expect(revision.comments).toEqual([{ ...store.get(id).comments[0], text: revise.note }]);
  expect((await postWebForm(web, action, revise)).status).toBe(409);
  store.close(id);
  expect(store.open()).toEqual([revision]);
  store.close(revision.id);
  await web.close();
  web = await fixture.start(root);
  const replay = { ...submit, csrf: hiddenValue((await readWebPage(web, adr)).html, "csrf") };
  expect(await (await postWebForm(web, action, replay)).json()).toEqual(first);
  expect((await postWebForm(web, action, { ...replay, comment: "Unsaved" })).status).toBe(409);
  expect((await readWebPage(web, "/reviews")).html).not.toContain("Copy all instructions");
  expect(store.get(id).comments).toEqual([
    expect.objectContaining({
      text: edited.edited_comment,
      passage: { quote: "Keep the first version.", side: "after", occurrence: 1 },
    }),
  ]);
}, 20_000);

test("a new ADR compares against the last version read before its first commit", async () => {
  const root = fixture.project();
  const path = join(root, "workbench/decisions/ADR-01.md");
  const url = "/records/demo:ADR-1/review?scope=demo";
  const contents = (word: string) =>
    `---\nsummary: File policy.\n---\n\n# ADR-1: Files\n\nKeep ${word} files authoritative.\n`;
  writeFileSync(path, contents("Markdown"));
  const web = await fixture.start(root);
  let page = await readWebPage(web, url);
  expect((await postWebForm(web, action, { ...reviewFields(page.html), operation: "start" })).status).toBe(200);
  page = await readWebPage(web, url);
  const formFields = { ...reviewFields(page.html), operation: "submit" };
  expect((await postWebForm(web, action, { ...formFields, comment: "  \n " })).status).toBe(400);
  const result = await postWebForm(web, action, { ...formFields, comment: "Which files count?" });
  expect(await result.json()).toMatchObject({
    kind: "submitted",
    redirect: "/reviews?scope=demo",
  });
  page = await readWebPage(web, url);
  expect(page.html).toContain("No changes since the last review.");
  expect(page.html).toContain("Keep Markdown files authoritative.");
  writeFileSync(path, contents("source"));
  page = await readReconciledWebPage(web, url);
  const visible = parseDOM(page.html).window.document;
  expect(visible.querySelector(".document-diff del")?.textContent).toBe("Markdown");
  expect(visible.querySelector(".document-diff ins")?.textContent).toBe("source");
  expect(visible.querySelector('[data-diff-layout="auto"]')).not.toBeNull();
  const form = parseDOM(page.html).window.document.querySelector<HTMLFormElement>("form[data-review]");
  expect(form?.textContent).toContain("Confirm new file");
  const fields = Object.fromEntries(
    [...(form?.querySelectorAll("input") ?? [])].map((input) => [input.name, input.value]),
  );
  expect(fields.csrf).toBe(hiddenValue(page.html, "csrf"));
  expect((await postWebForm(web, "/actions/approve", fields)).status).toBe(200);
  writeFileSync(path, contents("tracked"));
  const confirmed = parseDOM((await readReconciledWebPage(web, url)).html).window.document;
  expect(confirmed.querySelector(".document-diff del")?.textContent).toBe("source");
  expect(confirmed.querySelector(".document-diff ins")?.textContent).toBe("tracked");
}, 20_000);

test.for(["files", "reftable"] as const)(
  "%s refs keep separate drafts for identical branches and retain the last version read",
  { timeout: 20_000 },
  async (format, context) => {
    const root = fixture.project((directory) => {
      initRefFormat(directory, format, context);
    });
    const path = join(root, "workbench/decisions/ADR-00.md");
    const web = await fixture.start(root);
    const initialBranch = git(root, "branch", "--show-current");
    const text = (version: string) =>
      `---\nsummary: Keep files authoritative.\n---\n\n# ADR-0: Files\n\nReading version ${version}.\n`;
    const store = new DocumentReviewStore(root);
    let key = "";
    for (const version of ["A", "B", "A"]) {
      writeFileSync(path, text(version));
      const current = reviewFields((await readReconciledWebPage(web, adr)).html);
      const started = await postWebForm(web, action, { ...current, operation: "start" });
      expect(started.status).toBe(200);
      const fields = reviewFields((await readWebPage(web, adr)).html);
      key = required(fields.key, "Missing review key");
      expect(
        (await postWebForm(web, action, { ...fields, operation: "submit", comment: "Check this version." })).status,
      ).toBe(200);
      expect(store.presentation(key).baseline?.contents).toBe(text(version));
    }
    const current = reviewFields((await readWebPage(web, adr)).html);
    expect((await postWebForm(web, action, { ...current, operation: "start" })).status).toBe(200);
    git(root, "switch", "-qc", "same-tree");
    const other = reviewFields((await readReconciledWebPage(web, adr)).html);
    expect(other.key).not.toBe(key);
    expect(other.draft).toBe("");
    git(root, "switch", "-q", initialBranch);
    expect(reviewFields((await readReconciledWebPage(web, adr)).html).draft).toBe(store.draft(key)?.id);
  },
);

test("retains an exact working image before any browser request and after a listener restart", async () => {
  const root = fixture.project();
  const record = "workbench/decisions/ADR-00.md",
    image = "workbench/decisions/ADR-00/example.svg";
  const page = "/records/demo:ADR-0/review";
  mkdirSync(join(root, "workbench/decisions/ADR-00"));
  const body = "---\nsummary: Keep files authoritative.\n---\n\n# ADR-0: Files\n\n![An example](ADR-00/example.svg)\n";
  const before = '<svg xmlns="http://www.w3.org/2000/svg"><text>Original</text></svg>';
  writeFileSync(join(root, record), body);
  writeFileSync(join(root, image), before);
  let web = await fixture.start(root);
  const presented = await readReconciledWebPage(web, page);
  const originalUrl = required(
    parseDOM(presented.html).window.document.querySelector('img[alt="An example"]')?.getAttribute("src"),
    "Missing image preview",
  );
  expect((await postWebForm(web, action, { ...reviewFields(presented.html), operation: "start" })).status).toBe(200);
  writeFileSync(join(root, image), before.replace("Original", "Replacement"));
  const current = await readReconciledWebPage(web, page);
  expect(
    (
      await postWebForm(web, action, {
        ...reviewFields(current.html),
        operation: "submit",
        comment: "Check the image.",
      })
    ).status,
  ).toBe(200);
  await web.close();
  web = await fixture.start(root);
  const imageResponse = await readWebPage(web, originalUrl);
  expect(imageResponse.response.status).toBe(200);
  expect(imageResponse.html).toBe(before);
}, 20_000);

test("both pages copy all open comments in scope while their lists stay separate", async () => {
  const root = fixture.project();
  mkdirSync(join(root, "app/workbench"), { recursive: true });
  mkdirSync(join(root, "app/nested/workbench"), { recursive: true });
  writeFileSync(join(root, "app/workbench/CHARTER.md"), "# Charter\n\nApplication.\n");
  writeFileSync(join(root, "app/nested/workbench/CHARTER.md"), "# Charter\n\nNested project.\n");
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n[[project]]\nid="child"\npath="app"\n[[project]]\nid="nested"\npath="app/nested"\n',
  );
  const store = new DocumentReviewStore(root);
  const submit = (target: string, scope: string, location: string, collection = "") => {
    const version = {
      unit: target.includes(":plan/") ? "plan" : "working",
      target,
      title: target,
      scope,
      collection,
      location,
      contents: "Commented text.",
      seen: Date.now(),
    };
    store.begin(version);
    const key = documentReviewKey(version);
    const draft = required(store.draft(key), "Missing review draft");
    store.update(
      key,
      { id: draft.id, version: readingVersion(draft.version), commentsVersion: commentListVersion([]) },
      {
        action: "submit",
        comments: [{ text: "Question?", version: reviewHash(version.contents) }],
      },
    );
    return draft.id;
  };
  const open = Array.from({ length: 35 }, (_, index) => submit(`Document ${String(index)}`, "child", "/"));
  const descendant = submit("Nested review", "nested", "/");
  const plan = submit("nested:plan/example", "nested", "/unrelated");
  const unrelated = submit("Root review", "demo", "/");
  const closed = submit("Closed review", "child", "/");
  store.close(closed);
  const web = await fixture.start(root);
  const checkout = checkoutStateId(root);
  if (!checkout) throw new Error("Submitted reviews must identify the owning checkout");
  const main = parseDOM((await readWebPage(web, "/reviews?scope=child")).html).window.document;
  const list = main.querySelector('[aria-label="Awaiting agent"]');
  expect(list?.querySelectorAll("[data-task-node]").length).toBeLessThan(open.length);
  const plans = parseDOM((await readWebPage(web, "/plans?scope=child")).html).window.document;
  const copy = (page: Document) =>
    page.querySelector(".reading-instructions button")?.getAttribute("data-reading-copy");
  expect(main.getElementById("review-" + plan)).toBeNull();
  expect(plans.getElementById("review-" + plan)).not.toBeNull();
  expect(plans.getElementById("review-" + descendant)).toBeNull();
  for (const page of [main, plans]) {
    expect(page.querySelector(".reading-instructions + p")?.textContent).toContain(
      "37 reviews awaiting a reply in child and descendants. 1 in Plans · 36 in Reviews",
    );
  }
  const instruction = agentInstruction({ project: "child" }, root);
  expect(copy(main)).toBe(instruction);
  expect(copy(plans)).toBe(instruction);
  expect(openCommentIds(root, store, { checkout, project: "child" }).toSorted()).toEqual(
    [...open, descendant, plan].toSorted(),
  );
  expect(openCommentIds(root, store, { project: "child", workflow: "reviews" }).toSorted()).toEqual(
    [...open, descendant].toSorted(),
  );
  expect(openCommentIds(root, store, { project: "child", workflow: "plans" })).toEqual([plan]);
  expect(() => openCommentIds(root, store, { checkout: "another-checkout", project: "missing" })).toThrow(
    "different checkout",
  );
  expect(openCommentIds(root, store, { checkout: ensureCheckoutStateId(root) }).toSorted()).toEqual(
    [...open, descendant, plan, unrelated].toSorted(),
  );
  const collection = submit("Rules review", "rules", "/", "rules");
  submit("Other collection", "other", "/", "other");
  expect(openCommentIds(root, store, { collection: "rules", workflow: "reviews" })).toEqual([collection]);
  expect(agentInstruction({ collection: "rules" }, root)).toContain(
    `workbench review comments --all --checkout ${checkout} --collection rules\``,
  );
  store.close(descendant);
  const added = submit("Later review", "nested", "/");
  expect(openCommentIds(root, store, { project: "child", workflow: "reviews" }).toSorted()).toEqual(
    [...open, added].toSorted(),
  );
  expect([closed, descendant].map((id) => store.get(id).id)).toEqual([closed, descendant]);
}, 20_000);

test("reading the previous version of a supporting document leaves the current version unread", async () => {
  const root = fixture.project();
  const path = "workbench/decisions/ADR-00/notes.md";
  mkdirSync(join(root, "workbench/decisions/ADR-00"));
  writeFileSync(join(root, path), "# Previous notes\n\nPrevious evidence.\n");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Add supporting notes");
  writeFileSync(join(root, path), "# Current notes\n\nCurrent evidence.\n");
  const web = await fixture.start(root);
  const link = "/review?path=" + encodeURIComponent(path);
  const previous = await readReconciledWebPage(web, link + "&view=previous");
  expect(previous.response.status).toBe(200);
  expect(previous.html).toContain("Previous evidence.");
  const start = await postWebForm(web, action, { ...reviewFields(previous.html), operation: "start" });
  expect(start.status).toBe(200);
  const draft = reviewFields((await readWebPage(web, link + "&view=previous")).html);
  expect(
    (
      await postWebForm(web, action, {
        ...draft,
        operation: "submit",
        comment: "Reviewing the previous notes as a whole.",
        passage_comment: "Why was this changed?",
        passage: JSON.stringify({ quote: "Previous evidence.", side: "before", occurrence: 1 }),
      })
    ).status,
  ).toBe(200);
  const store = new DocumentReviewStore(root);
  expect(store.presentation(required(draft.key, "Missing review key")).baseline).toBeUndefined();
  const submitted = store.get(required(draft.draft, "Missing draft ID"));
  expect(submitted.comments.map(({ version }) => version)).toEqual([
    submitted.version.digest,
    submitted.version.digest,
  ]);
  expect(submitted.version.digest).toBe(reviewHash("# Previous notes\n\nPrevious evidence.\n"));
  const current = await readWebPage(web, link + "&view=current");
  expect(current.html).toContain("Current evidence.");
  expect(current.html).toContain("Confirm changes");
}, 20_000);

async function markRead(
  web: Parameters<typeof readWebPage>[0],
  url: string,
  comment = "Check this version.",
  redirect?: string,
) {
  const displayed = await readWebPage(web, url);
  expect(displayed.response.status).toBe(200);
  expect((await postWebForm(web, action, { ...reviewFields(displayed.html), operation: "start" })).status).toBe(200);
  const active = reviewFields((await readWebPage(web, url)).html);
  const submitted = await postWebForm(web, action, { ...active, operation: "submit", comment });
  expect(submitted.status).toBe(200);
  if (redirect) expect(await submitted.json()).toMatchObject({ redirect });
  return { key: required(active.key, "Missing document key"), html: displayed.html };
}

test("a renamed plan keeps its reading baseline and stays in Plans", async () => {
  const root = fixture.project();
  const before = planIdentity("demo", "service");
  const after = planIdentity("demo", "listener");
  const contents = "---\nstatus: Planned\n---\n\n# Run a listener\n\nFollow demo:ADR-0.\n";
  savePlanDraft(root, before, contents);
  const web = await fixture.start(root);
  const oldPlan = "/plans/" + encodeURIComponent(before.reference);
  const displayed = await markRead(web, oldPlan, "Is the listener local?", "/plans");
  const plan = parseDOM(displayed.html).window.document;
  expect(plan.querySelector('h2 + .panel [data-record-id="demo:ADR-0"]')).not.toBeNull();
  renamePlan(root, before, after, readPlan(root, before).digest);
  await web.monitor.reconcileAfterChange();
  const renamedPlan = "/plans/demo:plan%2Flistener";
  const unchanged = parseDOM((await readWebPage(web, renamedPlan)).html).window.document;
  expect(unchanged.querySelector("main")?.textContent).toContain("No changes since the last review.");
  expect(unchanged.querySelector('h2 + .panel [data-record-id="demo:ADR-0"]')).not.toBeNull();
  const plans = parseDOM((await readWebPage(web, "/plans")).html).window.document;
  expect(plans.querySelector('[aria-label="Awaiting agent"] h3 a')?.getAttribute("href")).toBe(renamedPlan);
  const reviews = parseDOM((await readWebPage(web, "/reviews")).html).window.document;
  const feedback = reviews.querySelector('[aria-label="Awaiting agent"]');
  expect(feedback?.querySelector("[data-task-node]")).toBeNull();
  expect(feedback?.querySelector("a")?.textContent).toBe("1 in Plans");
  expect(feedback?.querySelector("button")?.getAttribute("data-reading-copy")).toContain("review comments --all");
  changeApprovalRequest(root, after.reference, true);
  await web.monitor.reconcileAfterChange();
  expect((await readWebPage(web, "/reviews")).html).toContain(renamedPlan);
  const store = new DocumentReviewStore(root);
  expect(openCommentIds(root, store, { workflow: "plans" })).toEqual([]);
  expect(openCommentIds(root, store, { workflow: "reviews" })).toHaveLength(1);
  expect(new DocumentReviewStore(root).open()[0]?.version.location).toBe(oldPlan);
}, 20_000);

test("a retained commit and the working ADR keep separate reading baselines", async () => {
  const root = fixture.project();
  const path = "workbench/decisions/ADR-00.md";
  const historical = "---\nsummary: Keep files authoritative.\n---\n\n# ADR-0: Files\n\nCommitted review version.\n";
  writeFileSync(join(root, path), historical);
  git(root, "add", path);
  git(root, "commit", "-qm", "Keep decision change\n\nWorkbench-Provisional: true");
  const revision = git(root, "rev-parse", "HEAD");
  writeFileSync(join(root, path), historical.replace("Committed review", "Working review"));
  const web = await fixture.start(root);
  const record = parseDOM((await readWebPage(web, "/records/demo:ADR-0")).html).window.document;
  expect(record.querySelector('main a[aria-label="demo:ADR-0: Needs review"]')?.getAttribute("href")).toContain(
    "/review",
  );
  expect(record.querySelector("main form[data-reading-form]")).toBeNull();
  const history = "/history?commit=" + revision + "&path=" + encodeURIComponent(path);
  const { key: historicalKey } = await markRead(web, history);
  const { key: currentKey } = await markRead(web, adr);
  const store = new DocumentReviewStore(root);
  expect(historicalKey).not.toBe(currentKey);
  expect(store.presentation(historicalKey).baseline?.contents).toBe(historical);
  expect(store.presentation(currentKey).baseline?.contents).toContain("Working review version.");
}, 20_000);

test("plan previews preserve display order and skip missing or over-budget blobs", () => {
  const root = fixture.project();
  const reviews = new ReadingReviews(root);
  function blob(text: string) {
    writeFileSync(join(root, "preview"), text);
    return git(root, "hash-object", "-w", "preview").trim();
  }
  const attachments: Record<string, string> = {
    "unavailable.svg": "0".repeat(40),
    "oversized.svg": blob("x".repeat(400 * 1024)),
  };
  const expected: Record<string, string> = {};
  for (let i = 0; i < 8; i++) {
    const text = "<svg>" + String(i) + "</svg>",
      name = String(i) + ".svg";
    attachments[name] = blob(text);
    expected[name] = Buffer.from(text).toString("base64");
  }
  attachments["again.svg"] = required(attachments["1.svg"], "first blob");
  expected["again.svg"] = required(expected["1.svg"], "first body");
  const changed = blob("<svg/>");
  const version = {
    unit: "plan",
    title: "Demo",
    target: "demo:plan/test",
    location: "/plans",
    scope: "demo",
    collection: "",
    attachments,
    contents: Object.keys(attachments)
      .map((path) => "![image](files/" + path + ")")
      .join("\n\n"),
  };
  const present = () => reviews.present(version)?.images;
  expect(present()).toEqual(expected);
  expect(present()).toEqual(expected);
  attachments["0.svg"] = changed;
  expect(present()).toEqual({ ...expected, "0.svg": Buffer.from("<svg/>").toString("base64") });
});
