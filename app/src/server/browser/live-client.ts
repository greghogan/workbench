import { readSignal, visibleStream, readPage } from "./page-lifecycle.js";
import { ResponseProblem, responseProblem } from "../http/response-problem.js";
import { decodeCompatibilityVersions, decodeReviewVersions } from "../review/review-status.js";
import { Notice, type BrowserSession } from "./browser-session.js";
import { captureFocus, restoreFocus } from "./focus.js";
import { workspaceProblemText } from "../workspace/workspace-problem.js";
import { startWorkflowNotifications } from "./workflow-notifications.js";
import { isRecord } from "../../core/runtime/values.mjs";

const liveRegions = [
  "main",
  'nav[aria-label="Main navigation"]',
  "[data-source-navigation]",
  ".topbar .project-switch",
  ".topbar .project-context",
] as const;

/** Compare server markup before enhancements add state such as rendered diagrams or expanded navigation. */
export function captureLiveRegions(document: Document) {
  return new Map(liveRegions.map((selector) => [selector, document.querySelector(selector)?.outerHTML]));
}

/** Own live connection and refresh publication; check draft ownership again after every asynchronous read. */
export function startLiveUpdates(
  session: BrowserSession,
  regions: ReturnType<typeof captureLiveRegions>,
  afterPublish: () => void,
  afterNavigation: () => void,
): () => void {
  const { browser, document } = session;
  const eventsUrl = document.body.dataset.eventsUrl;
  if (!eventsUrl) {
    session.notify("Live updates are unavailable. Refresh this page to reconnect.", Notice.Connection);
    return () => undefined;
  }
  let problem = document.body.dataset.workspaceProblem ?? "";
  if (problem) session.notify(workspaceProblemText(problem), Notice.Workspace);
  let revision = document.body.dataset.revision ?? "";
  let readingRevision = document.body.dataset.readingRevision;
  let navigationRevision: string | undefined;
  const readBatch = async (items: readonly HTMLElement[], cursor?: string) => {
    const navigationUrl = document.body.dataset.readingNavigationUrl;
    if (!navigationUrl) throw new Error("Navigation status location is unavailable");
    const statusUrl = new URL(navigationUrl, browser.location.href);
    statusUrl.searchParams.set(
      "documents",
      JSON.stringify(
        items.map(({ dataset }) => [
          dataset.readingStorage,
          dataset.readingTarget,
          ...(dataset.documentBaseline ? [dataset.documentBaseline] : []),
        ]),
      ),
    );
    if (cursor) statusUrl.searchParams.set("navigation_revision", cursor);
    const response = await browser.fetch(statusUrl, {
      headers: { Accept: "application/json" },
      signal: readSignal(session),
    });
    if (!response.ok) throw await responseProblem(response);
    const batch: unknown = await response.json();
    if (
      !isRecord(batch) ||
      typeof batch.navigationRevision !== "string" ||
      !Array.isArray(batch.documents) ||
      batch.documents.length !== items.length ||
      !batch.documents.every(isRecord)
    )
      throw new Error("Invalid document status response");
    const documents: Record<string, unknown>[] = batch.documents;
    return { documents, navigationRevision: batch.navigationRevision, navigation: batch.navigation };
  };
  const publishNavigation = (navigation: Document) => {
    const active = document.activeElement;
    const focus = captureFocus(document);
    let published = false;
    for (const [selector, previous] of regions) {
      if (selector === "main") continue;
      const replacement = navigation.querySelector(selector);
      const element = document.querySelector(selector);
      if (!replacement || !element || replacement.outerHTML === previous) continue;
      element.replaceWith(document.importNode(replacement, true));
      regions.set(selector, replacement.outerHTML);
      published = true;
    }
    if (published) afterNavigation();
    if (!active?.isConnected) restoreFocus(document, focus);
  };
  const refresh = async () => {
    // Keep immutable file contents and expanded context while updating navigation.
    const immutable = document.querySelector('[data-document-source="commit"]') !== null;
    const reviews = [...document.querySelectorAll<HTMLFormElement>("form[data-review]")];
    const resolutions = [...document.querySelectorAll<HTMLFormElement>("form[data-resolution]")];
    const liveDocuments = [...document.querySelectorAll<HTMLElement>("[data-live-document]")];
    // A protected editor owns main, but the workflow counts still belong to the server.
    const draft =
      session.protectedView() && !immutable && !reviews.length && !resolutions.length && !liveDocuments.length;
    // Older forms without a known baseline cannot distinguish a source edit from a queue update.
    if (draft && !document.body.dataset.readingNavigationUrl) {
      session.preserveDraft();
      return;
    }
    if (!session.claimRead()) {
      session.queueRefresh();
      return;
    }
    const expected = revision;
    try {
      const url = new URL(browser.location.href);
      if (document.querySelector("[data-task-window]")) url.searchParams.delete("cursor_revision");
      const last = [...document.querySelectorAll<HTMLElement>("#record-list [data-record-id]")].at(-1)?.dataset
        .recordId;
      if (last) {
        url.searchParams.delete("before");
        const after = document.getElementById("record-list")?.dataset.windowAfter;
        if (after) url.searchParams.set("after", after);
        else url.searchParams.delete("after");
        url.searchParams.set("through", last);
        url.searchParams.delete("cursor_revision");
      }
      if (resolutions.length) {
        const statusUrl = document.body.dataset.compatibilityStatusUrl;
        if (!statusUrl) throw new Error("Compatibility status location is unavailable");
        const response = await browser.fetch(statusUrl, {
          headers: { Accept: "application/json" },
          signal: readSignal(session),
        });
        if (!response.ok) throw await responseProblem(response);
        const current = decodeCompatibilityVersions(await response.json());
        if (session.isStopped()) return;
        if (expected !== revision) {
          session.queueRefresh();
          return;
        }
        session.resolutionChanged(
          resolutions.some(
            (form) =>
              form.querySelector<HTMLInputElement>('input[name="policy_digest"]')?.value !== current.policy_digest ||
              !current.findings.has(form.querySelector<HTMLInputElement>('input[name="finding"]')?.value ?? ""),
          ),
        );
        session.clearNotice(Notice.Refresh);
        if (!document.body.dataset.readingNavigationUrl) return;
      }
      // Commit confirmations name a Git snapshot. The status endpoint only describes files on disk.
      if (reviews.length && !liveDocuments.length && !immutable) {
        const statusUrl = document.body.dataset.reviewStatusUrl;
        if (!statusUrl) throw new Error("Review status location is unavailable");
        const response = await browser.fetch(statusUrl, {
          headers: { Accept: "application/json" },
          signal: readSignal(session),
        });
        if (!response.ok) throw await responseProblem(response);
        const versions = decodeReviewVersions(await response.json());
        if (session.isStopped()) return;
        if (expected !== revision) {
          session.queueRefresh();
          return;
        }
        session.reviewChanged(
          reviews.filter(
            (form) =>
              versions.get(form.querySelector<HTMLInputElement>('input[name="path"]')?.value ?? "") !==
              form.querySelector<HTMLInputElement>('input[name="digest"]')?.value,
          ),
        );
        session.clearNotice(Notice.Refresh);
        if (!document.body.dataset.readingNavigationUrl) return;
      }
      if (liveDocuments.length || immutable || draft || reviews.length || resolutions.length) {
        // Keep requests within the server limit. Publish only after all pages agree.
        const limit = 16;
        const batch = await readBatch(liveDocuments.slice(0, limit), navigationRevision);
        const statuses = batch.documents;
        if (session.isStopped()) return;
        for (let offset = limit; offset < liveDocuments.length; offset += limit) {
          if (session.isStopped()) return;
          const next = await readBatch(liveDocuments.slice(offset, offset + limit), batch.navigationRevision);
          if (expected !== revision || next.navigationRevision !== batch.navigationRevision) {
            session.queueRefresh();
            return;
          }
          statuses.push(...next.documents);
        }
        if (session.isStopped()) return;
        if (expected !== revision) {
          session.queueRefresh();
          return;
        }
        if (liveDocuments.length) {
          const changed = liveDocuments.filter(
            (item, index) => (statuses[index]?.digest ?? "") !== item.dataset.liveDocument,
          );
          const sections = new Set(changed.map((item) => item.closest("[data-review-file]")).filter(Boolean));
          if (session.protection === "editor") {
            if (changed.length) session.preserveDraft();
          } else {
            session.reviewChanged(
              reviews.filter((form) => sections.has(form.closest("[data-review-file]"))),
              changed.length > 0,
            );
          }
          if (reviews.length) {
            for (const [index, item] of liveDocuments.entries()) {
              const decision = statuses[index]?.decision;
              if (!isRecord(decision) || decision.approved !== true) continue;
              const form = item.closest("[data-review-file]")?.querySelector<HTMLFormElement>("form[data-review]");
              if (decision.digest !== form?.querySelector<HTMLInputElement>('input[name="digest"]')?.value) continue;
              const button = form?.querySelector<HTMLButtonElement>("[data-approve]");
              if (button) {
                button.disabled = true;
                button.textContent = "Changes confirmed";
              }
            }
          }
        }
        session.clearNotice(Notice.Refresh);
        navigationRevision = batch.navigationRevision;
        if (typeof batch.navigation !== "string") return;
        const navigation = new browser.DOMParser().parseFromString(batch.navigation, "text/html");
        publishNavigation(navigation);
        return;
      }
      const request = () => browser.fetch(url.href, { headers: { Accept: "text/html" }, signal: readSignal(session) });
      let response = await request();
      let resetWindow = false;
      if (response.status === 409 && document.querySelector('[data-task-window^="workflow-"]')) {
        for (const key of ["phase", "after", "before", "through", "task_windows"]) {
          if (url.searchParams.has(key)) resetWindow = true;
          url.searchParams.delete(key);
        }
        if (resetWindow) {
          await response.body?.cancel();
          response = await request();
        }
      }
      if (!response.ok) throw await responseProblem(response);
      const page = await readPage(session, response);
      if (session.isStopped()) return;
      if (expected !== revision) {
        session.queueRefresh();
        return;
      }
      if (session.protectedView()) {
        session.preserveDraft();
        return;
      }
      const main = document.querySelector("main");
      if (main && page.querySelector("main")) {
        const active = document.activeElement,
          focus = captureFocus(document),
          top = browser.scrollY;
        if (resetWindow) browser.history.replaceState(browser.history.state, "", url.href);
        let published = false;
        for (const [selector, previous] of regions) {
          const replacement = page.querySelector(selector),
            current = document.querySelector(selector);
          if (!replacement || !current) continue;
          const markup = replacement.outerHTML;
          if (markup === previous && !(resetWindow && selector === "main")) continue;
          current.replaceWith(document.importNode(replacement, true));
          regions.set(selector, markup);
          published = true;
        }
        document.title = page.title;
        for (const key of ["revision", "reviewStatusUrl", "compatibilityStatusUrl", "workspaceProblem"] as const) {
          const value = page.body.dataset[key];
          if (value === undefined) Reflect.deleteProperty(document.body.dataset, key);
          else document.body.dataset[key] = value;
        }
        if (published) afterPublish();
        if (!active?.isConnected) restoreFocus(document, focus);
        if (!main.isConnected) browser.scrollTo(0, top);
      }
      session.clearNotice(Notice.Refresh);
    } catch (error) {
      if (!session.isStopped())
        session.notify(
          `Live refresh failed: ${error instanceof Error ? error.message : String(error)}`,
          Notice.Refresh,
          error instanceof ResponseProblem ? error.recovery : undefined,
        );
    } finally {
      session.finishRead();
    }
  };
  session.refresh = () => {
    void refresh();
  };
  let awaitingVisibility = false;
  const refreshVisible = () => {
    awaitingVisibility = document.visibilityState === "hidden";
    if (!awaitingVisibility) session.refreshWhenIdle();
  };
  const changed = (event: MessageEvent<string>) => {
    if (event.data === revision) return;
    revision = event.data;
    refreshVisible();
  };
  const freshness = (event: MessageEvent<string>) => {
    try {
      const value: unknown = JSON.parse(event.data);
      if (
        !value ||
        typeof value !== "object" ||
        !("refreshing" in value) ||
        typeof value.refreshing !== "boolean" ||
        !("problem" in value) ||
        typeof value.problem !== "string"
      )
        return;
      const message = value.problem ? workspaceProblemText(value.problem) : "";
      if (value.problem && value.problem !== problem) session.notify(message, Notice.Workspace);
      else if (!value.problem && problem) session.clearNotice(Notice.Workspace);
      problem = value.problem;
    } catch {
      /* Ignore malformed advisory events; the last complete page remains usable. */
    }
  };
  let disconnect: (() => void) | undefined;
  const pause = () => {
    disconnect?.();
    disconnect = undefined;
  };
  const stopVisibility = visibleStream(browser, {
    background: () =>
      browser.isSecureContext &&
      typeof browser.Notification === "function" &&
      browser.Notification.permission === "granted",
    pause,
    resume() {
      if (awaitingVisibility) refreshVisible();
      if (disconnect) return;
      const events = new browser.EventSource(eventsUrl);
      const closeNotifications = startWorkflowNotifications(session, events);
      const onOpen = () => {
        session.clearNotice(Notice.Connection);
      };
      const reading = (event: MessageEvent<string>) => {
        if (readingRevision === event.data) return;
        readingRevision = event.data;
        refreshVisible();
      };
      events.addEventListener("revision", changed);
      events.addEventListener("reading-reviews", reading);
      events.addEventListener("freshness", freshness);
      events.addEventListener("open", onOpen);
      events.onerror = () => {
        session.notify("Live connection interrupted. Reconnecting; you can also refresh this page.", Notice.Connection);
      };
      disconnect = () => {
        closeNotifications();
        events.removeEventListener("revision", changed);
        events.removeEventListener("reading-reviews", reading);
        events.removeEventListener("freshness", freshness);
        events.removeEventListener("open", onOpen);
        events.onerror = null;
        events.close();
      };
    },
  });
  return () => {
    stopVisibility();
    pause();
  };
}
