import { parseDOM } from "../../fixtures/dom.mjs";
import { setImmediate } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { startReviewPassages } from "../../../src/server/browser/reading-review-passages.ts";
import { draftActions } from "../../../src/server/browser/reading-review-draft.ts";
import {
  indexPassages,
  locatePassage,
  passagePosition,
  selectionSide,
} from "../../../src/server/browser/passage-index.ts";
import { gutterProjection } from "../../../src/server/browser/document-gutter.ts";
import { startPinUpstream } from "../../../src/server/browser/pin-upstream-client.ts";
import { startReadingReviews } from "../../../src/server/browser/reading-review-client.ts";
import { BrowserSession, type Browser } from "../../../src/server/browser/browser-session.ts";

test("an open passage or comment edit takes precedence over a submittable review", () => {
  expect(draftActions("", "orphan", " ", false, false)).toEqual({ add: false, submit: false });
  expect(draftActions("anchor", "note", "", false, false)).toEqual({ add: true, submit: false });
  expect(draftActions("anchor", " ", "", true, false)).toEqual({ add: false, submit: false });
  expect(draftActions("anchor", "note", "general", true, false)).toEqual({ add: true, submit: false });
  expect(draftActions("", "", "", true, true).submit).toBe(false);
  expect(draftActions("", "", "", true, false).submit).toBe(true);
  expect(draftActions("", "", "general", false, false).submit).toBe(true);
});
test("review anchors preserve side and offsets across links and annotations", () => {
  const dom = parseDOM(
    "<h2>Title</h2><table><tr><td>A<a>link</a><del>old</del><ins>new</ins><aside data-reading-note>ignore</aside></td></tr></table><p>link</p>",
  );
  const doc = dom.window.document;
  const link = doc.querySelector("a"),
    end = doc.querySelector("del");
  if (!link?.firstChild || !end?.firstChild) throw new Error("Missing passage fixture");
  const selection = doc.createRange();
  selection.setStart(link.firstChild, 1);
  selection.setEnd(end.firstChild, 3);
  const side = selectionSide(link, doc.body, selection);
  expect(side).toBe("before");
  const index = indexPassages(doc.body, side);
  expect(index.text.slice(passagePosition(index, selection, true), passagePosition(index, selection, false))).toBe(
    "inkold",
  );
  const after = indexPassages(doc.body, "after");
  expect(after.text).toBe("TitleAlinknewlink");
  expect(
    locatePassage(after, { side: "after", quote: "link", occurrence: 1, block: { prefix: "link", offset: 0 } }),
  ).toBe(13);
  expect(locatePassage(after, { side: "after", quote: "old", occurrence: 1 })).toBeUndefined();
});
test("gutter coordinates account for the viewport, resizing and collapsed ranges", () => {
  const large = gutterProjection(80, 1000, 400, 760);
  expect([0, 0.5, 1].map(large.target)).toEqual([0, 380, 760]);
  expect(large.offset(0.5)).toBe(0.5);
  const short = gutterProjection(10, 100, 400, 0);
  expect(short.target(1)).toBe(0);
  expect(short.offset(0.75)).toBe(0.75);
});
test("stopping a pin lookup discards a response that finished decoding after navigation", async () => {
  const dom = parseDOM('<span data-pin-upstream="node">pending</span>');
  const late = Promise.withResolvers<Response>();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(new Response("", { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({ node: { label: "current", description: "latest", url: "https://example.org/" } }),
    )
    .mockReturnValueOnce(late.promise);
  const browser = Object.assign(dom.window, { fetch }) as unknown as Browser;
  const stop = startPinUpstream(browser, JSON.stringify(["/offline", "/current", "/late"]));
  try {
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(3);
    });
    expect(dom.window.document.querySelector("a")?.textContent).toBe("current");
    stop();
    late.resolve(Response.json({ node: { label: "stale" } }));
    await setImmediate();
    expect(dom.window.document.body.textContent).toBe("current");
  } finally {
    stop();
  }
});

test("the diagram frame recovers from render errors and invalid sizes before rendering the next diagram", async () => {
  const dom = parseDOM('<div id="diagram"></div>');
  const browser = dom.window;
  const send = vi.spyOn(browser, "postMessage").mockImplementation(() => undefined);
  const render = vi
    .fn()
    .mockRejectedValueOnce(new Error("bad syntax"))
    .mockResolvedValueOnce({ svg: '<svg viewBox="0 0 -1 10"/>' })
    .mockResolvedValueOnce({ svg: '<svg viewBox="0 0 20 10"/>' });
  try {
    vi.stubGlobal("window", browser);
    vi.stubGlobal("document", browser.document);
    vi.stubGlobal("DOMParser", browser.DOMParser);
    vi.stubGlobal("mermaid", { initialize: vi.fn(), render });
    await import("../../../src/server/browser/diagram-renderer.ts");
    for (const id of ["broken", "negative", "valid"]) {
      browser.dispatchEvent(
        new browser.MessageEvent("message", {
          source: browser as unknown as Window,
          data: { type: "diagram-render", id, source: "graph TD" },
        }),
      );
    }
    await vi.waitFor(() => {
      expect(send).toHaveBeenCalledTimes(4);
    });
    expect(send.mock.calls.map(([message]) => message as unknown)).toEqual([
      { type: "diagram-ready" },
      { type: "diagram-failed", id: "broken" },
      { type: "diagram-failed", id: "negative" },
      expect.objectContaining({ type: "diagram-complete", id: "valid", width: 20, height: 10 }),
    ]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("open a submitted review, cancel a change and reopen the saved text", async () => {
  const dom = parseDOM(
    `<article>
    <button form="submitted" name="operation" value="inspect">Open review</button>
    <form><button type="submit">Withdraw review</button></form>
    <form id="submitted" data-reading-form data-submitted-review hidden>
      <input name="draft" value="review-id" type="hidden"><div data-submitted-editor></div>
    </form>
  </article>`,
    { url: "http://localhost/reviews", pretendToBeVisual: true },
  );
  const browser = dom.window as unknown as Browser;
  const session = new BrowserSession(browser);
  const inspect = vi.fn().mockImplementation(() =>
    Promise.resolve(
      Response.json({
        kind: "inspect",
        editor: '<textarea name="note">Original</textarea><button type="reset">Cancel</button>',
      }),
    ),
  );
  browser.fetch = inspect;
  const stop = startReadingReviews(session, () => undefined);
  try {
    const form = browser.document.querySelector<HTMLFormElement>("#submitted");
    const [open, withdraw] = browser.document.querySelectorAll("button");
    if (!form || !open || !withdraw) throw new Error("Missing submitted review controls");
    open.click();
    await setImmediate();
    expect(form.hidden).toBe(false);
    const input = form.querySelector("textarea");
    if (!input) throw new Error("Missing comment editor");
    expect(browser.document.activeElement).toBe(input);
    expect(withdraw.disabled).toBe(true);
    input.value = "Unsubmitted";
    input.dispatchEvent(new browser.Event("input", { bubbles: true }));
    expect(form.hasAttribute("data-unsaved-form")).toBe(true);
    form.reset();
    expect(form.hidden).toBe(true);
    expect(withdraw.disabled).toBe(false);
    expect(browser.document.activeElement).toBe(open);
    open.click();
    await setImmediate();
    expect(form.querySelector("textarea")?.value).toBe("Original");
    expect(inspect).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    session.close();
    dom.window.close();
  }
});

test.each(["pending", "denied", "external", "conflict"])(
  "submission with %s clipboard or delivery preserves the right state",
  async (kind) => {
    vi.useFakeTimers();
    const dom = parseDOM(
      '<form id="f" data-reading-form><input name="draft" value="1"><textarea name="comment">My comment</textarea><button name="operation" value="submit">Submit</button></form><p data-reading-status></p>',
      { url: "http://localhost/record" },
    );
    const browser = dom.window as unknown as Browser;
    const session = new BrowserSession(browser);
    const navigate = vi.spyOn(session, "navigate").mockImplementation(() => undefined);
    const permission = Promise.withResolvers<undefined>();
    Object.defineProperty(browser.navigator, "clipboard", {
      value: { writeText: () => (kind === "denied" ? Promise.reject(new Error("denied")) : permission.promise) },
    });
    browser.fetch = vi.fn().mockResolvedValue(
      kind === "conflict"
        ? new Response("changed", { status: 409 })
        : Response.json({
            kind: "submitted",
            instruction: "Read",
            redirect: kind === "external" ? "https://example.org" : "/reviews",
          }),
    );
    const stop = startReadingReviews(session, () => undefined);
    try {
      browser.sessionStorage.setItem("workbench-review-input:1", "retained");
      browser.document.querySelector("button")?.click();
      await vi.advanceTimersByTimeAsync(1100);
      if (kind === "external" || kind === "conflict") {
        expect(navigate).not.toHaveBeenCalled();
        expect(browser.sessionStorage.getItem("workbench-review-input:1")).toBe("retained");
        expect(browser.document.querySelector("textarea")?.readOnly).toBe(false);
      } else {
        expect(navigate).toHaveBeenCalledOnce();
        expect(browser.sessionStorage.getItem("workbench-review-input:1")).toBeNull();
        permission.resolve(undefined);
        await vi.advanceTimersByTimeAsync(1000);
        expect(browser.sessionStorage.getItem("workbench-review-status:/reviews")).toContain("Copy instruction");
        expect(navigate).toHaveBeenCalledOnce();
      }
    } finally {
      stop();
      session.close();
      dom.window.close();
      vi.useRealTimers();
    }
  },
);

test("a draft on a replacement in a table occupies a full row and detaches cleanly", () => {
  const { window } = parseDOM(
    "<table><tr><td colspan=2>A<a>link</a></td><td><del>old</del><ins>new</ins></td></tr></table>",
  );
  const pane = window.document.body,
    editor = window.document.createElement("aside");
  const controller = new window.AbortController();
  const passages = startReviewPassages(window as unknown as Browser, controller.signal, vi.fn(), vi.fn());
  try {
    for (const side of ["before", "after"] as const) {
      passages.restore(pane, window.document.createElement("aside"), {
        editor,
        anchor: { side, quote: side === "before" ? "linkold" : "linknew", occurrence: 0 },
      });
      expect(editor.parentElement?.getAttribute("colspan")).toBe("3");
      expect(pane.querySelectorAll("tr")).toHaveLength(2);
      passages.detach(editor);
      expect(pane.querySelectorAll("tr")).toHaveLength(1);
    }
  } finally {
    controller.abort();
    passages.close();
    window.close();
  }
});

test.each(["before", "after"] as const)(
  "clicking the rendered %s diagram comments on the corresponding source",
  (side) => {
    const { window } = parseDOM(`<article data-reading-content="doc"><p>Context</p>
    <section data-diagram-comparison="one">
      <div data-diagram-graphics><figure class="diagram-removed" data-diagram-frame><img alt="Old graph"></figure>
      <figure class="diagram-added" data-diagram-frame><img alt="New graph"></figure></div>
      <div data-diagram-source hidden><pre><code>stateDiagram-v2\n<del>A --&gt; B</del><ins>A --&gt; C</ins></code></pre></div>
    </section></article>`);
    const controller = new window.AbortController();
    const editor = window.document.createElement("aside");
    editor.setAttribute("data-reading-editor", "");
    const pane = window.document.querySelector("article");
    const source = window.document.querySelector<HTMLElement>("[data-diagram-source]");
    const image = window.document.querySelector<HTMLImageElement>(
      side === "before" ? ".diagram-removed img" : ".diagram-added img",
    );
    if (!pane || !image || !source) throw new Error("Missing diagram");
    const passages = startReviewPassages(
      window as unknown as Browser,
      controller.signal,
      (_, read) => {
        const selected = read();
        if (!selected) throw new Error("Missing diagram passage");
        expect(selected.anchor.side).toBe(side);
        expect(selected.anchor.quote).toBe("stateDiagram-v2\nA --> " + (side === "before" ? "B" : "C"));
        selected.place(editor);
      },
      vi.fn(),
    );
    try {
      image.click();
      expect(editor.previousElementSibling).toBe(source.parentElement);
      expect(editor.parentElement).toBe(pane);
      source.hidden = false;
      expect(indexPassages(pane, side).text).toContain("stateDiagram-v2");
    } finally {
      controller.abort();
      passages.close();
      window.close();
    }
  },
);
