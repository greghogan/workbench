import { hubCacheCells } from "./hub-cache-cells.js";
import { visibleStream, refreshSchedule } from "./page-lifecycle.js";
import { ResponseProblem, responseProblem } from "../http/response-problem.js";
import type { Browser } from "./browser-session.js";
import {
  decodeInventoryPatch as decodePatch,
  decodeProjectCacheSize,
  isInventorySection,
  type InventoryPatch,
} from "../cache/inventory-protocol.js";
import { decodeCacheMeasurement as decodeSize } from "../cache/size-protocol.js";
import { startPinUpstream } from "./pin-upstream-client.js";
import { startCachePreviews } from "./cache-previews.js";
import { decodeReviewCount, reviewCountLabel, type ReviewCountUpdate } from "../projects/review-count-protocol.js";
/** Inventory events update measured cells and keyed rows, preserving focus and drafts. */
export function startHubUpdates(browser: Browser): () => void {
  const controller = new browser.AbortController(),
    document = browser.document;
  const stopped = () => controller.signal.aborted;
  const notify = (problem?: ResponseProblem) => {
    const status = document.getElementById("inventory-status");
    if (!status) return;
    status.hidden = !problem;
    const text = status.querySelector("span"),
      link = status.querySelector("a");
    if (text) text.textContent = problem?.message ?? "";
    if (link) {
      link.href = problem?.recovery?.href ?? browser.location.href;
      link.textContent = problem?.recovery?.label ?? "Refresh";
    }
  };

  const pins = document.querySelector<HTMLElement>("[data-pin-upstream-urls]")?.dataset.pinUpstreamUrls;
  if (document.body.hasAttribute("data-toolchain-pins"))
    return pins ? startPinUpstream(browser, pins) : () => undefined;
  const eventsUrl = document.body.dataset.eventsUrl;
  if (!eventsUrl) {
    notify(new ResponseProblem("Cache updates are unavailable. Refresh this page to reconnect."));
    return () => {
      controller.abort();
    };
  }
  let events: EventSource | undefined;
  const stopPreviews = startCachePreviews(browser);
  let failures = 0;
  const cells = hubCacheCells(browser, stopped, notify);
  const reviewCounts = new Map<string, ReviewCountUpdate>();
  const reviewLinks = new Map<string, Set<HTMLElement>>();
  function showReviewCount(value: ReviewCountUpdate) {
    const previous = reviewCounts.get(value.id);
    if (previous && previous.revision > value.revision) return;
    reviewCounts.set(value.id, value);
    for (const link of reviewLinks.get(value.id) ?? []) {
      link.textContent = reviewCountLabel(value);
      link.title = value.problem ?? "";
      link.dataset.reviewRevision = String(value.revision);
      if (value.count === undefined) delete link.dataset.reviewCount;
      else link.dataset.reviewCount = String(value.count);
      if (value.problem === undefined) delete link.dataset.reviewProblem;
      else link.dataset.reviewProblem = value.problem;
    }
  }
  function indexReviews() {
    reviewLinks.clear();
    for (const link of document.querySelectorAll<HTMLElement>("[data-project-reviews]")) {
      const value = decodeReviewCount({
        id: link.dataset.projectReviews,
        revision: Number(link.dataset.reviewRevision),
        ...(link.dataset.reviewCount === undefined ? {} : { count: Number(link.dataset.reviewCount) }),
        ...(link.dataset.reviewProblem === undefined ? {} : { problem: link.dataset.reviewProblem }),
      });
      const links = reviewLinks.get(value.id) ?? new Set<HTMLElement>();
      links.add(link);
      reviewLinks.set(value.id, links);
      if ((reviewCounts.get(value.id)?.revision ?? -1) < value.revision) reviewCounts.set(value.id, value);
    }
    for (const [id, value] of reviewCounts) {
      if (!reviewLinks.has(id)) reviewCounts.delete(id);
      else showReviewCount(value);
    }
  }
  let reading = false,
    queued = false,
    deferred: InventoryPatch | undefined;
  let connection = 0,
    activeRead: AbortController | undefined;
  indexReviews();
  function publish(patch: InventoryPatch) {
    const current = cells.content();
    if (!current || stopped()) return;
    cells.remember(patch.sizes);
    let postponed = false;
    for (const target of current.querySelectorAll<HTMLElement>("[data-cache-rows]")) {
      const section = target.dataset.cacheRows ?? "";
      if (!isInventorySection(section)) continue;
      const html = patch.sections[section];
      if (html === undefined) continue;
      const template = document.createElement("template");
      template.innerHTML = `<table><tbody>${html}</tbody></table>`;
      const rows = [...template.content.querySelectorAll<HTMLElement>("[data-cache-row]")];
      const existing = new Map(
        [...target.querySelectorAll<HTMLElement>("[data-cache-row]")].map((row) => [row.dataset.cacheRow, row]),
      );
      const ordered: HTMLElement[] = [];
      for (const row of rows) {
        const before = existing.get(row.dataset.cacheRow);
        existing.delete(row.dataset.cacheRow);
        ordered.push(before ?? row);
        if (!before) {
          target.append(row);
          continue;
        }
        const priorCells = new Map(
          [...before.querySelectorAll<HTMLElement>("[data-cache-cell]")].map((cell) => [cell.dataset.cacheCell, cell]),
        );
        for (const next of row.querySelectorAll<HTMLElement>("[data-cache-cell]")) {
          const cell = priorCells.get(next.dataset.cacheCell);
          if (!cell) continue;
          cell.title = next.title;
          for (const name of ["cacheMembers", "cacheExtraBytes", "cacheUncertain"] as const) {
            if (next.dataset[name] !== undefined) cell.dataset[name] = next.dataset[name];
            else Reflect.deleteProperty(cell.dataset, name);
          }
          const disclosure = cell.querySelector<HTMLDetailsElement>("details[data-worktree-list]"),
            nextDisclosure = next.querySelector<HTMLDetailsElement>("details[data-worktree-list]");
          if (disclosure && nextDisclosure) nextDisclosure.open = disclosure.open;
          if (next.innerHTML === cell.innerHTML) continue;
          if (
            next.dataset.cachePending === "true" &&
            next.textContent === "Calculating…" &&
            cell.textContent !== "Calculating…"
          )
            continue;
          if (cell.contains(document.activeElement)) {
            postponed = true;
            continue;
          }
          cell.innerHTML = next.innerHTML;
          if (next.dataset.cachePending) cell.dataset.cachePending = next.dataset.cachePending;
          else delete cell.dataset.cachePending;
        }
      }
      for (const row of existing.values()) {
        if (row.contains(document.activeElement)) postponed = true;
        else row.remove();
      }
      const wrapper = target.closest<HTMLElement>("[data-cache-section]");
      if (wrapper) wrapper.hidden = !target.querySelector("[data-cache-row]");
      let next = target.firstElementChild;
      for (const row of ordered) {
        if (row !== next) {
          if (target.contains(document.activeElement)) {
            postponed = true;
            break;
          }
          target.insertBefore(row, next);
        }
        next = row.nextElementSibling;
      }
    }
    const problems = current.querySelector<HTMLElement>("[data-cache-problems]");
    if (problems) {
      const text = patch.problems.join("\n");
      if (problems.textContent !== text) {
        problems.replaceChildren(
          ...patch.problems.map((problem) => {
            const p = document.createElement("p");
            p.className = "notice";
            p.textContent = problem;
            return p;
          }),
        );
      }
    }
    current.dataset.cacheRefreshing = String(patch.refreshing);
    cells.reconcile(patch);
    indexReviews();
    deferred = postponed ? patch : undefined;
  }
  async function refresh() {
    if (stopped()) return;
    if (reading) {
      queued = true;
      return;
    }
    reading = true;
    const generation = connection;
    const cancellation = new browser.AbortController();
    activeRead = cancellation;
    try {
      const inventoryUrl = cells.content()?.dataset.inventoryUrl;
      if (!inventoryUrl)
        throw new ResponseProblem("Cache update location is unavailable. Refresh this page to reconnect.");
      const url = new URL(inventoryUrl, browser.location.href);
      const response = await browser
        .fetch(url.href, {
          signal: cancellation.signal,
          headers: { Accept: "application/json" },
        })
        .catch(() => {
          throw new ResponseProblem("Cache updates are interrupted. Refresh this page to retry.", undefined, true);
        });
      if (!response.ok) throw await responseProblem(response);
      const patch = decodePatch(await response.json());
      if (stopped() || generation !== connection) return;
      publish(patch);
      failures = 0;
      notify();
    } catch (error) {
      if (stopped() || generation !== connection) return;
      const problem =
        error instanceof ResponseProblem
          ? error
          : new ResponseProblem("Cache update response is invalid. Refresh this page to reconnect.");
      failures++;
      if (problem.transient && !queued) invalidation.retry(failures);
      if (!problem.transient || failures >= 3) notify(problem);
    } finally {
      if (activeRead === cancellation) activeRead = undefined;
      reading = false;
      if (queued) {
        queued = false;
        schedule();
      }
    }
  }
  const invalidation = refreshSchedule(browser, () => void refresh());
  function disconnect() {
    events?.close();
    events = undefined;
    connection++;
    activeRead?.abort();
    invalidation.cancel();
    queued = false;
  }
  function schedule() {
    invalidation.request();
  }
  const focusChanged = () => {
    if (deferred) publish(deferred);
  };
  const stop = () => {
    stopPreviews();
    cells.close();
    controller.abort();
    stopVisibility();
    disconnect();

    document.removeEventListener("focusout", focusChanged);
  };
  function connect(url: string) {
    const stream = new browser.EventSource(url);
    function listen(name: string, receive: (event: Event) => void) {
      stream.addEventListener(name, (event) => {
        if (events === stream) receive(event);
      });
    }
    listen("inventory", schedule);
    listen("image-builds", (event) => {
      const panel = document.querySelector<HTMLElement>("[data-image-builds]");
      const list = panel?.querySelector("ul");
      if (!panel || !list) return;
      let values: unknown;
      try {
        values = JSON.parse((event as MessageEvent<string>).data);
      } catch {
        return;
      }
      if (!Array.isArray(values) || !values.every((label: unknown) => typeof label === "string")) return;
      list.replaceChildren(
        ...values.map((label: string) => {
          const item = document.createElement("li");
          item.textContent = label;
          return item;
        }),
      );
      panel.hidden = !values.length;
    });
    listen("open", () => {
      connection++;
      activeRead?.abort();
      deferred = undefined;
      cells.reconnect();
      reviewCounts.clear();
      for (const links of reviewLinks.values()) for (const link of links) link.dataset.reviewRevision = "0";
      schedule();
    });
    listen("reviews", (event) => {
      try {
        const value = decodeReviewCount(JSON.parse((event as MessageEvent<string>).data) as unknown);
        if (reviewLinks.has(value.id)) showReviewCount(value);
      } catch {
        schedule();
      }
    });
    listen("size", (event) => {
      try {
        const value: unknown = JSON.parse((event as MessageEvent<string>).data);
        cells.measure(decodeSize(value));
      } catch {
        schedule();
      }
    });
    listen("project-size", (event) => {
      try {
        cells.measureProject(decodeProjectCacheSize(JSON.parse((event as MessageEvent<string>).data) as unknown));
      } catch {
        schedule();
      }
    });
    return stream;
  }
  const stopVisibility = visibleStream(browser, {
    pause: disconnect,
    resume() {
      if (!events) events = connect(eventsUrl);
      else invalidation.resume();
    },
  });
  document.addEventListener("focusout", focusChanged);
  return stop;
}
