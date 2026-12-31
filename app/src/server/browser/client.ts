import { startReadingReviews } from "./reading-review-client.js";
import { startFileDifferences } from "./file-diff-client.js";
import { startCommitFiles } from "./commit-files-client.js";
import { startLocalTimes } from "./date-time-client.js";
import { startTaskTreeLoading } from "./task-tree-client.js";
import { BrowserSession, type Browser } from "./browser-session.js";
import { startFormActions } from "./form-client.js";
import { startHubUpdates } from "./hub-client.js";
import { startRecordLoading } from "./list-client.js";
import { captureLiveRegions, startLiveUpdates } from "./live-client.js";
import { startReferencePreviews } from "./reference-client.js";
import { startSourceNavigation } from "./source-client.js";
import { startCardNavigation } from "./card-client.js";
import { startDiagrams } from "./diagram-client.js";
import { startDocumentGutters } from "./document-gutter.js";

/** Progressive enhancement controllers share read coordination while retaining distinct resource ownership. */
interface DraftState {
  dirty: boolean;
  formDraft: boolean;
  staleDraft: boolean;
}
function startPage(
  browser: Browser,
  state: { draft?: DraftState },
  regions: ReturnType<typeof captureLiveRegions>,
): () => void {
  const closeTimes = startLocalTimes(browser);
  if (browser.document.body.hasAttribute("data-project-hub")) {
    const closeHub = startHubUpdates(browser);
    return () => {
      closeHub();
      closeTimes();
    };
  }
  const session = new BrowserSession(browser);
  if (state.draft) {
    Object.assign(session, state.draft);
    if (state.draft.staleDraft) session.preserveDraft();
  }
  const records = startRecordLoading(session);
  const taskTree = startTaskTreeLoading(session);
  const commits = startCommitFiles(session);
  const differences = startFileDifferences(session);
  const sources = startSourceNavigation(session);
  const diagrams = startDiagrams(browser);
  const forms = startFormActions(session);
  const gutters = startDocumentGutters(browser);
  const closeReading = startReadingReviews(session, gutters.repaintFor);
  const closeLive = startLiveUpdates(
    session,
    regions,
    () => {
      records.watch();
      taskTree.watch();
      commits.watch();
      differences.watch();
      sources.refresh();
      diagrams.watch();
      gutters.watch();
      forms.watch();
    },
    sources.refresh,
  );
  const closeAttachments = startAttachments(session);
  const closeReferences = startReferencePreviews(session);
  const closeCards = startCardNavigation(session);
  return () => {
    state.draft = { dirty: session.dirty, formDraft: session.formDraft, staleDraft: session.staleDraft };
    session.close();
    closeTimes();
    closeLive();
    sources.close();
    records.close();
    taskTree.close();
    commits.close();
    differences.close();
    forms.close();
    closeReading();
    gutters.close();
    closeAttachments();
    closeReferences();
    closeCards();
    diagrams.close();
  };
}
export function startBrowser(browser: Browser): () => void {
  const state: { draft?: DraftState } = {},
    regions = captureLiveRegions(browser.document);
  let cleanup: (() => void) | undefined = startPage(browser, state, regions);
  const hide = () => {
    cleanup?.();
    cleanup = undefined;
  };
  const show = () => {
    cleanup ??= startPage(browser, state, regions);
  };
  browser.addEventListener("pagehide", hide);
  browser.addEventListener("pageshow", show);
  return () => {
    browser.removeEventListener("pagehide", hide);
    browser.removeEventListener("pageshow", show);
    hide();
  };
}
if (typeof window !== "undefined") startBrowser(window);

function startAttachments({ browser, document }: BrowserSession) {
  let pending: AbortController | undefined;
  async function load(button: HTMLButtonElement, pane: HTMLElement, url: string) {
    const request = new browser.AbortController();
    pending = request;
    const cell = pane.querySelector("td");
    if (!cell) return;
    cell.textContent = "Loading preview…";
    try {
      const response = await browser.fetch(url, { signal: request.signal });
      if (!response.ok) throw new Error("Unable to preview evidence");
      const page = new browser.DOMParser().parseFromString(await response.text(), "text/html");
      if (request.signal.aborted) return;
      const active = page.querySelector<HTMLButtonElement>(".experiment-files button[aria-expanded=true]");
      const preview = page.getElementById(active?.getAttribute("aria-controls") ?? "")?.querySelector("td");
      if (!active || !preview || active.dataset.evidence !== button.dataset.evidence)
        throw new Error("Evidence changed");
      cell.replaceChildren(...preview.childNodes);
      const lines = active.closest("tr")?.children[2]?.textContent;
      const count = button.closest("tr")?.children[2];
      if (count && lines) count.textContent = lines;
      delete button.dataset.preview;
    } catch {
      if (!request.signal.aborted) cell.textContent = "Preview unavailable. Refresh the experiment review.";
    }
  }
  const toggleAttachment = (event: MouseEvent) => {
    if (!(event.target instanceof browser.Element)) return;
    const row = event.target.closest<HTMLElement>("[data-attachment-row]");
    const pane = row?.nextElementSibling;
    if (!row || !(pane instanceof browser.HTMLElement)) return;
    pending?.abort();
    const open = pane.hidden;
    const button = row.querySelector("button");
    if (open && button?.dataset.preview) void load(button, pane, button.dataset.preview);
    const top = row.getBoundingClientRect().top;
    for (const other of document.querySelectorAll<HTMLElement>("[data-attachment-row]")) {
      const preview = other.nextElementSibling;
      if (preview instanceof browser.HTMLElement) preview.hidden = other !== row || !open;
      other.querySelector("button")?.setAttribute("aria-expanded", String(other === row && open));
    }
    browser.scrollBy(0, row.getBoundingClientRect().top - top);
  };
  document.addEventListener("click", toggleAttachment);
  return () => {
    pending?.abort();
    document.removeEventListener("click", toggleAttachment);
  };
}
