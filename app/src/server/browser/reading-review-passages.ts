import type { Browser } from "./browser-session.js";
import { readReviewPassage, type ReviewPassage as Passage } from "../../core/review/review-passage.js";
import { annotationSelector, selectionSide, indexPassages, passagePosition, locatePassage } from "./passage-index.js";
import { placeAnnotation, pruneAnnotationRow } from "./annotation-placement.js";

interface PassageMark {
  text: Range[];
  images: Element[];
}
type MarkPassage = (annotation: HTMLElement, passage?: PassageMark) => void;

function showPassage(
  pane: HTMLElement,
  annotation: HTMLElement,
  index: ReturnType<typeof indexPassages>,
  start: number,
  end: number,
  mark: MarkPassage,
  side: Passage["side"],
): void {
  const passage: PassageMark = { text: [], images: [] };
  let anchor: Element | undefined;
  for (const part of index.parts) {
    const from = Math.max(start, part.start);
    const to = Math.min(end, part.end);
    if (from < to) {
      // Chromium paints a text highlight over the entire selected image.
      if (part.node === part.element) passage.images.push(part.element);
      else {
        const range = pane.ownerDocument.createRange();
        range.setStart(part.node, from - part.start);
        range.setEnd(part.node, to - part.start);
        passage.text.push(range);
      }
      // Selection can include whitespace between blocks. Attach the editor to the selected prose.
      if (index.text.slice(from, to).trim()) anchor = part.element;
    }
    if (part.end >= end) break;
  }
  if (!anchor) return;
  const previous = annotation.parentElement;
  // The source is stable before rendering, during retries, and in both layouts. Place the
  // editor outside the toggled panels so a diagram comment remains visible in either view.
  const diagram = anchor.closest("[data-diagram-comparison]");
  if (diagram) {
    const version = side === "before" ? ".diagram-removed" : ".diagram-added";
    const figure = diagram.querySelector(version + ",.diagram:not(.diagram-added,.diagram-removed)");
    if (figure) passage.images.push(figure);
  }
  placeAnnotation(pane, annotation, anchor);
  pruneAnnotationRow(previous);
  mark(annotation, passage);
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
    if (start !== undefined)
      showPassage(pane, annotation, index, start, start + passage.quote.length, mark, passage.side);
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
  // Image focus and gutter positioning work even without CSS text highlights.
  const registry = typeof browser.Highlight === "function" ? browser.CSS.highlights : undefined;
  const passages = registry && new browser.Highlight(),
    emphasized = registry && new browser.Highlight();
  if (registry && passages && emphasized) {
    emphasized.priority = 1;
    registry.set("workbench-passage", passages);
    registry.set("workbench-passage-active", emphasized);
  }
  const annotations = new Map<HTMLElement, PassageMark>();
  let active: HTMLElement | undefined;
  const focus = (annotation?: HTMLElement) => {
    if (active) {
      active.removeAttribute("data-reading-active");
      for (const image of annotations.get(active)?.images ?? []) image.removeAttribute("data-reading-active");
    }
    active = undefined;
    emphasized?.clear();
    const selection = annotation && annotations.get(annotation);
    if (!annotation || !selection) return;
    active = annotation;
    annotation.setAttribute("data-reading-active", "");
    for (const range of selection.text) emphasized?.add(range);
    for (const image of selection.images) image.setAttribute("data-reading-active", "");
  };
  const mark: MarkPassage = (annotation, selection) => {
    const focused = active === annotation;
    if (focused) focus();
    for (const range of annotations.get(annotation)?.text ?? []) passages?.delete(range);
    if (selection) {
      annotations.set(annotation, selection);
      for (const range of selection.text) passages?.add(range);
      if (focused) focus(annotation);
    } else annotations.delete(annotation);
  };
  return {
    mark,
    focus,
    close: () => {
      focus();
      annotations.clear();
      if (registry && registry.get("workbench-passage") === passages) registry.delete("workbench-passage");
      if (registry && registry.get("workbench-passage-active") === emphasized)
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
  const mark: MarkPassage = (annotation, selection) => {
    markings.mark(annotation, selection);
    repaintGutter(annotation);
  };
  const owner = (target: EventTarget | null) =>
    target instanceof browser.Element ? (target.closest<HTMLElement>(annotationSelector) ?? undefined) : undefined;
  document.addEventListener(
    "focusin",
    (event) => {
      markings.focus(owner(event.target));
    },
    { signal },
  );
  document.addEventListener(
    "focusout",
    (event) => {
      markings.focus(owner(event.relatedTarget));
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
  const elementOf = (node: Node) => (node instanceof browser.Element ? node : node.parentElement);
  const captureSelection = (target?: Element) => {
    const diagram = target?.closest("figure[data-diagram-frame]");
    const image = diagram ?? (target?.matches("img[data-document-image]") ? target : undefined);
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
      const side = diagram?.matches(".diagram-removed")
        ? "before"
        : diagram?.matches(".diagram-added")
          ? "after"
          : selectionSide(origin, bounds, paragraph || image ? undefined : range);
      const index = indexPassages(pane, side);
      let offset: number, quote: string;
      if (diagram) {
        const source = diagram.closest("[data-diagram-comparison]")?.querySelector("[data-diagram-source]");
        if (!source) return;
        const parts = index.parts.filter((part) => source.contains(part.node));
        const first = parts[0],
          last = parts.at(-1);
        if (!first || !last) return;
        offset = first.start;
        quote = index.text.slice(offset, last.end);
      } else if (image) {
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
        ...(image?.getAttribute("data-image-version")
          ? { imageVersion: image.getAttribute("data-image-version") ?? "" }
          : {}),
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
          showPassage(pane, annotation, index, offset, offset + quote.length, mark, side);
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
        event.target.matches("img[data-document-image],figure[data-diagram-frame] img") &&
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
      markings.close();
    },
  };
}
