import type { BrowserSession } from "./browser-session.js";
import { readReviewPassage, type ReviewPassage as Passage } from "../../core/review/review-passage.js";
import { ResponseProblem, responseProblem } from "../http/response-problem.js";
import { Notice } from "./browser-session.js";
import { isRecord } from "../../core/runtime/values.mjs";

interface DraftMode {
  id: string;
  version: string;
}

function readDraftMode(value: unknown): DraftMode | undefined {
  if (
    value &&
    typeof value === "object" &&
    "id" in value &&
    typeof value.id === "string" &&
    "version" in value &&
    typeof value.version === "string"
  )
    return { id: value.id, version: value.version };
  return undefined;
}

type ReadingResponse =
  | { kind: "draft"; comments: string; version: string; mode?: DraftMode | null }
  | { kind: "submitted"; redirect: string; instruction?: string }
  | { kind: "closed" };

function readingResponse(value: unknown): ReadingResponse {
  if (isRecord(value)) {
    switch (value.kind) {
      case "closed":
        return { kind: "closed" };
      case "submitted":
        if (
          typeof value.redirect === "string" &&
          (value.instruction === undefined || typeof value.instruction === "string")
        )
          return {
            kind: "submitted",
            redirect: value.redirect,
            ...(value.instruction ? { instruction: value.instruction } : {}),
          };
        break;
      case "draft": {
        const mode = value.mode === null ? null : readDraftMode(value.mode);
        if (
          typeof value.comments === "string" &&
          typeof value.version === "string" &&
          (value.mode === undefined || mode !== undefined)
        )
          return {
            kind: "draft",
            comments: value.comments,
            version: value.version,
            ...(mode === undefined ? {} : { mode }),
          };
        break;
      }
    }
  }
  throw new Error("Invalid review response. Refresh to see the current draft.");
}

const annotationSelector = "[data-reading-editor],[data-reading-note]";
const reviewChrome = ".column-labels,.diff-separator,.diagram-tools,.reading-image-problem,.sr-only";
const sideOf = (node: Element) =>
  node.closest<HTMLElement>("[data-diff-side]")?.dataset.diffSide ??
  node.closest<HTMLElement>("[data-side]")?.dataset.side ??
  (node.closest("del") ? "before" : (node.closest<HTMLElement>("[data-reading-side]")?.dataset.readingSide ?? "after"));
const outsidePassage = (side: Passage["side"]) =>
  (side === "before"
    ? 'ins,[data-diff-side="after"],[data-side="after"]'
    : 'del,[data-diff-side="before"],[data-side="before"]') +
  "," +
  annotationSelector +
  "," +
  reviewChrome;

const passageBlock = "p,pre,li,blockquote,h1,h2,h3,h4,h5,h6,td,th";

function placeAnnotation(pane: HTMLElement, annotation: HTMLElement, end: Element): void {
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

function indexPassages(pane: HTMLElement, side: Passage["side"]) {
  const parts: { start: number; end: number; node: Node; element: Element }[] = [];
  const blocks: { element: Element; start: number; end: number }[] = [];
  let text = "";
  const skipped = outsidePassage(side);
  const walker = pane.ownerDocument.createTreeWalker(pane, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const element = node.parentElement;
    if (!element || element.closest(skipped)) continue;
    const start = text.length;
    text += node.textContent ?? "";
    parts.push({ start, end: text.length, node, element });
    const block = element.closest(passageBlock) ?? pane;
    const last = blocks.at(-1);
    if (last?.element === block) last.end = text.length;
    else blocks.push({ element: block, start, end: text.length });
  }
  return { text, parts, blocks };
}

function passagePosition(index: ReturnType<typeof indexPassages>, range: Range, start: boolean): number {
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

function locatePassage(index: ReturnType<typeof indexPassages>, passage: Passage): number | undefined {
  const at = (start: number) => index.text.startsWith(passage.quote, start);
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
  return start >= 0 ? start : undefined;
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
      range.setStart(part.node, from - part.start);
      range.setEnd(part.node, to - part.start);
      ranges.push(range);
      // Selection can include whitespace between blocks. Attach the editor to the selected prose.
      if (index.text.slice(from, to).trim()) anchor = part.element;
    }
    if (part.end >= end) break;
  }
  if (!anchor) return;
  placeAnnotation(pane, annotation, anchor);
  mark(annotation, ranges);
}

function restoreAnnotations(
  pane: HTMLElement,
  form: HTMLFormElement,
  editor: HTMLElement | null,
  mark: MarkPassage,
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
    ...form.querySelectorAll<HTMLElement>("[data-reading-note]"),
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
  const anchor = form.querySelector<HTMLInputElement>('input[name="passage"]')?.value;
  const anchorVersion = form.querySelector<HTMLInputElement>('input[name="anchor_version"]')?.value;
  if (editor && anchor && anchorVersion === form.querySelector<HTMLInputElement>('input[name="version"]')?.value) {
    const passage = readReviewPassage(anchor);
    if (passage) restore(editor, passage);
  }
}

function passageMarks(browser: BrowserSession["browser"]) {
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

export function startReadingReviews(session: BrowserSession): () => void {
  const { browser, document } = session;
  const imageUnavailable = (image: HTMLImageElement) => {
    const message = document.createElement("span");
    message.className = "muted reading-image-problem";
    message.textContent = image.alt ? `Image unavailable: ${image.alt}` : "Image unavailable";
    image.replaceWith(message);
  };
  document.addEventListener(
    "error",
    (event) => {
      const image = event.target;
      if (image instanceof browser.HTMLImageElement && image.hasAttribute("data-document-image"))
        imageUnavailable(image);
    },
    { capture: true, signal: session.signal },
  );
  for (const image of document.querySelectorAll<HTMLImageElement>("img[data-document-image]"))
    if (image.complete && !image.naturalWidth) imageUnavailable(image);
  const controller = new browser.AbortController();
  const { signal } = controller;
  const markings = passageMarks(browser);
  const mark: MarkPassage = (annotation, ranges) => {
    markings?.mark(annotation, ranges);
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
  const statusKey = "workbench-review-status:" + browser.location.pathname + browser.location.search;
  const status = (message: string, form?: HTMLFormElement) => {
    const feedback =
      form?.parentElement?.querySelector<HTMLElement>("[data-reading-status]") ??
      document.querySelector<HTMLElement>("[data-reading-status]");
    if (feedback) feedback.textContent = message;
  };
  const field = (form: HTMLFormElement, name: string) =>
    form.querySelector<HTMLInputElement>('input[name="' + name + '"]')?.value ?? "";
  const readingPane = (form: HTMLFormElement) =>
    document.querySelector<HTMLElement>(`[data-reading-content="${field(form, "key")}"]`);
  const updateComments = (form: HTMLFormElement, html: string, version: string) => {
    const pane = readingPane(form);
    const list = form.querySelector("[data-reading-comments-list]");
    const versionField = form.querySelector<HTMLInputElement>('input[name="comments_version"]');
    const template = document.createElement("template");
    template.innerHTML = html;
    const updated = template.content.querySelector("[data-reading-comments-list]");
    if (!list || !updated || !versionField)
      throw new Error("The draft was saved. Refresh the page to display its comments.");
    const inlines = new Map(
      [...(pane?.querySelectorAll<HTMLElement>("[data-reading-note]") ?? [])].map(
        (note) => [note.dataset.readingCommentId, note] as const,
      ),
    );
    for (const note of updated.querySelectorAll<HTMLElement>("[data-reading-comment-id]")) {
      const old = inlines.get(note.dataset.readingCommentId);
      if (!old) continue;
      inlines.delete(note.dataset.readingCommentId);
      const oldText = old.querySelector<HTMLButtonElement>("[data-reading-edit]");
      const text = note.querySelector<HTMLButtonElement>("[data-reading-edit]");
      const oldRemove = old.querySelector<HTMLButtonElement>("button[name=remove_comment]");
      const remove = note.querySelector<HTMLButtonElement>("button[name=remove_comment]");
      if (!oldText || !text || !oldRemove || !remove) {
        mark(old);
        old.remove();
        continue;
      }
      oldText.dataset.readingEdit = text.dataset.readingEdit ?? "";
      oldText
        .querySelector("[data-reading-comment-text]")
        ?.replaceChildren(text.querySelector("[data-reading-comment-text]")?.textContent ?? "");
      oldText.hidden = false;
      old.querySelector(".reading-comment-editor")?.remove();
      oldRemove.value = remove.value;
      oldRemove.setAttribute("aria-label", remove.getAttribute("aria-label") ?? "Remove comment");
      note.remove();
    }
    for (const note of inlines.values()) {
      mark(note);
      note.remove();
    }
    const hasComments = updated.childElementCount > 0 || !!pane?.querySelector("[data-reading-comment-id]");
    list.replaceWith(updated);
    form.toggleAttribute("data-reading-comments", hasComments);
    versionField.value = version;
    return pane;
  };
  const memory = (key: string, change?: string) => {
    try {
      if (change === undefined) return browser.sessionStorage.getItem(key);
      if (change) browser.sessionStorage.setItem(key, change);
      else browser.sessionStorage.removeItem(key);
    } catch {
      // The server still retains the draft and its saved comments.
    }
    return null;
  };
  const remembered = memory(statusKey);
  if (remembered) {
    status(remembered);
    memory(statusKey, "");
  }
  const draftKey = (form: HTMLFormElement) => "workbench-review-input:" + field(form, "draft");
  const editKey = (form: HTMLFormElement) => draftKey(form) + ":edit";
  const draftContent = (form: HTMLFormElement) => form.querySelector<HTMLElement>("[data-reading-draft]");
  const editor = (form: HTMLFormElement) => document.getElementById(form.id + "-editor");
  const commentEditor = (form: HTMLFormElement) => document.getElementById(form.id + "-comment-editor");
  const editField = (form: HTMLFormElement) => commentEditor(form)?.querySelector("textarea");
  const closeEdit = (form: HTMLFormElement, focus: boolean) => {
    const edit = commentEditor(form);
    const text = edit?.parentElement?.querySelector<HTMLButtonElement>("[data-reading-edit]");
    edit?.remove();
    delete form.dataset.unsavedForm;
    memory(editKey(form), "");
    if (text) {
      text.hidden = false;
      if (focus) text.focus({ preventScroll: true });
    }
  };
  const startEdit = (form: HTMLFormElement, text: HTMLButtonElement, retained?: string) => {
    const existing = editField(form);
    if (existing) {
      existing.focus();
      return;
    }
    const template = form.querySelector<HTMLTemplateElement>("[data-reading-comment-editor]");
    if (!template) return;
    const fragment = document.importNode(template.content, true);
    const input = fragment.querySelector("textarea");
    const save = fragment.querySelector<HTMLButtonElement>('button[name="edit_comment"]');
    if (!input || !save) return;
    input.defaultValue = text.querySelector("[data-reading-comment-text]")?.textContent ?? "";
    if (retained !== undefined) {
      input.value = retained;
      form.toggleAttribute("data-unsaved-form", input.value !== input.defaultValue);
    }
    save.value = text.dataset.readingEdit ?? "";
    text.hidden = true;
    text.after(fragment);
    input.focus();
  };
  const wholeNote = (form: HTMLFormElement) => form.querySelector<HTMLTextAreaElement>('textarea[name="comment"]');
  const passageNote = (form: HTMLFormElement) =>
    editor(form)?.querySelector<HTMLTextAreaElement>('textarea[name="passage_comment"]');
  const addPassage = (form: HTMLFormElement) =>
    editor(form)?.querySelector<HTMLButtonElement>('button[value="add-passage"]');
  const updateButtons = (form: HTMLFormElement) => {
    const add = addPassage(form);
    const submit = form.querySelector<HTMLButtonElement>('button[value="submit"]');
    if (add) add.disabled = !field(form, "passage") || !passageNote(form)?.value.trim();
    if (submit) submit.disabled = !form.hasAttribute("data-reading-comments") && !wholeNote(form)?.value.trim();
  };
  const syncDraftInputs = (form: HTMLFormElement) => {
    updateButtons(form);
    const whole = wholeNote(form),
      passage = passageNote(form);
    if (field(form, "draft") && whole && passage)
      memory(
        draftKey(form),
        JSON.stringify({
          text: whole.value,
          passageText: passage.value,
          passage: field(form, "passage"),
          version: field(form, "anchor_version"),
        }),
      );
  };
  const setPassage = (form: HTMLFormElement, passage: string, version: string) => {
    const anchor = form.querySelector<HTMLInputElement>('input[name="anchor_version"]');
    if (anchor) anchor.value = version;
    const input = form.querySelector<HTMLInputElement>('input[name="passage"]');
    if (input) input.value = passage;
    const composer = editor(form);
    if (composer) {
      composer.hidden = !passage;
      if (!passage) {
        mark(composer);
        const home = draftContent(form);
        if (home && composer.parentElement !== home) home.append(composer);
      }
    }
  };
  const restoreDraftFields = (form: HTMLFormElement) => {
    if (!field(form, "draft")) return;
    const whole = wholeNote(form),
      passage = passageNote(form);
    const stored = whole && passage && memory(draftKey(form));
    if (!whole || !passage || !stored) return;
    try {
      const value: unknown = JSON.parse(stored);
      if (value && typeof value === "object" && "text" in value && typeof value.text === "string") {
        const anchor = "passage" in value && typeof value.passage === "string" ? value.passage : "";
        const savedPassage =
          "passageText" in value && typeof value.passageText === "string" ? value.passageText : undefined;
        whole.value = anchor && savedPassage === undefined ? "" : value.text;
        if (
          anchor &&
          "version" in value &&
          (value.version === field(form, "version") || value.version === field(form, "draft_version"))
        ) {
          passage.value = savedPassage ?? value.text;
          setPassage(form, anchor, value.version);
        }
      }
    } catch {
      /* A corrupt local editor buffer does not prevent reviewing the document. */
    }
  };
  const setDraftMode = (form: HTMLFormElement, mode: DraftMode) => {
    const active = mode.id !== "";
    if (!active) {
      memory(draftKey(form), "");
      setPassage(form, "", field(form, "version"));
      const whole = wholeNote(form);
      const passage = passageNote(form);
      if (whole) whole.value = "";
      if (passage) passage.value = "";
    }
    for (const [name, value] of [
      ["draft", mode.id],
      ["draft_version", mode.version],
    ] as const) {
      const input = form.querySelector<HTMLInputElement>(`input[name="${name}"]`);
      if (input) input.value = value;
    }
    const draft = draftContent(form);
    if (draft) draft.hidden = !active;
    form.parentElement?.classList.toggle("reading-review", active);
    for (const control of document.querySelectorAll<HTMLElement>(`[data-reading-inactive="${form.id}"]`))
      control.hidden = active;
    const stale = active && mode.version !== field(form, "version");
    for (const control of form.querySelectorAll<HTMLElement>("[data-reading-stale]")) control.hidden = !stale;
    passageNote(form)?.toggleAttribute("data-reading-anchor", active && !stale);
    restoreDraftFields(form);
  };
  for (const form of document.querySelectorAll<HTMLFormElement>("form[data-reading-form]")) {
    restoreDraftFields(form);
    updateButtons(form);
  }
  for (const pane of document.querySelectorAll<HTMLElement>("[data-reading-content]")) {
    const form = document.getElementById("reading-form-" + (pane.dataset.readingContent ?? ""));
    if (!(form instanceof browser.HTMLFormElement)) continue;
    restoreAnnotations(pane, form, editor(form), mark);
    const saved = memory(editKey(form));
    if (!saved) continue;
    try {
      const edit: unknown = JSON.parse(saved);
      if (!isRecord(edit) || typeof edit.id !== "string" || typeof edit.text !== "string") continue;
      const note = [...document.querySelectorAll<HTMLButtonElement>(`[form="${form.id}"][data-reading-edit]`)].find(
        (button) => button.dataset.readingEdit === edit.id,
      );
      if (note) {
        startEdit(form, note, edit.text);
        status("Your unsaved comment edit was restored.", form);
      } else {
        const whole = wholeNote(form);
        if (!whole) continue;
        whole.value = [whole.value, edit.text].filter(Boolean).join("\n\n");
        memory(editKey(form), "");
        syncDraftInputs(form);
        status("The original comment was removed. Your edit is in Whole-document comments.", form);
      }
    } catch {
      // Individual unsent edits can be discarded if their local buffer is unreadable.
    }
  }
  const elementOf = (node: Node) => (node instanceof browser.Element ? node : node.parentElement);
  const captureSelection = (tripleClick?: Element) => {
    const paragraph = tripleClick?.closest("p");
    const selection = document.getSelection();
    const range = selection?.rangeCount === 1 ? selection.getRangeAt(0) : undefined;
    if (!paragraph && (!range || range.collapsed)) return;
    const start = paragraph ? tripleClick : range && elementOf(range.startContainer),
      end = paragraph ?? (range && elementOf(range.endContainer));
    if (!start || !end) return;
    const pane = start.closest<HTMLElement>("[data-reading-content]");
    const key = pane?.dataset.readingContent;
    if (
      !pane ||
      !key ||
      end.closest("[data-reading-content]") !== pane ||
      start.closest(annotationSelector) ||
      end.closest(annotationSelector)
    )
      return;
    const form = document.getElementById("reading-form-" + key);
    if (!(form instanceof browser.HTMLFormElement)) return;
    const input = passageNote(form),
      commentEditor = editor(form);
    if (!input?.hasAttribute("data-reading-anchor") || input.value || !commentEditor) return;
    const side = sideOf(start) === "before" ? "before" : "after";
    const index = indexPassages(pane, side);
    let offset: number, quote: string;
    if (paragraph) {
      const bounds = index.blocks.find(({ element }) => element === paragraph);
      if (!bounds) return;
      offset = bounds.start;
      quote = index.text.slice(offset, bounds.end);
    } else {
      if (!range || side !== sideOf(end) || range.cloneContents().querySelector(outsidePassage(side))) return;
      quote = range.toString();
      offset = passagePosition(index, range, true);
      if (index.text.slice(offset, passagePosition(index, range, false)) !== quote) return;
    }
    if (!quote.trim() || quote.length > 8192) return;
    let occurrence = 1;
    for (let at = index.text.indexOf(quote); at >= 0 && at < offset; at = index.text.indexOf(quote, at + 1))
      occurrence++;
    const block = index.blocks.find(({ start, end }) => start <= offset && offset + quote.length <= end);
    const passage = JSON.stringify({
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
    });
    if (passage === field(form, "passage")) return;
    setPassage(form, passage, field(form, "version"));
    syncDraftInputs(form);

    showPassage(pane, commentEditor, index, offset, offset + quote.length, mark);
    input.focus({ preventScroll: true });
  };
  let selectionPointer: number | undefined;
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
      if (event.target.closest("[data-reading-content]") && !event.target.closest(annotationSelector))
        selectionPointer = event.pointerId;
    },
    { signal },
  );
  document.addEventListener(
    "mousedown",
    (event) => {
      if (selectionPointer !== undefined && event.button === 0) mouseClicks = event.detail;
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
  const copyText = async (instruction: string) => {
    try {
      await browser.navigator.clipboard.writeText(instruction);
      return true;
    } catch {
      return false;
    }
  };
  const reportCopy = (instruction: string, copied: boolean) => {
    if (!copied) {
      const manual = document.querySelector<HTMLTextAreaElement>("[data-reading-manual-copy]");
      if (manual) {
        manual.hidden = false;
        manual.value = instruction;
        manual.focus();
        manual.select();
      }
    }
    status(copied ? "Agent instruction copied." : "Select and copy the agent instruction.");
  };
  document.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof browser.Element)) return;
      const copy = event.target.closest<HTMLElement>("[data-reading-copy]")?.dataset.readingCopy;
      if (copy) {
        void copyText(copy).then((copied) => {
          reportCopy(copy, copied);
        });
        return;
      }
      const cancel = event.target.closest<HTMLButtonElement>("[data-reading-cancel-passage]");
      const edit = event.target.closest<HTMLButtonElement>("[data-reading-edit],[data-reading-cancel-edit]");
      if (edit?.form) {
        if (!session.pendingActions.has(edit.form)) {
          if (edit.hasAttribute("data-reading-cancel-edit")) closeEdit(edit.form, true);
          else startEdit(edit.form, edit);
        }
        return;
      }
      if (!cancel?.form) return;
      const input = passageNote(cancel.form);
      if (input) input.value = "";
      document.getSelection()?.removeAllRanges();
      setPassage(cancel.form, "", field(cancel.form, "version"));
      syncDraftInputs(cancel.form);
    },
    { signal },
  );
  document.addEventListener(
    "input",
    (event) => {
      if (!(event.target instanceof browser.HTMLTextAreaElement)) return;
      const input = event.target;
      const form = input.form;
      if (!form?.matches("[data-reading-form]")) return;
      if (input.name === "edited_comment") {
        form.toggleAttribute("data-unsaved-form", input.value !== input.defaultValue);
        const id = input.parentElement?.querySelector<HTMLButtonElement>('button[name="edit_comment"]')?.value;
        memory(
          editKey(form),
          id && input.value !== input.defaultValue ? JSON.stringify({ id, text: input.value }) : "",
        );
      } else syncDraftInputs(form);
    },
    { signal },
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (
        event.key !== "Enter" ||
        !event.shiftKey ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.isComposing ||
        event.repeat ||
        !(event.target instanceof browser.HTMLTextAreaElement) ||
        event.target.name !== "passage_comment"
      )
        return;
      const form = event.target.form;
      if (!form) return;
      event.preventDefault();
      const button = addPassage(form);
      if (button && !button.disabled) form.requestSubmit(button);
    },
    { signal },
  );
  document.addEventListener(
    "submit",
    (event) => {
      const form = event.target;
      if (!(form instanceof browser.HTMLFormElement) || !form.hasAttribute("data-reading-form")) return;
      event.preventDefault();
      if (form.getAttribute("aria-busy") === "true") return;
      if (event.submitter instanceof browser.HTMLButtonElement && event.submitter.disabled) return;
      const existingEdit = editField(form);
      const editing = event.submitter?.getAttribute("name") === "edit_comment";
      const clearing = event.submitter?.getAttribute("value") === "clear";
      if (existingEdit && !editing && !clearing) {
        if (form.hasAttribute("data-unsaved-form")) {
          status("Save or cancel the comment edit first.", form);
          existingEdit.focus();
          return;
        }
        closeEdit(form, false);
      }
      form.setAttribute("aria-busy", "true");
      session.pendingActions.add(form);
      const body = new URLSearchParams();
      for (const [name, value] of new browser.FormData(form, event.submitter))
        if (typeof value === "string") body.append(name, value);
      const operation = editing ? "edit" : body.has("remove_comment") ? "remove" : body.get("operation");
      const fieldsInFlight =
        operation === "submit" || operation === "clear"
          ? [existingEdit, wholeNote(form), passageNote(form)]
          : editing
            ? [existingEdit]
            : [];
      for (const field of fieldsInFlight) if (field) field.readOnly = true;
      const request = browser
        .fetch(form.action, {
          method: "POST",
          body,
          headers: { Accept: "application/json" },
        })
        .then(async (response) => {
          if (!response.ok) throw await responseProblem(response);
          return readingResponse(await response.json());
        });
      const clipboard =
        operation === "submit" && typeof browser.ClipboardItem === "function"
          ? Promise.resolve()
              .then(() =>
                browser.navigator.clipboard.write([
                  new browser.ClipboardItem({
                    "text/plain": request.then((result) => {
                      const instruction = "instruction" in result ? result.instruction : undefined;
                      if (!instruction) throw new Error("No agent instruction was returned");
                      return new Blob([instruction], { type: "text/plain" });
                    }),
                  }),
                ]),
              )
              .then(
                () => true,
                () => false,
              )
          : undefined;
      void (async () => {
        try {
          const result = await request;
          if (result.kind === "draft") {
            const switching = operation === "start" || operation === "clear" || operation === "update";
            const mode = result.mode === null ? { id: "", version: "" } : result.mode;
            if (switching && !mode) throw new Error("Review mode changed. Refresh the page to see the current draft.");
            const documentBottom = switching ? readingPane(form)?.getBoundingClientRect().bottom : undefined;
            if (clearing) closeEdit(form, false);
            const pane = updateComments(form, result.comments, result.version);
            if (mode) setDraftMode(form, mode);
            if (operation === "edit") {
              delete form.dataset.unsavedForm;
              memory(editKey(form), "");
            }
            if (operation === "add-passage" || operation === "update") {
              const input = passageNote(form);
              if (input?.value === body.get("passage_comment")) {
                input.value = "";
                setPassage(form, "", field(form, "version"));
              }
            }
            syncDraftInputs(form);
            if (pane) restoreAnnotations(pane, form, editor(form), mark);
            if (operation === "edit") {
              const index = body.get("edit_comment");
              document
                .querySelector<HTMLButtonElement>(`[form="${form.id}"][data-reading-edit="${index ?? ""}"]`)
                ?.focus({ preventScroll: true });
            }
            if (switching) {
              status(clearing ? "Review draft cleared." : "", form);
              if (pane && documentBottom !== undefined)
                browser.scrollBy(0, pane.getBoundingClientRect().bottom - documentBottom);
              if (clearing) form.parentElement?.focus({ preventScroll: true });
            } else status(operation === "remove" ? "Draft comment removed." : "Comment saved to draft.", form);
            return;
          }
          if (result.kind === "closed") {
            session.refreshWhenIdle();
            return;
          }
          memory(draftKey(form), "");
          const { instruction } = result;
          const destination = new URL(result.redirect, browser.location.href);
          if (destination.origin !== browser.location.origin) throw new Error("Invalid review destination");
          const feedbackKey = "workbench-review-status:" + destination.pathname + destination.search;
          if (instruction) {
            const copied = clipboard ? await clipboard : await copyText(instruction);
            memory(
              feedbackKey,
              copied
                ? "Review submitted. Agent instruction copied."
                : "Review submitted. Use Copy instruction under Awaiting agent.",
            );
          }
          session.pendingActions.delete(form);
          browser.location.replace(destination.href);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (error instanceof ResponseProblem && error.recovery)
            session.notify(message, Notice.Action, error.recovery);
          else status(message, form);
        } finally {
          for (const field of fieldsInFlight) if (field) field.readOnly = false;
          form.removeAttribute("aria-busy");
          session.finishAction(form);
        }
      })();
    },
    { signal },
  );
  return () => {
    controller.abort();
    cancelSelection();
    markings?.close();
  };
}
