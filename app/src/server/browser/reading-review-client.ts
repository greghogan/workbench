import type { BrowserSession } from "./browser-session.js";
import { readReviewPassage } from "../../core/review/review-passage.js";
import { ResponseProblem, responseProblem } from "../http/response-problem.js";
import { Notice } from "./browser-session.js";
import { isRecord } from "../../core/runtime/values.mjs";
import { startReviewPassages } from "./reading-review-passages.js";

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

export function startReadingReviews(
  session: BrowserSession,
  repaintGutter: (annotation: HTMLElement) => void,
): () => void {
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
        passages.detach(old);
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
      passages.detach(note);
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
    input.setSelectionRange(input.value.length, input.value.length);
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
        const home = draftContent(form);
        passages.detach(composer, home ?? undefined);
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
  const formFor = (pane: HTMLElement) => {
    const form = document.getElementById("reading-form-" + (pane.dataset.readingContent ?? ""));
    return form instanceof browser.HTMLFormElement ? form : undefined;
  };
  const passages = startReviewPassages(
    browser,
    signal,
    (pane, read) => {
      const form = formFor(pane);
      if (!form) return;
      const input = passageNote(form);
      const composer = editor(form);
      if (!input?.hasAttribute("data-reading-anchor") || input.value || !composer) return;
      const selected = read();
      if (!selected) return;
      const anchor = JSON.stringify(selected.anchor);
      if (anchor === field(form, "passage")) return;
      setPassage(form, anchor, field(form, "version"));
      syncDraftInputs(form);
      selected.place(composer);
      input.focus({ preventScroll: true });
    },
    repaintGutter,
  );
  const restorePassages = (pane: HTMLElement, form: HTMLFormElement) => {
    const composer = editor(form);
    const anchor =
      field(form, "anchor_version") === field(form, "version") ? readReviewPassage(field(form, "passage")) : undefined;
    passages.restore(pane, form, composer && anchor ? { editor: composer, anchor } : undefined);
  };
  for (const form of document.querySelectorAll<HTMLFormElement>("form[data-reading-form]")) {
    restoreDraftFields(form);
    updateButtons(form);
  }
  for (const pane of document.querySelectorAll<HTMLElement>("[data-reading-content]")) {
    const form = formFor(pane);
    if (!form) continue;
    restorePassages(pane, form);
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
            if (pane) restorePassages(pane, form);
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
    passages.close();
  };
}
