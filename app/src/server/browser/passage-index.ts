import { type ReviewPassage as Passage } from "../../core/review/review-passage.js";
export const annotationSelector = "[data-reading-editor],[data-reading-note]";
const reviewChrome = ".column-labels,.diff-separator,.diagram-tools,.reading-image-problem,.sr-only";

export function selectionSide(origin: Element, bounds: Element, range?: Range): Passage["side"] {
  const explicit =
    origin.closest<HTMLElement>("[data-diff-side]")?.dataset.diffSide ??
    origin.closest<HTMLElement>("[data-side]")?.dataset.side;
  if (explicit === "before" || explicit === "after") return explicit;
  const change = origin.closest("del,ins");
  if (change) return change.matches("del") ? "before" : "after";
  const readingSide = origin.closest<HTMLElement>("[data-reading-side]")?.dataset.readingSide;
  if (readingSide === "before") return "before";
  const intersects = (tag: string) =>
    Array.from(bounds.querySelectorAll(tag)).some((element) => !range || range.intersectsNode(element));
  return intersects("del") && !intersects("ins") ? "before" : "after";
}
const outsidePassage = (side: Passage["side"]) =>
  (side === "before"
    ? 'ins,[data-diff-side="after"],[data-side="after"]'
    : 'del,[data-diff-side="before"],[data-side="before"]') +
  "," +
  annotationSelector +
  "," +
  reviewChrome;

export const passageBlock = "p,pre,li,blockquote,h1,h2,h3,h4,h5,h6,td,th,.metadata-field";

export function indexPassages(pane: HTMLElement, side: Passage["side"]) {
  const parts: { start: number; end: number; node: Node; element: Element }[] = [];
  const blocks: { element: Element; start: number; end: number }[] = [];
  let text = "";
  const skipped = outsidePassage(side);
  // Model an image as a single selectable passage, even though the DOM has no
  // text node for its alternative text. Use the same order in both diff layouts.
  const filter = pane.ownerDocument.defaultView?.NodeFilter;
  const walker = pane.ownerDocument.createTreeWalker(pane, (filter?.SHOW_TEXT ?? 4) | (filter?.SHOW_ELEMENT ?? 1));
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const image = node.nodeType === 1 ? (node as Element) : undefined;
    if (image && !image.matches("img[data-document-image]")) continue;
    const element = image ?? node.parentElement;
    if (!element || element.closest(skipped)) continue;
    const start = text.length;
    text += image ? `[Image: ${image.getAttribute("alt") ?? ""}]` : (node.textContent ?? "");
    parts.push({ start, end: text.length, node, element });
    const block = element.closest(passageBlock) ?? pane;
    const last = blocks.at(-1);
    if (last?.element === block) last.end = text.length;
    else blocks.push({ element: block, start, end: text.length });
  }
  return { text, parts, blocks };
}

export function passagePosition(index: ReturnType<typeof indexPassages>, range: Range, start: boolean): number {
  const container = start ? range.startContainer : range.endContainer;
  const offset = start ? range.startOffset : range.endOffset;
  const boundary = range.cloneRange();
  boundary.collapse(start);
  for (const part of index.parts) {
    if (part.node === container) return part.start + offset;
    if (boundary.comparePoint(part.node, 0) >= 0) return part.start;
  }
  return index.text.length;
}

export function locatePassage(index: ReturnType<typeof indexPassages>, passage: Passage): number | undefined {
  // Identical alt text can survive an image replacement. Never reattach an old
  // comment to a new illustration, even when the Markdown itself is unchanged.
  const at = (start: number) =>
    index.text.startsWith(passage.quote, start) &&
    (!passage.imageVersion ||
      index.parts.some(
        (part) =>
          part.start === start &&
          part.node === part.element &&
          part.element.getAttribute("data-image-version") === passage.imageVersion,
      ));
  const anchor = passage.block;
  if (anchor) {
    const matches = index.blocks.flatMap(({ start, end }) => {
      const offset = start + anchor.offset;
      return offset + passage.quote.length <= end && index.text.startsWith(anchor.prefix, start) && at(offset)
        ? [offset]
        : [];
    });
    if (matches.length === 1) return matches[0];
    if (passage.offset !== undefined && matches.includes(passage.offset)) return passage.offset;
  } else if (passage.offset !== undefined && at(passage.offset)) {
    return passage.offset;
  }
  let start = index.text.indexOf(passage.quote);
  if (start < 0) return;
  // Both layouts preserve source order on the exact side checked by the caller.
  const step = passage.offset === undefined ? passage.quote.length : 1;
  for (let match = 1; match < passage.occurrence && start >= 0; match++)
    start = index.text.indexOf(passage.quote, start + step);
  return start >= 0 && at(start) ? start : undefined;
}
