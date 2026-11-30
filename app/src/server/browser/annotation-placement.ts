import { annotationSelector, passageBlock } from "./passage-index.js";

const annotationRow = "data-reading-annotation-row";

export function pruneAnnotationRow(cell: HTMLElement | null): void {
  if (cell && !cell.childElementCount && cell.parentElement?.hasAttribute(annotationRow)) cell.parentElement.remove();
}

export function placeAnnotation(pane: HTMLElement, annotation: HTMLElement, end: Element): void {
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
  const block = end.closest("[data-diagram-comparison]") ?? end.closest(passageBlock);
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
