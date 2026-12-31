import { afterEach, expect, test, vi } from "vitest";
import { JSDOM } from "jsdom";
import { renderToString } from "preact-render-to-string";
import { startBrowser } from "../../../src/server/browser/client.ts";
import { DiagramMessage } from "../../../src/server/browser/diagram-protocol.ts";
import { diagramView } from "../../../src/server/views/diagram-view.js";

const resources: { close: () => void }[] = [];
afterEach(() => {
  for (const resource of resources.splice(0)) resource.close();
});
function fixture(body: string, fetch = vi.fn<typeof globalThis.fetch>()) {
  const dom = new JSDOM(
    `<!doctype html><body data-revision="one" data-events-url="/notifications?channel=records" data-review-status-url="/versions?id=demo:ADR-1" data-reading-navigation-url="/versions?navigation=review" data-compatibility-status-url="/review-status?compatibility=1" data-inventory-url="/inventory" data-inventory-view="projects"><nav aria-label="Main navigation"></nav><div id="live-status" hidden><span></span><a href="">Refresh</a></div><main>${body}</main></body>`,
    { url: "http://localhost:8080/collections", pretendToBeVisual: true },
  );
  const window = dom.window;
  const events: Events[] = [];
  class Events extends window.EventTarget {
    onerror: (() => void) | null = null;
    closed = false;
    constructor(readonly url: string) {
      super();
      events.push(this);
    }
    close() {
      this.closed = true;
    }
  }
  const observers: Observer[] = [];
  class Observer {
    constructor(readonly callback: IntersectionObserverCallback) {
      observers.push(this);
    }
    unobserve() {
      /* The fixture owns visibility delivery. */
    }
    observe() {
      /* Visibility is explicitly driven by this fixture. */
    }
    disconnect() {
      /* The fixture owns observation delivery. */
    }
    fire(targets?: Element[]) {
      this.callback(
        (targets ?? [undefined]).map((target) => ({ isIntersecting: true, target }) as IntersectionObserverEntry),
        this as unknown as IntersectionObserver,
      );
    }
  }
  Object.defineProperty(window, "EventSource", { value: Events });
  Object.defineProperty(window, "IntersectionObserver", { value: Observer });
  Object.defineProperty(window, "fetch", { value: fetch });
  window.scrollTo = vi.fn();
  window.scrollBy = vi.fn();
  const close = startBrowser(window as unknown as Window & typeof globalThis);
  resources.push({
    close: () => {
      close();
      dom.window.close();
    },
  });
  const change = () => {
    events[0]?.dispatchEvent(new window.MessageEvent("revision", { data: "two" }));
  };
  return { window, document: window.document, fetch, events, observers, change, close };
}
function deferredResponse() {
  let finish: (response: Response) => void = () => {
    throw new Error("missing response owner");
  };
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  return { response, finish };
}
const updated = (body: string) =>
  new Response(
    `<!doctype html><body data-revision="two"><nav aria-label="Main navigation"></nav><main>${body}</main></body>`,
  );

test("attachment rows reveal a single preview in place and collapse on repeat", () => {
  const { document } = fixture(
    `<table><tbody>${["a", "b"].map((id) => `<tr data-attachment-row><td><button aria-expanded="false">${id}</button></td><td>Added</td></tr><tr id="${id}" hidden><td colspan="2">contents</td></tr>`).join("")}</tbody></table>`,
  );
  const [a, b] = document.querySelectorAll<HTMLButtonElement>("[data-attachment-row] button");
  if (!a || !b) throw new Error("Missing attachment controls");
  a.click();
  expect(document.getElementById("a")?.hidden).toBe(false);
  expect(a.getAttribute("aria-expanded")).toBe("true");
  b.closest("tr")?.querySelector<HTMLTableCellElement>("td:last-child")?.click();
  expect(document.getElementById("a")?.hidden).toBe(true);
  expect(a.getAttribute("aria-expanded")).toBe("false");
  expect(document.getElementById("b")?.hidden).toBe(false);
  b.click();
  expect(document.getElementById("b")?.hidden).toBe(true);
});

test("card background navigation preserves selection, interactive controls, native links, and cleanup", () => {
  const web = fixture(
    '<article data-card><h2><a data-card-link href="/records/demo:ADR-0">Decision</a></h2><p>Selectable summary text.</p><button>Other action</button></article>',
  );
  const card = web.document.querySelector<HTMLElement>("article"),
    summary = web.document.querySelector<HTMLElement>("p"),
    link = web.document.querySelector<HTMLAnchorElement>("a[data-card-link]");
  const navigate = vi.fn((event: MouseEvent) => {
    event.preventDefault();
  });
  link?.addEventListener("click", navigate);
  summary?.click();
  expect(navigate).toHaveBeenCalledTimes(1);
  const selection = web.window.getSelection(),
    range = web.document.createRange();
  if (!summary || !selection) throw new Error("Missing selectable card fixture");
  range.selectNodeContents(summary);
  selection.addRange(range);
  summary.click();
  expect(selection.toString()).toBe("Selectable summary text.");
  expect(navigate).toHaveBeenCalledTimes(1);
  selection.removeAllRanges();
  web.document.querySelector("button")?.click();
  card?.dispatchEvent(new web.window.MouseEvent("click", { bubbles: true, ctrlKey: true }));
  expect(navigate).toHaveBeenCalledTimes(1);
  link?.click();
  expect(navigate).toHaveBeenCalledTimes(2);
  web.close();
  card?.click();
  expect(navigate).toHaveBeenCalledTimes(2);
});

test("routine freshness events never change the reading view or announce timestamps", () => {
  const web = fixture("<p>Reading position</p>"),
    main = web.document.querySelector("main");
  for (const refreshing of [true, false, true, false])
    web.events[0]?.dispatchEvent(
      new web.window.MessageEvent("freshness", {
        data: JSON.stringify({ refreshing, problem: "", collectedAt: new Date().toISOString() }),
      }),
    );
  expect(web.document.querySelector("main")).toBe(main);
  expect(web.document.getElementById("live-status")?.hidden).toBe(true);
  expect(web.fetch).not.toHaveBeenCalled();
  expect(web.document.body.textContent).not.toContain("checked at");
});

test("workflow counts preserve a draft and only its own document change marks it stale", async () => {
  const web = fixture(
    '<form data-editor><span hidden data-live-document="current" data-reading-storage="working" data-reading-target="source.md"></span><textarea>my draft</textarea></form>',
  );
  web.document.body.dataset.readingNavigationUrl = "/versions?navigation=work";
  const original = web.document.querySelector("textarea");
  web.fetch.mockResolvedValueOnce(
    Response.json({
      navigationRevision: "two",
      documents: [{ digest: "current" }],
      navigation: '<nav aria-label="Main navigation">Plans 2 Work 1 Reviews 4</nav>',
    }),
  );
  web.change();
  await expect.poll(() => web.document.querySelector("nav")?.textContent).toBe("Plans 2 Work 1 Reviews 4");
  expect(web.document.querySelector("textarea")).toBe(original);
  expect(original?.value).toBe("my draft");
  expect(web.document.body.textContent).not.toContain("draft is preserved");
  web.fetch.mockResolvedValueOnce(Response.json({ navigationRevision: "two", documents: [{ digest: "different" }] }));
  web.events[0]?.dispatchEvent(new web.window.MessageEvent("revision", { data: "three" }));
  await expect.poll(() => web.document.body.textContent).toContain("draft is preserved");
  expect(web.document.querySelector("textarea")).toBe(original);
  web.close();
});

test("a file decision and workflow navigation use the same snapshot", async () => {
  const web = fixture(
    '<form data-review><input name="path" value="ADR.md"><input name="digest" value="old"><a data-review-refresh hidden>Refresh</a></form>',
  );
  web.fetch.mockResolvedValueOnce(
    Response.json({
      navigationRevision: "two",
      documents: [],
      versions: [],
      navigation: '<nav aria-label="Main navigation">Reviews 1</nav>',
    }),
  );
  web.change();
  await expect.poll(() => web.document.querySelector("nav")?.textContent).toBe("Reviews 1");
  expect(web.document.querySelector("[data-review-refresh]")?.hasAttribute("hidden")).toBe(false);
  expect(web.fetch).toHaveBeenCalledTimes(1);
  web.close();
});

test("a long review refreshes navigation once and checks the final document", async () => {
  const web = fixture(
    Array.from(
      { length: 17 },
      (_, i) =>
        `<div data-live-document="old" data-reading-storage="working" data-reading-target="file-${String(i)}"></div>`,
    ).join(""),
  );
  web.document.body.dataset.readingNavigationUrl = "/versions?navigation=review";
  web.fetch
    .mockResolvedValueOnce(
      Response.json({
        revision: "snapshot",
        navigationRevision: "two",
        documents: Array.from({ length: 16 }, () => ({ digest: "old" })),
        navigation: '<nav aria-label="Main navigation">Reviews 1</nav>',
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ revision: "snapshot", navigationRevision: "two", documents: [{ digest: "new" }] }),
    );
  web.change();
  await expect.poll(() => web.document.querySelector("nav")?.textContent).toBe("Reviews 1");
  expect(web.fetch).toHaveBeenCalledTimes(2);
  expect(web.document.body.textContent).toContain("changed on disk");
  web.close();
});

test("immutable documents retain their contents while navigation counts update", async () => {
  const web = fixture(`<article data-document-source="commit" data-static-document>Historical text</article>
    <form data-review><input name="review_commit" value="retained"><input name="path" value="ADR.md"></form>`);
  web.document.body.dataset.readingNavigationUrl = "/versions?navigation=review";
  web.fetch.mockResolvedValue(
    Response.json({
      navigationRevision: "new",
      documents: [],
      navigation: '<nav aria-label="Main navigation">Reviews 3</nav><main>Current text</main>',
    }),
  );
  const main = web.document.querySelector("main");
  web.change();
  await expect.poll(() => web.document.querySelector("nav")?.textContent).toBe("Reviews 3");
  expect(web.document.querySelector("main")).toBe(main);
  expect(main?.querySelector("[data-static-document]")?.textContent).toBe("Historical text");
  expect(web.document.getElementById("live-status")?.hidden).toBe(true);
});

test("a changed binary attachment in a mixed review offers refresh without replacing either document", async () => {
  const file = (name: string, digest: string) => `<section data-review-file="${name}">
    <div data-live-document="${digest}" data-reading-target="${name}" data-reading-storage="working">${name}</div>
    <form data-review><a data-review-refresh hidden>Refresh</a></form></section>`;
  const web = fixture(file("note.md", "text") + file("evidence.bin", "binary"));
  web.document.body.dataset.readingNavigationUrl = "/versions?navigation=review";
  web.fetch.mockResolvedValue(
    Response.json({
      navigationRevision: "new",
      documents: [{ digest: "text" }, { digest: "changed" }],
    }),
  );
  const main = web.document.querySelector("main");
  web.change();
  await expect
    .poll(
      () => web.document.querySelector<HTMLElement>('[data-review-file="evidence.bin"] [data-review-refresh]')?.hidden,
    )
    .toBe(false);
  expect(web.document.querySelector<HTMLElement>('[data-review-file="note.md"] [data-review-refresh]')?.hidden).toBe(
    true,
  );
  expect(web.document.querySelector("main")).toBe(main);
});

test("a navigation count update keeps a rendered diagram and its focused control in place", async () => {
  const diagram = (source: string) => renderToString(diagramView(source));
  const original = diagram("flowchart LR\nA --> B");
  const web = fixture(original);
  const renderer = web.document.querySelector("iframe")?.contentWindow;
  if (!renderer) throw new Error("Diagram renderer missing");
  Object.assign(web.window.URL, { createObjectURL: () => "blob:diagram", revokeObjectURL: vi.fn() });
  const messages = vi.spyOn(renderer, "postMessage");
  const receive = (data: unknown) =>
    web.window.dispatchEvent(new web.window.MessageEvent("message", { source: renderer, data }));
  receive({ type: DiagramMessage.Ready });
  const request = messages.mock.calls[0]?.[0] as { id: string };
  receive({
    type: DiagramMessage.Complete,
    id: request.id,
    svg: '<svg xmlns="http://www.w3.org/2000/svg"/>',
    width: 120,
    height: 60,
  });
  const image = web.document.querySelector('[src="blob:diagram"]'),
    control = web.document.querySelector<HTMLButtonElement>('[data-diagram-action="diagram"]');
  if (!image || !control) throw new Error("Rendered diagram missing");
  control.focus();

  web.fetch.mockResolvedValueOnce(
    new Response(
      '<body data-revision="two"><nav aria-label="Main navigation"><a href="/work">Work <span>2</span></a></nav>' +
        `<main>${original}</main></body>`,
    ),
  );
  web.change();
  await vi.waitFor(() => {
    expect(web.document.querySelector('nav[aria-label="Main navigation"]')?.textContent).toBe("Work 2");
  });
  expect(web.document.querySelector('[src="blob:diagram"]')).toBe(image);
  expect(web.document.activeElement).toBe(control);
  expect(messages).toHaveBeenCalledTimes(1);

  web.fetch.mockResolvedValueOnce(
    new Response(`<body data-revision="three"><main>${diagram("flowchart LR\nA --> C")}</main></body>`),
  );
  web.events[0]?.dispatchEvent(new web.window.MessageEvent("revision", { data: "three" }));
  await vi.waitFor(() => {
    expect(messages).toHaveBeenCalledTimes(2);
    expect(messages.mock.calls[1]?.[0]).toMatchObject({ source: "flowchart LR\nA --> C" });
  });
});

test("desktop notifications use browser permission after an interaction and deduplicate workflow decisions", () => {
  const web = fixture('<button type="button">Continue</button><output id="workflow-notice"></output>');
  const shown: TestNotification[] = [];
  class TestNotification {
    static permission = "default";
    static requestPermission = vi.fn(() => {
      TestNotification.permission = "granted";
      return Promise.resolve("granted");
    });
    onclick?: () => void;
    close = vi.fn();
    constructor(
      readonly title: string,
      readonly options: NotificationOptions,
    ) {
      shown.push(this);
    }
  }
  Object.defineProperty(web.window, "isSecureContext", { value: true });
  Object.defineProperty(web.window, "Notification", { value: TestNotification });
  const activation = { isActive: false };
  Object.defineProperty(web.window.navigator, "userActivation", { value: activation });
  const open = vi.spyOn(web.window, "open").mockImplementation(() => null);
  const hasFocus = vi.spyOn(web.document, "hasFocus").mockReturnValue(true);
  const control = web.document.querySelector<HTMLButtonElement>("button");
  if (!control) throw new Error("Missing ordinary interaction control");
  control.click();
  expect(TestNotification.requestPermission).not.toHaveBeenCalled();
  activation.isActive = true;
  TestNotification.permission = "denied";
  control.click();
  expect(TestNotification.requestPermission).not.toHaveBeenCalled();
  TestNotification.permission = "default";
  control.click();
  expect(TestNotification.requestPermission).toHaveBeenCalledTimes(1);
  const announce = () =>
    web.events[0]?.dispatchEvent(
      new web.window.MessageEvent("attention", {
        data: JSON.stringify({
          revision: "two",
          count: 1,
          items: [
            { key: "plan:demo:TSK-1", title: "Preview scope", href: "/records/demo:TSK-1?workflow=1", kind: "plan" },
          ],
        }),
      }),
    );
  announce();
  expect(web.document.getElementById("workflow-notice")?.textContent).toContain("needs approval");
  expect(shown).toHaveLength(0);
  hasFocus.mockReturnValue(false);
  announce();
  announce();
  expect(shown).toHaveLength(1);
  expect(shown[0]?.options.body).toBe("Preview scope");
  shown[0]?.onclick?.();
  expect(open).toHaveBeenCalledWith("http://localhost:8080/records/demo:TSK-1?workflow=1", "_blank", "noopener");
});
test("workspace recovery preserves a separately owned draft notice", () => {
  const web = fixture("<form data-editor><textarea>Human draft</textarea></form>");
  delete web.document.body.dataset.readingNavigationUrl;
  web.change();
  for (const problem of ["temporary read failure", ""])
    web.events[0]?.dispatchEvent(
      new web.window.MessageEvent("freshness", { data: JSON.stringify({ refreshing: false, problem }) }),
    );
  expect(web.document.getElementById("live-status")?.hidden).toBe(false);
  expect(web.document.getElementById("live-status")?.textContent).toContain("draft is preserved");
});

test("a changed on-disk review version preserves the shown form and enabled confirmation", async () => {
  const body =
    '<form data-action data-review><input name="path" value="ADR.md"><input name="digest" value="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"><input type="hidden" name="reviewed" value="yes"><a href="/review" data-review-refresh hidden>Refresh</a><button data-approve type="submit">Confirm</button></form>';
  const web = fixture(body),
    form = web.document.querySelector("form");
  const refresh = form?.querySelector<HTMLAnchorElement>("[data-review-refresh]");
  expect(refresh?.hidden).toBe(true);
  web.fetch.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        navigationRevision: "two",
        documents: [],
        versions: [{ path: "ADR.md", digest: "b".repeat(64) }],
      }),
    ),
  );
  web.change();
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.textContent).toContain("File changed on disk");
  });
  expect(web.document.querySelector("form")).toBe(form);
  expect(web.document.querySelector<HTMLInputElement>('input[name="digest"]')?.value).toBe("a".repeat(64));
  expect(web.document.querySelector('input[type="checkbox"]')).toBeNull();
  expect(web.document.querySelector<HTMLButtonElement>("[data-approve]")?.disabled).toBe(false);
  expect(web.events[0]?.url).toBe("/notifications?channel=records");
  expect(web.fetch.mock.calls[0]?.[0]).toEqual(expect.stringContaining("id=demo%3AADR-1"));
  expect(refresh?.hidden).toBe(false);
  expect(refresh?.getAttribute("href")).toBe("/review");
  expect(web.document.querySelector<HTMLAnchorElement>("#live-status a")?.textContent).toBe("Refresh");

  refresh?.focus();
  web.fetch.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        navigationRevision: "two",
        documents: [],
        versions: [{ path: "ADR.md", digest: "a".repeat(64) }],
      }),
    ),
  );
  web.events[0]?.dispatchEvent(new web.window.MessageEvent("revision", { data: "three" }));
  await vi.waitFor(() => {
    expect(refresh?.hidden).toBe(true);
  });
  expect(web.document.activeElement).toBe(form?.querySelector("[data-approve]"));
  expect(web.document.getElementById("live-status")?.hidden).toBe(true);
});

test("review refresh controls identify only files whose displayed versions changed", async () => {
  const form = (path: string) =>
    `<form data-action data-review><input name="path" value="${path}"><input name="digest" value="${"a".repeat(64)}"><a href="/review" data-review-refresh hidden>Refresh</a><button data-approve type="submit">Confirm</button></form>`;
  const web = fixture(form("record.md") + form("supporting.md"));
  web.fetch.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        navigationRevision: "two",
        documents: [],
        versions: [
          { path: "record.md", digest: "a".repeat(64) },
          { path: "supporting.md", digest: "b".repeat(64) },
        ],
      }),
    ),
  );
  web.change();
  await vi.waitFor(() => {
    const visible = web.document.querySelectorAll("[data-review-refresh]:not([hidden])");
    expect(
      [...visible].map((link) => link.closest("form")?.querySelector('input[name="path"]')?.getAttribute("value")),
    ).toEqual(["supporting.md"]);
  });
  expect(
    [...web.document.querySelectorAll<HTMLButtonElement>("[data-approve]")].every((button) => !button.disabled),
  ).toBe(true);
});

test("unrelated workspace changes do not mark a retained review file as changed", async () => {
  const body =
    '<form data-action data-review><input name="path" value="ADR.md"><input name="digest" value="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"><button data-approve>Confirm review</button></form>';
  const web = fixture(body);
  web.fetch.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        navigationRevision: "two",
        documents: [],
        versions: [{ path: "ADR.md", digest: "a".repeat(64) }],
      }),
    ),
  );
  web.change();
  await vi.waitFor(() => {
    expect(web.fetch).toHaveBeenCalledOnce();
  });
  expect(web.document.getElementById("live-status")?.hidden).toBe(true);
  expect(web.document.querySelector<HTMLButtonElement>("[data-approve]")?.disabled).toBe(false);
});
test("browser restoration reopens controllers and retains unsaved form ownership", () => {
  const web = fixture("<form data-action data-editor><textarea>Original</textarea></form>");
  const editor = web.document.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  editor.value = "Human draft";
  editor.dispatchEvent(new web.window.Event("input", { bubbles: true }));
  web.window.dispatchEvent(new web.window.Event("pagehide"));
  expect(web.events[0]?.closed).toBe(true);
  web.window.dispatchEvent(new web.window.Event("pageshow"));
  expect(web.events).toHaveLength(2);
  expect(web.document.querySelector("textarea")).toBe(editor);
  expect(editor.value).toBe("Human draft");
  const leaving = new web.window.Event("beforeunload", { cancelable: true });
  web.window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
});
test("live refresh restores the focused breadcrumb rather than another link to the same URL", async () => {
  const web = fixture('<nav aria-label="Breadcrumb"><a href="/records?type=TSK">Tasks</a></nav>');
  const navigation = '<a href="/records?type=TSK">Tasks</a>';
  const sidebar = web.document.querySelector('nav[aria-label="Main navigation"]');
  if (!sidebar) throw new Error("Missing main navigation");
  sidebar.innerHTML = navigation;
  web.document.querySelector<HTMLAnchorElement>('nav[aria-label="Breadcrumb"] a')?.focus();
  web.fetch.mockResolvedValueOnce(
    new Response(
      '<body data-revision="two"><nav aria-label="Main navigation">' +
        navigation +
        '</nav><main><nav aria-label="Breadcrumb">' +
        navigation +
        "</nav></main></body>",
    ),
  );
  web.change();
  await vi.waitFor(() => {
    expect(web.document.body.dataset.revision).toBe("two");
  });
  expect(web.document.activeElement?.closest("nav")?.getAttribute("aria-label")).toBe("Breadcrumb");
});

test("live refresh retains action focus and moves focus to main if its control disappears", async () => {
  const body = '<button id="queue-start-demo:TSK-0">Start task</button>';
  const web = fixture(body);
  const main = web.document.querySelector("main");
  if (!main) throw new Error("Missing main");
  main.id = "main";
  main.tabIndex = -1;
  web.document.querySelector<HTMLButtonElement>("main button")?.focus();
  web.fetch.mockResolvedValueOnce(updated(body));
  web.change();
  await vi.waitFor(() => {
    expect(web.document.activeElement?.id).toBe("queue-start-demo:TSK-0");
    expect(web.document.body.dataset.revision).toBe("two");
  });
  web.fetch.mockResolvedValueOnce(
    new Response('<body data-revision="three"><main id="main" tabindex="-1">Task already started</main></body>'),
  );
  web.events[0]?.dispatchEvent(new web.window.MessageEvent("revision", { data: "three" }));
  await vi.waitFor(() => {
    expect(web.document.activeElement?.id).toBe("main");
  });
});

test.each([true, false])("review notifications during a decision wait for its result (success %s)", async (success) => {
  const web = fixture(
    '<form data-action data-review><input name="path" value="ADR.md"><input name="digest" value="old"><button data-approve>Confirm</button></form>',
  );
  const form = web.document.querySelector("form");
  if (!form) throw new Error("Missing confirmation form");
  const response = deferredResponse();
  web.fetch
    .mockReturnValueOnce(response.response)
    .mockResolvedValueOnce(new Response(JSON.stringify({ navigationRevision: "two", documents: [], versions: [] })));
  form.dispatchEvent(new web.window.Event("submit", { bubbles: true, cancelable: true }));
  web.change();
  expect(web.fetch).toHaveBeenCalledTimes(1);
  response.finish(
    success
      ? new Response(JSON.stringify({ redirect: "/collections#done" }))
      : new Response(JSON.stringify({ error: "Save failed" }), { status: 409 }),
  );
  if (success) {
    await vi.waitFor(() => {
      expect(web.window.location.hash).toBe("#done");
    });
    expect(web.fetch).toHaveBeenCalledTimes(1);
  } else {
    await vi.waitFor(() => {
      expect(web.fetch.mock.calls[1]?.[0]).toEqual(expect.stringContaining("id=demo%3AADR-1"));
    });
  }
});

test("pending forms lock their submitted version, reject duplicate submission, and restore controls on failure", async () => {
  const web = fixture(
    '<form data-action data-editor><textarea name="contents">Human draft</textarea><input name="unchanged" value="Read only" readonly><input type="hidden" name="expected" value="old"><button>Save draft</button><button type="button" disabled>Unavailable</button></form>',
  );
  const form = web.document.querySelector("form"),
    editor = web.document.querySelector("textarea");
  if (!form || !editor) throw new Error("Missing editor");
  const response = deferredResponse();
  web.fetch.mockReturnValueOnce(response.response);
  form.dispatchEvent(new web.window.Event("submit", { bubbles: true, cancelable: true }));
  form.dispatchEvent(new web.window.Event("submit", { bubbles: true, cancelable: true }));
  expect(web.fetch).toHaveBeenCalledTimes(1);
  expect(editor.readOnly).toBe(true);
  expect(editor.disabled).toBe(false);
  expect(form.getAttribute("aria-busy")).toBe("true");
  expect(web.document.querySelector("button")?.disabled).toBe(true);
  const submitted = web.fetch.mock.calls[0]?.[1]?.body;
  if (!(submitted instanceof URLSearchParams)) throw new Error("Missing submitted form fields");
  expect(submitted.get("contents")).toBe("Human draft");
  expect(submitted.get("expected")).toBe("old");
  response.finish(new Response(JSON.stringify({ error: "The file changed; no draft was saved" }), { status: 409 }));
  await vi.waitFor(() => {
    expect(editor.readOnly).toBe(false);
    expect(form.hasAttribute("aria-busy")).toBe(false);
  });
  expect(editor.value).toBe("Human draft");
  expect(web.document.querySelector<HTMLInputElement>('input[name="unchanged"]')?.readOnly).toBe(true);
  expect(web.document.querySelector<HTMLButtonElement>('button[type="button"]')?.disabled).toBe(true);
  expect(web.document.getElementById("live-status")?.textContent).toContain("The file changed; no draft was saved");
});

test("opening review starts preparation once and leaves a failed preparation retryable", async () => {
  const web = fixture(
    '<form data-action data-review-prepare action="/actions/review-prepare"><input type="hidden" name="path" value="workbench/CHARTER.md"><input type="hidden" name="csrf" value="session"><button type="submit">Review file</button></form>',
  );
  web.fetch.mockResolvedValue(
    new Response(JSON.stringify({ error: "The file changed while preparing review" }), { status: 409 }),
  );
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.textContent).toContain(
      "The file changed while preparing review",
    );
  });
  expect(web.fetch).toHaveBeenCalledTimes(1);
  expect(web.fetch.mock.calls[0]?.[0]).toBe("http://localhost:8080/actions/review-prepare");
  const options = web.fetch.mock.calls[0]?.[1];
  expect(options?.method).toBe("POST");
  const body = options?.body;
  if (!(body instanceof URLSearchParams)) throw new Error("Missing preparation fields");
  expect(Object.fromEntries(body)).toEqual({ path: "workbench/CHARTER.md", csrf: "session" });
  expect(web.document.querySelector("button")?.disabled).toBe(false);
  const leaving = new web.window.Event("beforeunload", { cancelable: true });
  web.window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(false);
});

test("live pages automatically prepare each newly presented version once", async () => {
  const web = fixture("<p>Current task</p>"),
    preparation = (version: string) =>
      `<form data-action data-review-prepare action="/actions/review-prepare"><input name="path" type="hidden" value="workbench/tasks/TSK-00.md"><input name="expected" type="hidden" value="${version}"><button>Review plan</button></form>`;
  const unavailable = () =>
    new Response(JSON.stringify({ error: "Preparation failed; retry review" }), { status: 409 });
  web.fetch.mockResolvedValueOnce(updated(preparation("first"))).mockResolvedValueOnce(unavailable());
  web.change();
  await vi.waitFor(() => {
    expect(web.fetch).toHaveBeenCalledTimes(2);
  });
  expect(web.fetch.mock.calls[1]?.[1]?.method).toBe("POST");
  const request = web.fetch.mock.calls[1]?.[1]?.body;
  if (!(request instanceof URLSearchParams)) throw new Error("Missing preparation version");
  expect(request.get("expected")).toBe("first");
  await vi.waitFor(() => {
    expect(web.document.querySelector("button")?.disabled).toBe(false);
  });
  web.fetch.mockResolvedValueOnce(
    new Response(`<body data-revision="three"><main>${preparation("first")}</main></body>`),
  );
  web.events[0]?.dispatchEvent(new web.window.MessageEvent("revision", { data: "three" }));
  await vi.waitFor(() => {
    expect(web.document.body.dataset.revision).toBe("three");
  });
  expect(web.fetch).toHaveBeenCalledTimes(3);
  web.fetch
    .mockResolvedValueOnce(new Response(`<body data-revision="four"><main>${preparation("second")}</main></body>`))
    .mockResolvedValueOnce(unavailable());
  web.events[0]?.dispatchEvent(new web.window.MessageEvent("revision", { data: "four" }));
  await vi.waitFor(() => {
    expect(web.fetch).toHaveBeenCalledTimes(5);
  });
  const changed = web.fetch.mock.calls[4]?.[1]?.body;
  if (!(changed instanceof URLSearchParams)) throw new Error("Missing updated version");
  expect(changed.get("expected")).toBe("second");
});

test("a failed stateless action does not invent unsaved edits", async () => {
  const web = fixture('<form data-action><button type="submit">Start task</button></form>');
  const form = web.document.querySelector("form");
  if (!form) throw new Error("Missing action");
  web.fetch.mockResolvedValueOnce(
    new Response(JSON.stringify({ error: "Task was changed elsewhere" }), { status: 409 }),
  );
  form.dispatchEvent(new web.window.Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    expect(web.document.querySelector("button")?.disabled).toBe(false);
    expect(web.document.getElementById("live-status")?.hidden).toBe(false);
  });
  const leaving = new web.window.Event("beforeunload", { cancelable: true });
  web.window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(false);
});

test("record reference previews support focus, Escape, safe text, and live-node replacement", async () => {
  const web = fixture(
    '<a href="/records/demo:TSK-0" data-record-reference="demo:TSK-0" data-record-title="&lt;b&gt;Task&lt;/b&gt;" data-record-summary="A summary" aria-describedby="existing">Task</a>',
  );
  const link = web.document.querySelector<HTMLAnchorElement>("main a");
  link?.focus();
  const popup = web.document.querySelector<HTMLElement>('[role="tooltip"]');
  expect(popup?.hidden).toBe(false);
  expect(popup?.closest("main")).not.toBeNull();
  expect(popup?.textContent).toContain("demo:TSK-0");
  expect(popup?.textContent).toContain("<b>Task</b>");
  expect(popup?.querySelector("b")).toBeNull();
  expect(link?.getAttribute("aria-describedby")).toContain("existing record-reference-preview");
  link?.dispatchEvent(new web.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(popup?.hidden).toBe(true);
  expect(link?.getAttribute("aria-describedby")).toBe("existing");
  link?.blur();
  link?.focus();
  link?.remove();
  await Promise.resolve();
  expect(popup?.hidden).toBe(true);
  const main = web.document.querySelector("main");
  if (!main) throw new Error("missing fixture main");
  main.innerHTML =
    '<a href="/records/demo:ADR-1" data-record-reference="demo:ADR-1" data-record-title="Next record">Next</a>';
  await Promise.resolve();
  main.querySelector<HTMLAnchorElement>("a")?.focus();
  expect(popup?.isConnected).toBe(true);
  expect(popup?.closest("main")).toBe(main);
  expect(popup?.textContent).toContain("Next record");
  web.close();
  expect(web.document.querySelector('[role="tooltip"]')).toBeNull();
});

test("inventory events update measured cells without disturbing a focused action or unrelated draft", async () => {
  vi.useFakeTimers();
  const dom = new JSDOM(
    '<body data-project-hub data-events-url="/updates" data-inventory-url="/inventory" data-inventory-view="projects"><section data-cache-content data-inventory-url="/measurements?view=projects&amp;filter=all" data-cache-refreshing="true"><table><tbody data-cache-rows="projects"><tr data-cache-row="p"><td data-cache-cell="size" data-cache-members="[&quot;/cache&quot;]">10 B</td><td data-cache-cell="action"><button>Clear cache</button></td></tr><tr data-cache-row="z"><td data-cache-cell="name">Other project<details data-worktree-list><summary>1 worktree</summary><a href="/projects/worktree/">Worktree</a></details></td></tr></tbody></table><div data-cache-problems></div></section><input id="draft" value="unfinished"></body>',
    { url: "http://localhost:8080/projects", pretendToBeVisual: true },
  );
  const browser = dom.window as unknown as Window & typeof globalThis;
  const eventSources: EventTarget[] = [];
  class Events extends dom.window.EventTarget {
    constructor() {
      super();
      eventSources.push(this);
    }
    close = vi.fn();
  }
  Object.defineProperty(browser, "EventSource", { value: Events });
  const patch = (size: string, pending = false) => ({
    sections: {
      projects: `<tr data-cache-row="a"><td data-cache-cell="name">Added project</td></tr><tr data-cache-row="z"><td data-cache-cell="name">Other project<details data-worktree-list><summary>2 worktrees</summary><a href="/projects/worktree/">Worktree</a><a href="/projects/another/">Another worktree</a></details></td></tr><tr data-cache-row="p"><td data-cache-cell="size" data-cache-members="[&quot;/cache&quot;]"${pending ? ' data-cache-pending="true"' : ""}>${size}</td><td data-cache-cell="action"><button>Remove cache</button></td></tr>`,
    },
    problems: [],
    sizes: [],
    refreshing: pending,
  });
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json(patch("123 B")))
    .mockResolvedValueOnce(Response.json(patch("Calculating…", true)));
  Object.defineProperty(browser, "fetch", { value: fetch });
  const close = startBrowser(browser);
  try {
    const existingRows = [...browser.document.querySelectorAll("[data-cache-row]")];
    const rowOrder = () =>
      [...browser.document.querySelectorAll<HTMLElement>("[data-cache-row]")].map((row) => row.dataset.cacheRow);
    const button = browser.document.querySelector<HTMLButtonElement>("button");
    const worktrees = browser.document.querySelector("details");
    if (!worktrees) throw new Error("Missing worktree disclosure");
    worktrees.open = true;
    button?.focus();
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(fetch).not.toHaveBeenCalled();
    eventSources[0]?.dispatchEvent(new dom.window.Event("inventory"));
    await vi.advanceTimersByTimeAsync(150);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("http://localhost:8080/measurements?view=projects&filter=all");
    expect(browser.document.querySelector('[data-cache-cell="size"]')?.textContent).toBe("123 B");
    expect(browser.document.activeElement).toBe(button);
    expect(button?.textContent).toBe("Clear cache");
    expect(browser.document.querySelector("details")?.open).toBe(true);
    expect(browser.document.querySelector("details summary")?.textContent).toBe("2 worktrees");
    expect(rowOrder()).toEqual(["p", "z", "a"]);
    eventSources[0]?.dispatchEvent(
      new dom.window.MessageEvent("size", {
        data: JSON.stringify({ id: "/cache", state: "ready", bytes: 125, measuredAt: "2026-10-28T00:00:00Z" }),
      }),
    );
    eventSources[0]?.dispatchEvent(
      new dom.window.MessageEvent("size", {
        data: JSON.stringify({ id: "/cache", state: "ready", bytes: 250, measuredAt: "2026-10-28T00:00:00Z" }),
      }),
    );
    expect(browser.document.querySelector('[data-cache-cell="size"]')?.textContent).toBe("123 B");
    await vi.waitFor(() => {
      expect(browser.document.querySelector('[data-cache-cell="size"]')?.textContent).toBe("250 B");
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0]?.[0]).toBe("http://localhost:8080/measurements?view=projects&filter=all");

    const draft = browser.document.querySelector<HTMLInputElement>("#draft");
    draft?.focus();
    expect(browser.document.querySelector("button")?.textContent).toBe("Remove cache");
    expect(rowOrder()).toEqual(["a", "z", "p"]);
    expect(browser.document.querySelector('[data-cache-row="p"]')).toBe(existingRows[0]);
    expect(browser.document.querySelector('[data-cache-row="z"]')).toBe(existingRows[1]);
    eventSources[0]?.dispatchEvent(new dom.window.Event("inventory"));
    await vi.advanceTimersByTimeAsync(150);
    expect(browser.document.querySelector('[data-cache-cell="size"]')?.textContent).toBe("250 B");
    expect(browser.document.querySelector<HTMLInputElement>("#draft")).toBe(draft);
    expect(draft?.value).toBe("unfinished");
    expect(browser.document.querySelector("details")?.open).toBe(true);
  } finally {
    close();
    dom.window.close();
    vi.useRealTimers();
  }
});

test("project totals update independently and survive an older inventory response", async () => {
  vi.useFakeTimers();
  const first = "project-" + "a".repeat(24),
    second = "project-" + "b".repeat(24);
  const rows = (text: string) =>
    [first, second]
      .map(
        (id) =>
          `<tr data-cache-row="${id}"><td><span data-cache-cell="${id}-owned">${text}</span><span data-cache-cell="${id}-preview-owned">${text}</span></td></tr>`,
      )
      .join("");
  const dom = new JSDOM(
    `<body data-project-hub data-events-url="/updates"><section data-cache-content data-inventory-url="/inventory"><table><tbody data-cache-rows="projects">${rows("Calculating…")}</tbody></table></section></body>`,
    { url: "http://localhost:8080/projects", pretendToBeVisual: true },
  );
  const browser = dom.window as unknown as Window & typeof globalThis;
  const events = new dom.window.EventTarget();
  Object.defineProperty(browser, "EventSource", {
    value: function () {
      return Object.assign(events, { close: () => undefined });
    },
  });
  const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
    Response.json({
      revision: 1,
      sections: { projects: rows("900 B") },
      problems: [],
      sizes: [],
      refreshing: true,
    }),
  );
  Object.defineProperty(browser, "fetch", { value: fetch });
  const close = startBrowser(browser);
  const size = (id: string, suffix = "owned") =>
    browser.document.querySelector(`[data-cache-cell="${id}-${suffix}"]`)?.textContent;
  try {
    events.dispatchEvent(
      new dom.window.MessageEvent("project-size", {
        data: JSON.stringify({
          cell: `${first}-owned`,
          text: "0 B",
          title: "Measured filesystem estimate",
          revision: 2,
        }),
      }),
    );
    expect(size(first)).toBe("0 B");
    expect(size(first, "preview-owned")).toBe("0 B");
    expect(size(second)).toBe("Calculating…");
    expect(fetch).not.toHaveBeenCalled();
    events.dispatchEvent(new dom.window.Event("inventory"));
    await vi.advanceTimersByTimeAsync(150);
    expect(size(first)).toBe("0 B");
    expect(size(second)).toBe("900 B");
  } finally {
    close();
    dom.window.close();
    vi.useRealTimers();
  }
});

test.each(["data-action", 'action="/records"'])(
  "typing into a %s form while a live response is pending preserves the draft and current DOM",
  async (attributes) => {
    const web = fixture(
      `<form ${attributes}><label>Repository<input id="repository" name="source" value="original"></label></form>`,
    );
    const pending = deferredResponse();
    web.fetch.mockReturnValue(pending.response);
    web.change();
    expect(web.fetch).toHaveBeenCalledOnce();
    const input = web.document.querySelector("input");
    if (!input) throw new Error("missing form input");
    input.value = "human draft";
    input.dispatchEvent(new web.window.Event("input", { bubbles: true }));
    pending.finish(updated("<p>Replacement page</p>"));
    await vi.waitFor(() => {
      expect(web.document.getElementById("live-status")?.textContent).toContain("draft is preserved");
    });
    expect(web.document.querySelector("input")).toBe(input);
    expect(input.value).toBe("human draft");
    expect(web.document.querySelector("main")?.textContent).not.toContain("Replacement page");
  },
);
test("cleanup aborts pending reads and never publishes a late response", async () => {
  const web = fixture("<p>Original page</p>");
  const pending = deferredResponse();
  web.fetch.mockReturnValue(pending.response);
  web.change();
  web.close();
  pending.finish(updated("<p>Late page</p>"));
  await pending.response;
  await Promise.resolve();
  expect(web.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(web.events[0]?.closed).toBe(true);
  expect(web.document.querySelector("main")?.textContent).toBe("Original page");
});
const row = (number: number) =>
  `<a href="/records/demo:TSK-${number.toString(36).toUpperCase()}" data-record-id="demo:TSK-${number.toString(36).toUpperCase()}">Task ${String(number)}</a>`;
const list = (start: number, count: number) =>
  `<div id="record-previous"></div><div id="record-list" data-list-revision="one"><section class="panel">${Array.from({ length: count }, (_, index) => row(start + index)).join("")}</section></div><div id="record-loader"><a data-load-more href="/records?type=TSK&after=demo:TSK-8B&cursor_revision=one">Load more</a></div><p id="record-loading-status" role="status"></p>`;
test("automatic loading preserves focused rows, while explicit loading bounds the DOM and retains a navigable range", async () => {
  const web = fixture(list(0, 300));
  web.window.history.replaceState(null, "", "/records?type=TSK");
  const first = web.document.querySelector<HTMLAnchorElement>("[data-record-id]");
  first?.focus();
  web.observers.at(-1)?.fire();
  expect(web.fetch).not.toHaveBeenCalled();
  web.fetch.mockResolvedValue(updated(list(300, 100)));
  const loader = web.document.querySelector<HTMLAnchorElement>("[data-load-more]");
  loader?.dispatchEvent(new web.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    expect(web.document.querySelector('[data-record-id="demo:TSK-B3"]')).not.toBeNull();
  });
  const rows = web.document.querySelectorAll("[data-record-id]");
  expect(rows.length).toBe(300);
  expect(rows[0]?.textContent).toBe("Task 100");
  expect(web.document.activeElement?.textContent).toBe("Task 300");
  expect(new URL(web.window.location.href).searchParams.get("after")).toBe("demo:TSK-2R");
  expect(new URL(web.window.location.href).searchParams.get("through")).toBe("demo:TSK-B3");
  expect(web.document.querySelector("#record-previous a")?.getAttribute("href")).toContain("before=demo%3ATSK-2S");
});
test("a keyboard focus move during a batch request prevents eviction of the focused row", async () => {
  const web = fixture(list(0, 300));
  const pending = deferredResponse();
  web.fetch.mockReturnValue(pending.response);
  web.observers.at(-1)?.fire();
  const first = web.document.querySelector<HTMLAnchorElement>("[data-record-id]");
  first?.focus();
  pending.finish(updated(list(300, 100)));
  await vi.waitFor(() => {
    expect(web.document.getElementById("record-list")?.hasAttribute("aria-busy")).toBe(false);
  });
  expect(web.document.activeElement).toBe(first);
  expect(web.document.querySelectorAll("[data-record-id]").length).toBe(300);
  expect(web.document.querySelector('[data-record-id="demo:TSK-B3"]')).toBeNull();
});

test("source branches retain disclosure state across navigation and support keyboard traversal", async () => {
  const web = fixture("<p>Records</p>");
  web.close();
  const source = web.document.createElement("nav");
  source.dataset.sourceNavigation = "";
  source.innerHTML =
    '<ul><li><div class="source-row"><button data-source-toggle="root" data-source-default="true" aria-controls="root-children" aria-expanded="true">Toggle root</button><a class="source-link" href="/?scope=root">GraphAI</a></div><ul id="root-children"><li><div class="source-row"><button data-source-toggle="constructor" aria-controls="child-children" aria-expanded="true">Toggle child</button><a class="source-link" href="/?scope=child">GraphMP</a></div><ul id="child-children"><li><div class="source-row"><a class="source-link" href="/?scope=leaf">Solver</a></div></li></ul></li></ul></li></ul>';
  web.document.body.prepend(source);
  const { startSourceNavigation } = await import("../../../src/server/browser/source-client.ts");
  const { BrowserSession } = await import("../../../src/server/browser/browser-session.ts");
  const controller = startSourceNavigation(new BrowserSession(web.window as unknown as Window & typeof globalThis));
  resources.push({ close: controller.close });
  const child = source.querySelector<HTMLAnchorElement>('a[href="/?scope=child"]');
  const nested = web.document.getElementById("child-children");
  expect(nested?.hidden).toBe(true);
  child?.focus();
  child?.dispatchEvent(new web.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(nested?.hidden).toBe(false);
  controller.refresh();
  expect(nested?.hidden).toBe(false);
  child?.dispatchEvent(new web.window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  expect(web.document.activeElement?.textContent).toBe("Solver");
  web.document.activeElement?.dispatchEvent(
    new web.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
  );
  expect(web.document.activeElement).toBe(child);
  child?.dispatchEvent(new web.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  expect(nested?.hidden).toBe(true);
  controller.refresh();
  expect(nested?.hidden).toBe(true);

  controller.close();
  const nextSource = source.cloneNode(true) as HTMLElement;
  const nextToggle = nextSource.querySelector<HTMLButtonElement>('[data-source-toggle="constructor"]');
  const nextChildren = nextSource.querySelector<HTMLUListElement>("#child-children");
  if (!nextToggle || !nextChildren) throw new Error("Missing child source fixtures");
  nextToggle.dataset.sourceActive = "true";
  nextToggle.setAttribute("aria-expanded", "true");
  nextChildren.hidden = false;
  source.replaceWith(nextSource);
  const nextController = startSourceNavigation(new BrowserSession(web.window as unknown as Window & typeof globalThis));
  resources.push({ close: nextController.close });
  expect(nextToggle.getAttribute("aria-expanded")).toBe("false");
  expect(nextChildren.hidden).toBe(true);
});

test("the collection management link and child sources participate in keyboard navigation", async () => {
  const web = fixture("<p>Records</p>");
  web.close();
  const nav = web.document.createElement("nav");
  nav.dataset.sourceNavigation = "";
  nav.innerHTML =
    '<ul><li><div class="source-row"><a class="source-link" href="/?scope=root">Root</a></div></li><li><div class="source-row"><button data-source-toggle="collections:" data-source-default="true" aria-controls="collection-children" aria-expanded="true">Toggle collections</button><a class="source-link" href="/collections">Collections</a></div><ul id="collection-children"><li><div class="source-row"><a class="source-link" href="/?collection=company">company</a></div></li></ul></li></ul>';
  web.document.body.prepend(nav);
  const { startSourceNavigation } = await import("../../../src/server/browser/source-client.ts");
  const { BrowserSession } = await import("../../../src/server/browser/browser-session.ts");
  const controller = startSourceNavigation(new BrowserSession(web.window as unknown as Window & typeof globalThis));
  resources.push({ close: controller.close });
  const toggle = nav.querySelector("button"),
    leaf = nav.querySelector<HTMLAnchorElement>('a[href="/?collection=company"]');
  toggle?.focus();
  toggle?.dispatchEvent(new web.window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  expect(web.document.activeElement).toBe(leaf);
  leaf?.dispatchEvent(new web.window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  expect(web.document.activeElement).toBe(nav.querySelector('a[href="/collections"]'));
});

test("connection recovery clears its own notice while preserving a failed refresh", async () => {
  const web = fixture("<p>Last complete view</p>");
  web.events[0]?.onerror?.();
  expect(web.document.getElementById("live-status")?.textContent).toContain("connection interrupted");
  web.events[0]?.dispatchEvent(new web.window.Event("open"));
  expect(web.document.getElementById("live-status")?.hidden).toBe(true);
  web.fetch.mockRejectedValueOnce(new Error("unavailable read"));
  web.change();
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.textContent).toContain("Live refresh failed");
  });
  web.events[0]?.onerror?.();
  web.events[0]?.dispatchEvent(new web.window.Event("open"));
  expect(web.document.getElementById("live-status")?.hidden).toBe(false);
  expect(web.document.getElementById("live-status")?.textContent).toContain("unavailable read");
});

test("a rejected save shows its precise cause above the retained-draft warning", async () => {
  const web = fixture(
    '<form data-action data-editor><textarea name="contents">Original</textarea><button type="submit">Save draft</button></form>',
  );
  delete web.document.body.dataset.readingNavigationUrl;
  const form = web.document.querySelector("form"),
    editor = web.document.querySelector("textarea");
  if (!form || !editor) throw new Error("Missing editor fixture");
  editor.value = "Human draft";
  editor.dispatchEvent(new web.window.Event("input", { bubbles: true }));
  web.change();
  expect(web.document.getElementById("live-status")?.textContent).toContain("draft is preserved");
  web.fetch.mockResolvedValueOnce(
    new Response(JSON.stringify({ error: "file changed since this editor opened; your draft was not saved" }), {
      status: 409,
    }),
  );
  form.dispatchEvent(new web.window.Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.textContent).toContain("file changed since this editor opened");
  });
  expect(editor.value).toBe("Human draft");
  web.events[0]?.dispatchEvent(
    new web.window.MessageEvent("freshness", { data: JSON.stringify({ refreshing: false, problem: "" }) }),
  );
  expect(web.document.getElementById("live-status")?.textContent).toContain("file changed since this editor opened");
});

test("retrying workspace acquisition preserves the current editor and unsaved-change protection", async () => {
  const web = fixture('<form data-action data-editor><textarea name="contents">draft</textarea></form>');
  const banner = web.document.getElementById("live-status"),
    form = web.document.createElement("form");
  form.setAttribute("data-action", "");
  form.setAttribute("data-workspace-retry", "");
  form.action = "/actions/workspace-retry";
  form.innerHTML = '<button type="submit">Retry refresh</button>';
  banner?.append(form);
  const editor = web.document.querySelector("textarea");
  if (!editor) throw new Error("Missing editor");
  editor.value = "unsaved edit";
  editor.dispatchEvent(new web.window.Event("input", { bubbles: true }));
  web.fetch.mockResolvedValueOnce(
    new Response(JSON.stringify({ redirect: "/" }), { headers: { "content-type": "application/json" } }),
  );
  form.dispatchEvent(new web.window.Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    expect(web.fetch).toHaveBeenCalledTimes(1);
  });
  await vi.waitFor(() => {
    expect(form.querySelector("button")?.disabled).toBe(false);
  });
  expect(editor.value).toBe("unsaved edit");
  const unload = new web.window.Event("beforeunload", { cancelable: true });
  web.window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);
});

test("task loading appends batches, preserves expanded parents and focus, and restores its browser range", async () => {
  const node = (id: string) =>
    `<li data-task-node="${id}"><article data-record-id="${id}" tabindex="-1">${id}</article></li>`;
  const window = (nodes: string, more = true) =>
    `<div data-task-window="roots" data-list-revision="one"><ul data-task-items>${nodes}</ul><div data-task-loader>${more ? '<a href="/records?type=TSK&after=demo:TSK-0" data-task-more>Load more</a>' : ""}</div></div>`;
  const branch =
    '<details data-task-branch="demo:TSK-0" open><summary>Subtasks</summary><div data-task-window="demo:TSK-0"><ul data-task-items>' +
    node("demo:TSK-2") +
    "</ul></div></details>";
  const web = fixture(window(node("demo:TSK-0").replace("</li>", branch + "</li>")));
  web.window.history.replaceState(null, "", "/records?type=TSK");
  web.fetch.mockResolvedValue(updated(window(node("demo:TSK-1"), false)));
  const parent = web.document.querySelector("details");
  const loader = web.document.querySelector<HTMLAnchorElement>("[data-task-more]");
  loader?.focus();
  loader?.dispatchEvent(new web.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    expect(web.document.querySelector('[data-task-node="demo:TSK-1"]')).not.toBeNull();
  });
  expect(web.document.querySelector("details")).toBe(parent);
  expect(parent?.open).toBe(true);
  expect(web.document.activeElement?.textContent).toBe("demo:TSK-1");
  const url = new URL(web.window.location.href);
  expect(url.searchParams.get("through")).toBe("demo:TSK-1");
  expect(JSON.parse(url.searchParams.get("task_windows") ?? "{}")).toEqual({ "demo:TSK-0": "demo:TSK-2" });
});

test("review continuation appends within a task and adds the next project section in order", async () => {
  const group = (name: string, rows: string) =>
    `<section data-task-group="${name}"><div data-task-group-items>${rows}</div></section>`;
  const row = (id: string) => `<div data-task-node="${id}">${id}</div>`;
  const reviewWindow = (rows: string, through: string, loader = "") =>
    `<div data-task-window="workflow-reviews" data-list-revision="review" data-task-through="${through}">
      <div data-task-items>${rows}</div><div data-task-loader>${loader}</div>
    </div>`;
  const web = fixture(
    reviewWindow(
      group("root", group("task-1", row("document"))),
      "document",
      '<a data-task-more href="/reviews?phase=reviews&after=document">Load more</a>',
    ),
  );
  const document = web.document.querySelector('[data-task-node="document"]');
  web.fetch.mockResolvedValue(
    updated(
      reviewWindow(group("root", group("task-1", row("outcome"))) + group("app", group("working", row("adr"))), "adr"),
    ),
  );
  web.document
    .querySelector("[data-task-more]")
    ?.dispatchEvent(new web.window.MouseEvent("click", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => {
    const root = web.document.querySelector('[data-task-group="root"]');
    expect(root?.querySelectorAll('[data-task-group="task-1"]')).toHaveLength(1);
    expect(root?.querySelector('[data-task-node="document"]')).toBe(document);
    expect(root?.querySelector('[data-task-node="outcome"]')).not.toBeNull();
    expect(root?.nextElementSibling?.querySelector('[data-task-node="adr"]')).not.toBeNull();
  });
  expect(JSON.parse(new URL(web.window.location.href).searchParams.get("task_windows") ?? "{}")).toEqual({
    "workflow-reviews": "adr",
  });
});

test.each(["siblings", "nested"])(
  "a task batch beyond the remaining DOM budget leaves a working ordinary navigation link (%s)",
  async (shape) => {
    const node = (number: number) => `<li data-task-node="${String(number)}">${String(number)}</li>`;
    const tree = (nodes: string) =>
      `<div data-task-window="roots" data-list-revision="one"><ul data-task-items>${nodes}</ul><div data-task-loader><a data-task-more href="/records?type=TSK&after=last">Load more</a></div></div>`;
    const web = fixture(tree(Array.from({ length: 299 }, (_, index) => node(index)).join("")));
    const extra =
      shape === "siblings" ? node(299) + node(300) : node(299).replace("</li>", "<ul>" + node(300) + "</ul></li>");
    web.fetch.mockResolvedValue(updated(tree(extra)));
    const link = web.document.querySelector<HTMLAnchorElement>("[data-task-more]");
    link?.dispatchEvent(new web.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => {
      expect(link?.hasAttribute("data-task-navigate")).toBe(true);
    });
    expect(web.document.querySelectorAll("[data-task-node]")).toHaveLength(299);
    let intercepted = true;
    web.document.addEventListener(
      "click",
      (event) => {
        intercepted = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    link?.dispatchEvent(new web.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(intercepted).toBe(false);
    expect(web.fetch).toHaveBeenCalledOnce();
  },
);

test("live task refresh drops obsolete admission cursors and offers a fresh range after removal", async () => {
  const web = fixture('<div data-task-window="roots"><p>Existing tasks</p></div>');
  web.window.history.replaceState(null, "", "/records?type=TSK&after=removed&through=old&cursor_revision=one");
  web.fetch.mockResolvedValueOnce(new Response("Task window changed", { status: 409 }));
  web.change();
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.textContent).toContain("Live refresh failed");
  });
  const request = web.fetch.mock.calls[0]?.[0];
  if (typeof request !== "string") throw new Error("Missing status request URL");
  expect(new URL(request).searchParams.has("cursor_revision")).toBe(false);
  expect(web.document.querySelector<HTMLAnchorElement>("#live-status a")?.search).toBe("?type=TSK");
  expect(web.document.querySelector("main")?.textContent).toContain("Existing tasks");
});

test("live compatibility metadata preserves the presented proposal and retires its decision controls", async () => {
  const policy = "a".repeat(64),
    id = "b".repeat(64);
  const web = fixture(
    `<p id="proposal">Original proposed resolution.</p><form data-resolution><input name="policy_digest" value="${policy}"><input name="finding" value="${id}"><button data-approve>Approve resolution</button></form>`,
  );
  web.fetch.mockResolvedValueOnce(
    new Response(JSON.stringify({ navigationRevision: "two", documents: [], policy_digest: policy, findings: [] })),
  );
  web.change();
  await vi.waitFor(() => {
    expect(web.document.querySelector<HTMLButtonElement>("[data-approve]")?.disabled).toBe(true);
  });
  expect(web.document.getElementById("proposal")?.textContent).toBe("Original proposed resolution.");
  expect(web.fetch.mock.calls[0]?.[0]).toEqual(expect.stringContaining("compatibility=1"));
  expect(web.document.getElementById("live-status")?.textContent).toContain("finding changed or was reviewed");
});

test("completion of one form preserves unsaved entries in another form", async () => {
  const web = fixture(
    '<form data-action id="start"><button type="submit">Start task</button></form><form data-action id="reason"><input name="reason" value=""><button type="submit">Block task</button></form>',
  );
  const response = deferredResponse();
  web.fetch.mockReturnValueOnce(response.response);
  web.document
    .getElementById("start")
    ?.dispatchEvent(new web.window.Event("submit", { bubbles: true, cancelable: true }));
  const input = web.document.querySelector<HTMLInputElement>('input[name="reason"]');
  if (!input) throw new Error("Missing second form input");
  input.value = "Human reasoning still being written";
  input.dispatchEvent(new web.window.Event("input", { bubbles: true }));
  response.finish(new Response(JSON.stringify({ redirect: "/work" })));
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.textContent).toContain(
      "Other unsaved form entries are preserved",
    );
  });
  expect(input.value).toBe("Human reasoning still being written");
  expect(input.readOnly).toBe(false);
  const leaving = new web.window.Event("beforeunload", { cancelable: true });
  web.window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(true);
});

test("live renaming updates the project header while preserving a typed search", async () => {
  const web = fixture("<p>Original content</p>");
  const header = web.document.createElement("header");
  header.className = "topbar";
  header.innerHTML =
    '<a class="project-switch" href="/projects"><span>Old project name</span></a><form role="search"><input id="query" value=""></form>';
  web.document.querySelector("main")?.before(header);
  const input = web.document.getElementById("query") as HTMLInputElement;
  input.value = "A search still being typed";
  input.focus();
  web.fetch.mockResolvedValueOnce(
    new Response(
      '<body data-revision="two"><header class="topbar"><a class="project-switch" href="/projects"><span>New project name</span></a><form role="search"><input id="query" value=""></form></header><main>Refreshed content</main></body>',
    ),
  );
  web.change();
  await vi.waitFor(() => {
    expect(web.document.querySelector(".project-switch")?.textContent).toBe("New project name");
  });
  expect(web.document.getElementById("query")).toBe(input);
  expect(input.value).toBe("A search still being typed");
  expect(web.document.activeElement).toBe(input);
});

function fileDiffPlaceholder(path: string, automatic = true) {
  return `<div data-file-diff data-file-path="${path}" data-file-commit="one"><a data-file-diff-link ${automatic ? "data-file-diff-auto" : ""} href="/delivery?commit=one&path=${path}&load=1">Load diff</a></div>`;
}

function diffBatch(contents: string, next = "") {
  return updated(`<div data-file-diff-result="one" data-file-diff-batch="${next}">${contents}</div>`);
}

test("small file diffs load in sequential batches without scrolling or changing focus", async () => {
  const first = deferredResponse(),
    second = deferredResponse(),
    fetch = vi.fn<typeof globalThis.fetch>().mockReturnValueOnce(first.response).mockReturnValueOnce(second.response),
    web = fixture(
      '<input id="keep-focus"><div id="commit-file-list" data-commit="one" data-file-diff-batch="/delivery?batch=1">' +
        fileDiffPlaceholder("a.ts") +
        fileDiffPlaceholder("b.py") +
        fileDiffPlaceholder("c.md") +
        fileDiffPlaceholder("large.txt", false) +
        "</div>",
      fetch,
    );
  const focus = web.document.getElementById("keep-focus");
  focus?.focus();
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/delivery?batch=1"]);
  first.finish(
    diffBatch(
      '<div data-file-diff data-file-path="a.ts" data-file-commit="one">First source</div>' +
        '<div data-file-diff data-file-path="b.py" data-file-commit="one">Second source</div>',
      "/delivery?batch=2",
    ),
  );
  await vi.waitFor(() => {
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/delivery?batch=1", "/delivery?batch=2"]);
    expect(web.document.querySelector('[data-file-path="a.ts"]')?.textContent).toBe("First source");
    expect(web.document.querySelector('[data-file-path="b.py"]')?.textContent).toBe("Second source");
  });
  second.finish(diffBatch('<div data-file-diff data-file-path="c.md" data-file-commit="one">Third source</div>'));
  await vi.waitFor(() => {
    expect(web.document.querySelector('[data-file-path="c.md"]')?.textContent).toBe("Third source");
  });
  expect(web.document.activeElement).toBe(focus);
  expect(web.document.querySelector('[data-file-path="large.txt"]')?.textContent).toBe("Load diff");
  expect(web.window.location.search).toBe("");
});

test("an unavailable batch leaves its files manually retryable", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockRejectedValueOnce(new Error("Network unavailable")),
    web = fixture(
      '<div id="commit-file-list" data-commit="one" data-file-diff-batch="/delivery?batch=1">' +
        fileDiffPlaceholder("a.ts") +
        "</div>",
      fetch,
    );
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.textContent).toContain("Network unavailable");
  });
  expect(web.document.querySelector("[data-file-diff-batch]")).toBeNull();
  fetch.mockResolvedValueOnce(
    updated(
      '<div data-file-diff data-file-path="a.ts" data-file-commit="one"><section class="file-diff-scroll" tabindex="0">Recovered source</section></div>',
    ),
  );
  web.document.querySelector<HTMLAnchorElement>("[data-file-diff-link]")?.click();
  await vi.waitFor(() => {
    expect(web.document.activeElement?.textContent).toBe("Recovered source");
  });
  expect(fetch).toHaveBeenCalledTimes(2);
});

test("page restoration resumes an interrupted batch at the same continuation", async () => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementationOnce(
    (_url, options) =>
      new Promise<Response>((_resolve, reject) => {
        options?.signal?.addEventListener(
          "abort",
          () => {
            reject(new Error("Aborted"));
          },
          { once: true },
        );
      }),
  );
  const web = fixture(
    '<div id="commit-file-list" data-commit="one" data-file-diff-batch="/delivery?batch=1">' +
      fileDiffPlaceholder("a.ts") +
      "</div>",
    fetch,
  );
  web.window.dispatchEvent(new web.window.PageTransitionEvent("pagehide"));
  expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  fetch.mockResolvedValueOnce(
    diffBatch('<div data-file-diff data-file-path="a.ts" data-file-commit="one">Restored source</div>'),
  );
  web.window.dispatchEvent(new web.window.PageTransitionEvent("pageshow"));
  await vi.waitFor(() => {
    expect(web.document.querySelector("[data-file-diff]")?.textContent).toBe("Restored source");
  });
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/delivery?batch=1", "/delivery?batch=1"]);
});

test("file filtering searches complete paths and reveals matching folders without discarding their collapsed state", () => {
  const web = fixture(
    '<label hidden data-commit-filter>Filter<input data-commit-file-filter></label><ul><li data-commit-directory><details><summary>src</summary><ul><li data-commit-file-path="src/Alpha.ts">Alpha</li></ul></details></li><li data-commit-directory><details><summary>docs</summary><ul><li data-commit-file-path="docs/Beta.md">Beta</li></ul></details></li></ul>',
  );
  const input = web.document.querySelector<HTMLInputElement>("[data-commit-file-filter]");
  if (!input) throw new Error("Missing file filter");
  input.value = "SRC/ALPHA";
  input.dispatchEvent(new web.window.Event("input", { bubbles: true }));
  const folders = [...web.document.querySelectorAll<HTMLElement>("[data-commit-directory]")];
  expect(folders[0]?.hidden).toBe(false);
  expect(folders[1]?.hidden).toBe(true);
  expect(folders[0]?.querySelector("details")?.open).toBe(true);
  input.value = "";
  input.dispatchEvent(new web.window.Event("input", { bubbles: true }));
  expect(folders.every((folder) => !folder.hidden)).toBe(true);
  expect(folders[0]?.querySelector("details")?.open).toBe(false);
});

test("file diff expansion preserves neighboring files, navigation, cold URLs, focus, and retry after a failed request", async () => {
  const body =
      '<nav class="commit-navigation"><label hidden data-commit-filter>Filter<input data-commit-file-filter></label><div class="commit-navigation-list"><ul><li data-commit-file-path="Alpha.ts">Alpha</li><li data-commit-file-path="Beta.md">Beta</li></ul></div></nav><div data-file-diff data-file-path="Alpha.ts" data-file-commit="one"><a data-file-diff-link href="/collections?commit=one&path=Alpha.ts&context=0%3A0%3A20">Expand context</a><p>Old source</p></div><div id="neighbor">Other open file</div>',
    web = fixture(body),
    neighbor = web.document.getElementById("neighbor"),
    navigation = web.document.querySelector(".commit-navigation-list"),
    link = web.document.querySelector<HTMLAnchorElement>("[data-file-diff-link]");
  web.window.history.replaceState({}, "", "/collections?commit=one&path=Alpha.ts");
  const input = web.document.querySelector<HTMLInputElement>("[data-commit-file-filter]");
  if (!input || !link) throw new Error("Missing file controls");
  expect(input.parentElement?.hidden).toBe(false);
  input.value = "ALPHA";
  input.dispatchEvent(new web.window.Event("input", { bubbles: true }));
  expect(web.document.querySelector<HTMLElement>('[data-commit-file-path="Beta.md"]')?.hidden).toBe(true);
  web.fetch.mockResolvedValueOnce(new Response("Unavailable", { status: 503 }));
  link.click();
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.hidden).toBe(false);
  });
  expect(web.document.querySelector("[data-file-diff]")?.textContent).toContain("Old source");
  web.fetch.mockResolvedValueOnce(
    updated(
      '<div data-file-diff data-file-path="Alpha.ts" data-file-commit="one"><div class="file-diff-scroll" tabindex="0">Expanded source</div></div>',
    ),
  );
  link.click();
  await vi.waitFor(() => {
    expect(web.document.querySelector("[data-file-diff]")?.textContent).toBe("Expanded source");
  });
  expect(web.document.getElementById("neighbor")).toBe(neighbor);
  expect(navigation).not.toBeNull();
  expect(web.document.querySelector(".commit-navigation-list")).toBe(navigation);
  expect(web.document.activeElement?.className).toBe("file-diff-scroll");
  expect(new URL(web.window.location.href).searchParams.get("context")).toBe("0:0:20");
  expect(web.document.getElementById("live-status")?.hidden).toBe(true);
});

test("file diff expansion rejects a mismatched commit and aborts late publication on page cleanup", async () => {
  const web = fixture(
      '<div data-file-diff data-file-path="a.ts" data-file-commit="one"><a data-file-diff-link href="/collections?commit=one&path=a.ts&load=1">Load diff</a><p>Keep source</p></div>',
    ),
    link = web.document.querySelector<HTMLAnchorElement>("[data-file-diff-link]");
  if (!link) throw new Error("Missing file link");
  web.fetch.mockResolvedValueOnce(
    updated('<div data-file-diff data-file-path="a.ts" data-file-commit="two">Wrong source</div>'),
  );
  link.click();
  await vi.waitFor(() => {
    expect(web.document.getElementById("live-status")?.textContent).toContain("comparison changed");
  });
  expect(web.document.querySelector("[data-file-diff]")?.textContent).toContain("Keep source");
  const late = deferredResponse();
  web.fetch.mockReturnValueOnce(late.response);
  link.click();
  const signal = web.fetch.mock.calls.at(-1)?.[1]?.signal;
  web.close();
  expect(signal?.aborted).toBe(true);
  late.finish(updated('<div data-file-diff data-file-path="a.ts" data-file-commit="one">Late source</div>'));
  await Promise.resolve();
  await Promise.resolve();
  expect(web.document.querySelector("[data-file-diff]")?.textContent).toContain("Keep source");
});

test("checkout changes do not replace an immutable commit inspection or discard its expanded context", async () => {
  const web = fixture(
      "<div data-document-source='commit' data-commit-inspection><p>Expanded historical file</p></div>",
    ),
    main = web.document.querySelector("main");
  web.document.body.dataset.readingNavigationUrl = "/versions?navigation=history";
  web.fetch.mockResolvedValue(Response.json({ navigationRevision: "new", documents: [] }));
  web.change();
  await expect.poll(() => web.fetch.mock.calls.length).toBe(1);
  expect(web.document.querySelector("main")).toBe(main);
  expect(web.document.getElementById("live-status")?.hidden).toBe(true);
});

test("hidden project tabs release streams after a grace period except for background notifications", () => {
  vi.useFakeTimers();
  try {
    const tabs = Array.from({ length: 5 }, () => fixture("<p>Reading</p>"));
    for (const [index, tab] of tabs.entries()) {
      if (index === 0) continue;
      if (index === 1) {
        Object.defineProperty(tab.window, "isSecureContext", { value: true });
        Object.defineProperty(tab.window, "Notification", { value: Object.assign(vi.fn(), { permission: "granted" }) });
      }
      Object.defineProperty(tab.document, "visibilityState", { configurable: true, value: "hidden" });
      tab.document.dispatchEvent(new tab.window.Event("visibilitychange"));
    }
    vi.advanceTimersByTime(29000);
    const streams = () => tabs.map((tab) => tab.events.filter((event) => !event.closed).length);
    expect(streams()).toEqual([1, 1, 1, 1, 1]);
    vi.advanceTimersByTime(1001);
    expect(streams()).toEqual([1, 1, 0, 0, 0]);
    for (const tab of tabs.slice(1)) {
      Object.defineProperty(tab.document, "visibilityState", { value: "visible" });
      tab.document.dispatchEvent(new tab.window.Event("visibilitychange"));
    }
    expect(streams()).toEqual([1, 1, 1, 1, 1]);
    expect(tabs.map((tab) => tab.events.length)).toEqual([1, 1, 2, 2, 2]);
  } finally {
    vi.useRealTimers();
  }
});
