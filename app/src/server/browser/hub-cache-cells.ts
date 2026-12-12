import type { CacheMeasurement } from "../cache/size-protocol.js";
import type { Browser } from "./browser-session.js";
import { cacheQuantity } from "../cache/cache-quantity.js";
import { decodeCacheMeasurement as decodeSize } from "../cache/size-protocol.js";
import { ResponseProblem } from "../http/response-problem.js";
import type { InventoryPatch, ProjectCacheSizeUpdate } from "../cache/inventory-protocol.js";

export function hubCacheCells(browser: Browser, stopped: () => boolean, notify: (problem: ResponseProblem) => void) {
  const document = browser.document;
  const sizes = new Map<string, CacheMeasurement>();
  const projectSizes = new Map<string, ProjectCacheSizeUpdate>();
  let inventoryRevision = 0;
  const memberships = new Map<HTMLElement, string[]>();
  const cellsByDirectory = new Map<string, Set<HTMLElement>>();
  const cellsById = new Map<string, HTMLElement>();
  const changedDirectories = new Set<string>();
  let frame: number | undefined;
  function indexCells() {
    memberships.clear();
    cellsByDirectory.clear();
    cellsById.clear();
    for (const cell of document.querySelectorAll<HTMLElement>("[data-cache-cell]")) {
      if (cell.dataset.cacheCell) cellsById.set(cell.dataset.cacheCell, cell);
      if (cell.dataset.cacheMembers === undefined) continue;
      const members: unknown = JSON.parse(cell.dataset.cacheMembers);
      if (!Array.isArray(members) || !members.every((member: unknown) => typeof member === "string")) continue;
      memberships.set(cell, members);
      for (const member of members) {
        const cells = cellsByDirectory.get(member) ?? new Set<HTMLElement>();
        cells.add(cell);
        cellsByDirectory.set(member, cells);
      }
    }
  }
  function scheduleSizes() {
    if (stopped() || frame !== undefined) return;
    frame = browser.requestAnimationFrame(() => {
      frame = undefined;
      const affected = new Set<HTMLElement>();
      for (const directory of changedDirectories)
        for (const cell of cellsByDirectory.get(directory) ?? []) affected.add(cell);
      changedDirectories.clear();
      updateSizes(affected);
    });
  }
  const content = () => document.querySelector<HTMLElement>("[data-cache-content]");
  function remember(values: CacheMeasurement[]) {
    for (const size of values) {
      const old = sizes.get(size.id);
      if (old?.measuredAt && size.measuredAt && Date.parse(old.measuredAt) > Date.parse(size.measuredAt)) continue;
      if (
        old &&
        old.bytes === size.bytes &&
        old.state === size.state &&
        old.measuredAt === size.measuredAt &&
        old.problem === size.problem
      )
        continue;
      changedDirectories.add(size.id);
      sizes.set(
        size.id,
        size.bytes === undefined && old?.bytes !== undefined
          ? { ...size, bytes: old.bytes, ...(old.measuredAt ? { measuredAt: old.measuredAt } : {}) }
          : size,
      );
    }
  }
  indexCells();
  try {
    const initial: unknown = JSON.parse(content()?.dataset.cacheSizes ?? "[]");
    if (!Array.isArray(initial)) throw new Error("Invalid initial cache measurements");
    remember(initial.map((value) => decodeSize(value)));
  } catch {
    notify(new ResponseProblem("Initial cache measurements could not be read. Refresh this page to retry."));
  }
  function updateSizes(cells: Iterable<HTMLElement> = memberships.keys()) {
    for (const cell of cells) {
      if (cell.dataset.cacheUncertain === "true") continue;
      const members = memberships.get(cell);
      if (!members) continue;
      const value = cacheQuantity(true, sizes, members, Number(cell.dataset.cacheExtraBytes ?? 0));
      if (value.pending) continue;
      const label = cell.querySelector("a") ?? cell;
      if (label.textContent !== value.text) label.textContent = value.text;
      cell.title = value.title;
      delete cell.dataset.cachePending;
    }
  }
  function showProjectSize(update: ProjectCacheSizeUpdate) {
    const preview = update.cell.replace(/-(owned|eligible|retained|tools|shared)$/, "-preview-$1");
    for (const id of [update.cell, preview]) {
      const cell = cellsById.get(id);
      if (!cell) continue;
      const label = cell.querySelector("a") ?? cell;
      if (label.textContent !== update.text) label.textContent = update.text;
      cell.title = update.title;
      delete cell.dataset.cachePending;
    }
  }
  function reconcile(patch: InventoryPatch) {
    indexCells();
    for (const directory of sizes.keys()) if (!cellsByDirectory.has(directory)) sizes.delete(directory);
    updateSizes();
    inventoryRevision = Math.max(inventoryRevision, patch.revision ?? 0);
    for (const [cell, value] of projectSizes)
      if (value.revision <= inventoryRevision) projectSizes.delete(cell);
      else showProjectSize(value);
  }
  function measure(measurement: CacheMeasurement) {
    if (!cellsByDirectory.has(measurement.id)) return;
    remember([measurement]);
    scheduleSizes();
  }
  function measureProject(value: ProjectCacheSizeUpdate) {
    const last = projectSizes.get(value.cell)?.revision ?? inventoryRevision;
    if (value.revision <= last) return;
    projectSizes.set(value.cell, value);
    showProjectSize(value);
  }
  function reconnect() {
    inventoryRevision = 0;
    projectSizes.clear();
  }
  function close() {
    if (frame !== undefined) browser.cancelAnimationFrame(frame);
  }
  return { content, remember, reconcile, measure, measureProject, reconnect, close };
}
