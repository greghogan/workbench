import { createReviewRunner } from "../../../src/server/review/review-worker.ts";
import type { ReviewRequest } from "../../../src/server/review/review-protocol.ts";
import { expect, test, vi } from "vitest";
import { WebActions } from "../../../src/server/projects/actions.ts";
import { Route } from "../../../src/server/routes/routes.ts";
import { presentedReviewDigest } from "../../../src/core/review/review-service.ts";
import { createHash } from "node:crypto";
import { WebAction } from "../../../src/core/diagnostics/diagnostics.mjs";
import { decodeReviewRequest } from "../../../src/server/review/review-protocol.ts";
import { queueFinalization } from "../../../src/core/git/finalization-requests.ts";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { webServers } from "../../fixtures/web.mjs";

const fixtures = webServers();

test("concurrent browser finalization requests launch the captured CLI once after replacement", async () => {
  const root = fixtures.project();
  for (const directory of ["bundle", "languages"]) mkdirSync(join(root, directory));
  writeFileSync(join(root, "languages/index.toml"), "");
  writeFileSync(join(root, "bundle/main.cjs"), "throw new Error('replacement CLI')");
  const cli = join(root, "captured.cjs");
  writeFileSync(
    cli,
    "require('node:fs').appendFileSync('finalizer-ran', process.argv[2]); process.send(process.argv[2]);",
  );
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", root);
  const actions = new WebActions(root, undefined, undefined, cli);
  try {
    queueFinalization(root);
    await Promise.all([actions.resumeFinalization(), actions.resumeFinalization()]);
    await actions.close();
    expect(readFileSync(join(root, "finalizer-ran"), "utf8")).toBe("finalization-run");
  } finally {
    vi.unstubAllEnvs();
    await actions.close();
  }
});

test("a new generation queued while the finalizer is running gets a follow-up even at shutdown", async () => {
  const root = fixtures.project(),
    cli = join(root, "fake-finalizer.cjs");
  mkdirSync(join(root, "languages"));
  writeFileSync(join(root, "languages/index.toml"), "");
  writeFileSync(
    cli,
    `
    const fs = require('node:fs');
    fs.appendFileSync('starts','x');
    process.send(process.argv[2]);
    const timer=setInterval(()=>{if(fs.existsSync("release"))clearInterval(timer);},10);
    setTimeout(()=>clearInterval(timer),5000).unref();
  `,
  );
  const actions = new WebActions(root, undefined, undefined, cli);
  queueFinalization(root);
  await actions.resumeFinalization();
  queueFinalization(root);
  writeFileSync(join(root, "release"), "");
  await actions.close();
  expect(readFileSync(join(root, "starts"), "utf8")).toBe("xx");
});

test("only successful confirmations reuse a project worker until expiry", async () => {
  const root = fixtures.project(),
    file = join(root, "worker.cjs");
  writeFileSync(
    file,
    [
      "const {parentPort,threadId}=require('node:worker_threads');",
      "parentPort.on('message',m=>parentPort.postMessage(m.digest==='fail'?{}:{ok:true,finalization:[],started:0,finished:0,receipt:threadId}));",
    ].join("\n"),
  );
  const run = createReviewRunner(root, file);
  const request: ReviewRequest = {
    root,
    operation: WebAction.Review,
    digest: "first",
    humanWritten: false,
    version: {
      head: "",
      contents: null,
      change: { path: "workbench/decisions/ADR-00.md", before: "", after: "", charter: false },
    },
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const first = (await run(request))?.timing?.receipt;
    expect(first).toBeDefined();
    await expect(run({ ...request, root: root + "-other" })).rejects.toThrow("another project");
    expect((await run(request))?.timing?.receipt).toBe(first);
    await vi.advanceTimersByTimeAsync(3100);
    const next = (await run(request))?.timing?.receipt;
    expect(next).not.toBe(first);
    await expect(run({ ...request, digest: "fail" })).rejects.toThrow("Invalid review worker result");
    expect((await run(request))?.timing?.receipt).not.toBe(next);
  } finally {
    vi.useRealTimers();
    await run.close?.();
  }
});

function presented(actions: WebActions): URLSearchParams {
  const change = {
    path: "workbench/decisions/ADR-00.md",
    before: "000000:" + "0".repeat(40),
    after: "100644:" + "a".repeat(40),
    charter: false,
  };
  actions.reviews.retain(change, { before: null, after: Buffer.from("exact").toString("base64"), error: "" }, "");
  return new URLSearchParams({ path: change.path, digest: presentedReviewDigest(change, ""), reviewed: "yes" });
}

test("worker operations validate their own inputs and reject mixed preparation and acknowledgment requests", () => {
  const contents = Buffer.from("retained file");
  const change = {
    path: "workbench/decisions/ADR-00.md",
    before: "000000:" + "0".repeat(40),
    after:
      "100644:" +
      createHash("sha1")
        .update(`blob ${String(contents.length)}\0`)
        .update(contents)
        .digest("hex"),
    charter: false,
  };
  const version = { head: "", change, contents: contents.toString("base64") };
  const acknowledgment = {
    root: "/project",
    operation: WebAction.Review,
    version,
    digest: presentedReviewDigest(change, ""),
    humanWritten: false,
  };
  const preparation = { root: "/project", operation: WebAction.ReviewPrepare, path: change.path };
  expect(decodeReviewRequest(preparation)).toEqual(preparation);
  expect(decodeReviewRequest(acknowledgment)).toEqual(acknowledgment);
  const committed = { ...acknowledgment, commit: "a".repeat(40) };
  expect(decodeReviewRequest(committed)).toEqual(committed);
  for (const invalid of [
    { ...preparation, version },
    { ...acknowledgment, path: change.path },
    { ...acknowledgment, commit: "HEAD" },
    { ...preparation, operation: "unknown" },
    { ...preparation, path: "" },
    { ...acknowledgment, version: { ...version, contents: Buffer.from("different").toString("base64") } },
  ])
    expect(() => decodeReviewRequest(invalid)).toThrow(/Invalid|invalid/);
});

test.each([Route.Approve, Route.ReviewPrepare])(
  "admitted review operation %s remains owned through caller abandonment and shutdown",
  async (route) => {
    let complete!: () => void;
    const pending = new Promise<undefined>((resolve) => {
      complete = () => {
        resolve(undefined);
      };
    });
    const actions = new WebActions("unused", undefined, () => pending);
    const form = presented(actions);
    const operation = actions.run(
      route,
      form,
      route === Route.ReviewPrepare ? { path: form.get("path") ?? "", layout: "unified" } : undefined,
    );
    expect(actions.activeOperations).toBe(1);
    expect(actions.activeCollections).toBe(0);
    await expect(actions.run(Route.Approve, form)).rejects.toThrow("in progress");
    let closed = false;
    const closing = actions.close().then(() => {
      closed = true;
    });
    await Promise.resolve();
    expect(closed).toBe(false);
    await expect(actions.run(Route.Approve, form)).rejects.toThrow("stopping");
    complete();
    await operation;
    await closing;
    expect(closed).toBe(true);
    expect(actions.activeOperations).toBe(0);
  },
);

test("a failed approval releases admission and does not conceal its cause", async () => {
  let fail = true;
  const actions = new WebActions("unused", undefined, () => {
    if (fail) return Promise.reject(new Error("Receipt publication failed"));
    return Promise.resolve(undefined);
  });
  const form = presented(actions);
  await expect(actions.run(Route.Approve, form)).rejects.toThrow("Receipt publication failed");
  expect(actions.activeOperations).toBe(0);
  fail = false;
  await expect(actions.run(Route.Approve, form)).resolves.toMatchObject({ redirect: Route.Reviews });
  await actions.close();
});

test("collection metrics distinguish collection work from approvals and clear after failure", async () => {
  let complete!: () => void;
  const pending = new Promise<undefined>((resolve) => {
    complete = () => {
      resolve(undefined);
    };
  });
  const actions = new WebActions("unused", () => pending);
  const operation = actions.run(
    Route.Preview,
    new URLSearchParams({
      source: "https://example.invalid/policies.git",
      commit: "a".repeat(40),
      collection: ".",
      visibility: "public",
    }),
  );
  expect(actions.activeOperations).toBe(1);
  expect(actions.activeCollections).toBe(1);
  complete();
  await expect(operation).rejects.toThrow("collection preview was not produced");
  expect(actions.activeOperations).toBe(0);
  expect(actions.activeCollections).toBe(0);
  await actions.close();
});

test("open decision tabs share preparation and get a fresh worker after another plan approval", async () => {
  const root = fixtures.project(),
    file = join(root, "accept.cjs"),
    started = join(root, "started");
  writeFileSync(
    file,
    `
    const {parentPort,threadId}=require('node:worker_threads');
    require('node:fs').appendFileSync(${JSON.stringify(started)}, threadId+' ');
    parentPort.on("message",()=>parentPort.postMessage({ok:true,finalization:[],started:0,finished:0,receipt:threadId}));
  `,
  );
  const run = createReviewRunner(root, file);
  const request: ReviewRequest = {
    operation: WebAction.Task,
    root,
    state: "Accepted",
    reference: "demo:TSK-0",
    expected: "version",
    reason: "",
  };
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    run.setDecisionOpen?.(true);
    run.setDecisionOpen?.(true);
    await expect.poll(() => readFileSync(started, "utf8")).toMatch(/^\d+ $/);
    run.setDecisionOpen?.(false);
    run.setDecisionOpen?.(true);
    await expect.poll(() => readFileSync(started, "utf8")).toMatch(/^\d+ \d+ $/);
    const prepared = Number(readFileSync(started, "utf8").trim().split(" ")[1]);
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000);

    const approval = run({ ...request, reference: "demo:TSK-1", state: "Approved" });
    run.setDecisionOpen?.(true);
    expect((await approval)?.timing?.receipt).toBe(prepared);
    await expect.poll(() => readFileSync(started, "utf8").trim().split(" ").length).toBe(3);
    const replacement = Number(readFileSync(started, "utf8").trim().split(" ")[2]);
    expect(replacement).not.toBe(prepared);
    const deciding = run(request);
    run.setDecisionOpen?.(false);
    expect((await deciding)?.timing?.receipt).toBe(replacement);
    expect((await run(request))?.timing?.receipt).not.toBe(prepared);
  } finally {
    vi.useRealTimers();
    await run.close?.();
  }
});
