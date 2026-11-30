import type { Browser } from "./browser-session.js";
import { readReviewPassage, type ReviewPassage as Passage } from "../../core/review/review-passage.js";
import {
  annotationSelector,
  selectionSide,
  passageBlock,
  indexPassages,
  passagePosition,
  locatePassage,
} from "./passage-index.js";
const annotationRow = "data-reading-annotation-row";

function pruneAnnotationRow(cell: HTMLElement | null): void {
  if (cell && !cell.childElementCount && cell.parentElement?.hasAttribute(annotationRow)) cell.parentElement.remove();
}

function placeAnnotation(pane: HTMLElement, annotation: HTMLElement, end: Element): void {
  const row = end.closest<HTMLTableRowElement>("tr");
  if (row && pane.contains(row) && !row.closest("table")?.classList.contains("document-diff-table")) {
    const next = row.nextElementSibling;
    const existing = next?.hasAttribute(annotationRow) ? (next as HTMLTableRowElement).cells[0] : undefined;
    const cell = existing ?? pane.ownerDocument.createElement("td");
    if (!existing) {
      const comments = pane.ownerDocument.createElement("tr");
      comments.setAttribute(annotationRow, "");
      cell.colSpan = Array.from(row.cells).reduce((columns, source) => columns + source.colSpan, 0);
      comments.append(cell);
      row.after(comments);
    }
    if (annotation.parentElement !== cell) cell.append(annotation);
    return;
  }
  const block = end.closest(passageBlock);
  if (!block || !pane.contains(block) || block.matches("li,td,th")) {
    const parent = block && pane.contains(block) ? block : pane;
    if (annotation.parentElement !== parent) parent.append(annotation);
    return;
  }
  let anchor = block;
  while (anchor.nextElementSibling?.matches(annotationSelector) && anchor.nextElementSibling !== annotation)
    anchor = anchor.nextElementSibling;
  if (anchor.nextElementSibling !== annotation) anchor.after(annotation);
}

type MarkPassage = (annotation: HTMLElement, ranges?: readonly Range[]) => void;

function showPassage(
  pane: HTMLElement,
  annotation: HTMLElement,
  index: ReturnType<typeof indexPassages>,
  start: number,
  end: number,
  mark: MarkPassage,
): void {
  const ranges: Range[] = [];
  let anchor: Element | undefined;
  for (const part of index.parts) {
    const from = Math.max(start, part.start);
    const to = Math.min(end, part.end);
    if (from < to) {
      const range = pane.ownerDocument.createRange();
      if (part.node === part.element) range.selectNode(part.node);
      else {
        range.setStart(part.node, from - part.start);
        range.setEnd(part.node, to - part.start);
      }
      ranges.push(range);
      // Selection can include whitespace between blocks. Attach the editor to the selected prose.
      if (index.text.slice(from, to).trim()) anchor = part.element;
    }
    if (part.end >= end) break;
  }
  if (!anchor) return;
  const previous = annotation.parentElement;
  placeAnnotation(pane, annotation, anchor);
  pruneAnnotationRow(previous);
  mark(annotation, ranges);
}

function restoreAnnotations(
  pane: HTMLElement,
  noteSource: HTMLElement,
  mark: MarkPassage,
  draft?: { editor: HTMLElement; anchor: Passage },
): void {
  const indexes = new Map<Passage["side"], ReturnType<typeof indexPassages>>();
  const restore = (annotation: HTMLElement, passage: Passage) => {
    let index = indexes.get(passage.side);
    if (!index) {
      index = indexPassages(pane, passage.side);
      indexes.set(passage.side, index);
    }
    const start = locatePassage(index, passage);
    if (start !== undefined) showPassage(pane, annotation, index, start, start + passage.quote.length, mark);
  };
  const notes = [
    ...noteSource.querySelectorAll<HTMLElement>("[data-reading-note]"),
    ...pane.querySelectorAll<HTMLElement>("[data-reading-note]"),
  ];
  for (const note of notes) {
    if (note.hasAttribute("data-reading-placed")) continue;
    const passage = readReviewPassage(note.dataset.readingNote ?? "");
    if (!passage) continue;
    const source = passage.side === "before" ? pane.dataset.readingBefore : pane.dataset.readingAfter;
    if (source && source === note.dataset.readingNoteVersion) {
      restore(note, passage);
      if (pane.contains(note)) note.setAttribute("data-reading-placed", "");
    }
  }
  if (draft) restore(draft.editor, draft.anchor);
}

function passageMarks(browser: Browser) {
  if (typeof browser.Highlight !== "function") return undefined;
  const registry = browser.CSS.highlights;
  const passages = new browser.Highlight(),
    emphasized = new browser.Highlight();
  emphasized.priority = 1;
  registry.set("workbench-passage", passages);
  registry.set("workbench-passage-active", emphasized);
  const annotations = new Map<HTMLElement, readonly Range[]>();
  let active: HTMLElement | undefined;
  const focus = (annotation?: HTMLElement) => {
    active?.removeAttribute("data-reading-active");
    active = undefined;
    emphasized.clear();
    const ranges = annotation && annotations.get(annotation);
    if (!annotation || !ranges) return;
    active = annotation;
    active.setAttribute("data-reading-active", "");
    for (const range of ranges) emphasized.add(range);
  };
  const mark: MarkPassage = (annotation, ranges) => {
    for (const range of annotations.get(annotation) ?? []) passages.delete(range);
    if (ranges?.length) {
      annotations.set(annotation, ranges);
      for (const range of ranges) passages.add(range);
    } else annotations.delete(annotation);
    if (active === annotation) focus(annotation);
  };
  return {
    mark,
    focus,
    close: () => {
      focus();
      registry.delete("workbench-passage");
      registry.delete("workbench-passage-active");
    },
  };
}

interface SelectedPassage {
  anchor: Passage;
  place: (annotation: HTMLElement) => void;
}

/** Project the selection onto one version so passage anchors survive changes in diff layout. */
export function startReviewPassages(
  browser: Browser,
  signal: AbortSignal,
  select: (pane: HTMLElement, read: () => SelectedPassage | undefined) => void,
  repaintGutter: (annotation: HTMLElement) => void,
) {
  const { document } = browser;
  const markings = passageMarks(browser);
  const mark: MarkPassage = (annotation, ranges) => {
    if (!markings) return;
    markings.mark(annotation, ranges);
    repaintGutter(annotation);
  };
  if (markings) {
    const owner = (target: EventTarget | null) =>
      target instanceof browser.Element ? (target.closest<HTMLElement>(annotationSelector) ?? undefined) : undefined;
    const emphasis = (target: EventTarget | null) => {
      markings.focus(owner(target));
    };
    document.addEventListener(
      "focusin",
      (event) => {
        emphasis(event.target);
      },
      { signal },
    );
    document.addEventListener(
      "focusout",
      (event) => {
        emphasis(event.relatedTarget);
      },
      { signal },
    );
    document.addEventListener(
      "pointerover",
      (event) => {
        if (owner(event.target) !== owner(event.relatedTarget))
          markings.focus(owner(event.target) ?? owner(document.activeElement));
      },
      { signal },
    );
    document.addEventListener(
      "pointerout",
      (event) => {
        if (!event.relatedTarget) markings.focus(owner(document.activeElement));
      },
      { signal },
    );
  }
  const elementOf = (node: Node) => (node instanceof browser.Element ? node : node.parentElement);
  const captureSelection = (target?: Element) => {
    const image = target?.matches("img[data-document-image]") ? target : undefined;
    const paragraph = image ? undefined : target?.closest("p");
    const selection = document.getSelection();
    const range = selection?.rangeCount === 1 ? selection.getRangeAt(0) : undefined;
    if (!target && (!range || range.collapsed)) return;
    const start = image ?? (paragraph ? target : range && elementOf(range.startContainer)),
      end = image ?? paragraph ?? (range && elementOf(range.endContainer));
    if (!start || !end) return;
    const pane = start.closest<HTMLElement>("[data-reading-content]");
    if (
      !pane ||
      end.closest("[data-reading-content]") !== pane ||
      start.closest(annotationSelector) ||
      end.closest(annotationSelector)
    )
      return;
    select(pane, (): SelectedPassage | undefined => {
      const origin =
        image ?? (paragraph || !selection?.anchorNode ? start : (elementOf(selection.anchorNode) ?? start));
      const bounds = image ?? paragraph ?? (range && elementOf(range.commonAncestorContainer)) ?? pane;
      const side = selectionSide(origin, bounds, paragraph || image ? undefined : range);
      const index = indexPassages(pane, side);
      let offset: number, quote: string;
      if (image) {
        const part = index.parts.find((part) => part.node === image);
        if (!part) return;
        offset = part.start;
        quote = index.text.slice(offset, part.end);
      } else if (paragraph) {
        const bounds = index.blocks.find(({ element }) => element === paragraph);
        if (!bounds) return;
        offset = bounds.start;
        quote = index.text.slice(offset, bounds.end);
      } else {
        if (!range) return;
        offset = passagePosition(index, range, true);
        quote = index.text.slice(offset, passagePosition(index, range, false));
      }
      if (!quote.trim() || quote.length > 8192) return;
      let occurrence = 1;
      for (let at = index.text.indexOf(quote); at >= 0 && at < offset; at = index.text.indexOf(quote, at + 1))
        occurrence++;
      const block = index.blocks.find(({ start, end }) => start <= offset && offset + quote.length <= end);
      const anchor: Passage = {
        quote,
        side,
        occurrence,
        offset,
        ...(block
          ? {
              block: {
                prefix: index.text.slice(block.start, Math.min(block.end, block.start + 160)),
                offset: offset - block.start,
              },
            }
          : {}),
      };
      return {
        anchor,
        place: (annotation) => {
          showPassage(pane, annotation, index, offset, offset + quote.length, mark);
        },
      };
    });
  };
  let selectionPointer: number | undefined;
  let linkDrag:
    | { link: HTMLAnchorElement; pane: Element; origin: CaretPosition; x: number; y: number; extended: boolean }
    | undefined;
  let mouseClicks = 0;
  let selectionFrame: number | undefined;
  let selectionTimer: number | undefined;
  const cancelSelection = () => {
    if (selectionFrame !== undefined) browser.cancelAnimationFrame(selectionFrame);
    if (selectionTimer !== undefined) browser.clearTimeout(selectionTimer);
    selectionFrame = undefined;
    selectionTimer = undefined;
  };
  const scheduleSelection = (paragraphTarget?: Element) => {
    if (selectionPointer !== undefined || selectionFrame !== undefined || selectionTimer !== undefined) return;
    selectionFrame = browser.requestAnimationFrame(() => {
      selectionFrame = undefined;
      if (!signal.aborted) captureSelection(paragraphTarget);
    });
  };
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!event.isPrimary || event.button !== 0 || !(event.target instanceof browser.Element)) return;
      cancelSelection();
      mouseClicks = 0;
      linkDrag = undefined;
      if (event.target.closest("[data-reading-content]") && !event.target.closest(annotationSelector))
        selectionPointer = event.pointerId;
    },
    { signal },
  );
  document.addEventListener(
    "mousedown",
    (event) => {
      if (selectionPointer === undefined || event.button !== 0) return;
      mouseClicks = event.detail;
      if (mouseClicks !== 1 || !(event.target instanceof browser.Element)) return;
      const link = event.target.closest<HTMLAnchorElement>("a[data-record-reference]");
      const pane = link?.closest("[data-reading-content]");
      if (!link || !pane || typeof document.caretPositionFromPoint !== "function") return;
      const { clientX: x, clientY: y } = event;
      const origin = document.caretPositionFromPoint(x, y);
      if (!origin || !link.contains(origin.offsetNode)) return;
      // Own this drag from its first event so the browser cannot turn it into a link or selection drag.
      event.preventDefault();
      linkDrag = { link, pane, origin, x, y, extended: false };
    },
    { signal },
  );
  document.addEventListener(
    "mousemove",
    (event) => {
      if (!linkDrag || selectionPointer === undefined || event.buttons !== 1) return;
      const { origin, pane, x, y } = linkDrag;
      if (!linkDrag.extended && Math.hypot(event.clientX - x, event.clientY - y) < 4) return;
      const end = document.caretPositionFromPoint(event.clientX, event.clientY);
      if (!end || !pane.contains(end.offsetNode)) return;
      event.preventDefault();
      document.getSelection()?.setBaseAndExtent(origin.offsetNode, origin.offset, end.offsetNode, end.offset);
      linkDrag.extended = true;
    },
    { signal },
  );
  browser.addEventListener(
    "pointerup",
    (event) => {
      if (event.pointerId !== selectionPointer) return;
      selectionPointer = undefined;
      if (mouseClicks === 2) {
        // Focusing the word comment immediately would interrupt a third click in the paragraph.
        selectionTimer = browser.setTimeout(() => {
          selectionTimer = undefined;
          scheduleSelection();
        }, 500);
      } else {
        scheduleSelection(mouseClicks >= 3 && event.target instanceof browser.Element ? event.target : undefined);
      }
    },
    { signal },
  );
  browser.addEventListener(
    "pointercancel",
    (event) => {
      if (event.pointerId === selectionPointer) selectionPointer = undefined;
    },
    { signal },
  );
  browser.addEventListener(
    "blur",
    () => {
      selectionPointer = undefined;
      cancelSelection();
    },
    { signal },
  );
  document.addEventListener(
    "selectionchange",
    () => {
      scheduleSelection();
    },
    { signal },
  );
  document.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof browser.Element)) return;
      if (
        event.target.matches("img[data-document-image]") &&
        event.target.closest("[data-reading-content]") &&
        !event.target.closest("a")
      ) {
        cancelSelection();
        captureSelection(event.target);
        return;
      }
      if (event.detail > 0 && linkDrag?.extended && linkDrag.link.contains(event.target)) {
        event.preventDefault();
      }
    },
    { signal },
  );
  return {
    restore: (pane: HTMLElement, noteSource: HTMLElement, draft?: { editor: HTMLElement; anchor: Passage }) => {
      restoreAnnotations(pane, noteSource, mark, draft);
    },
    detach: (annotation: HTMLElement, destination?: HTMLElement) => {
      mark(annotation);
      const previous = annotation.parentElement;
      if (!destination) annotation.remove();
      else if (previous !== destination) destination.append(annotation);
      pruneAnnotationRow(previous);
    },
    close: () => {
      cancelSelection();
      markings?.close();
    },
  };
}
