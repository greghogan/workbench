import { startReviewDrafts, field, type DraftMode } from "./reading-review-draft.js";
import type { BrowserSession } from "./browser-session.js";
import { readReviewPassage } from "../../core/review/review-passage.js";
import { ResponseProblem, responseProblem } from "../http/response-problem.js";
import { Notice } from "./browser-session.js";
import { isRecord } from "../../core/runtime/values.mjs";
import { startReviewPassages } from "./reading-review-passages.js";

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
  | { kind: "inspect"; editor: string }
  | { kind: "closed" };

function readingResponse(value: unknown): ReadingResponse {
  if (isRecord(value)) {
    switch (value.kind) {
      case "inspect":
        if (typeof value.editor === "string") return { kind: "inspect", editor: value.editor };
        break;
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
      const input = draft.passageNote(form);
      const composer = draft.editor(form);
      if (input?.readOnly || !input?.hasAttribute("data-reading-anchor") || input.value || !composer) return;
      const selected = read();
      if (!selected) return;
      const anchor = JSON.stringify(selected.anchor);
      if (anchor === field(form, "passage")) return;
      draft.select(form, anchor);
      selected.place(composer);
      input.focus({ preventScroll: true });
    },
    repaintGutter,
  );
  const draft = startReviewDrafts(session, signal, status, passages.detach);
  const { memory } = draft;
  const remembered = memory(statusKey);
  if (remembered) {
    status(remembered);
    memory(statusKey, "");
  }
  const restorePassages = (pane: HTMLElement, form: HTMLFormElement) => {
    const composer = draft.editor(form);
    const anchor =
      field(form, "anchor_version") === field(form, "version") ? readReviewPassage(field(form, "passage")) : undefined;
    passages.restore(pane, form, composer && anchor ? { editor: composer, anchor } : undefined);
  };
  for (const pane of document.querySelectorAll<HTMLElement>("[data-reading-content]")) {
    const form = formFor(pane);
    if (!form) continue;
    restorePassages(pane, form);
    draft.restoreEdit(form);
  }
  // Clipboard permissions can stay undecided indefinitely. A submitted review
  // can still be handed off from Awaiting agent after the browser navigates.
  async function copyOutcome(result: Promise<boolean>) {
    let timer: number | undefined;
    try {
      return await Promise.race([
        result,
        new Promise<boolean>((resolve) => {
          timer = browser.setTimeout(() => {
            resolve(false);
          }, 1000);
        }),
      ]);
    } finally {
      if (timer !== undefined) browser.clearTimeout(timer);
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
        void copyOutcome(copyText(copy)).then((copied) => {
          reportCopy(copy, copied);
        });
        return;
      }
    },
    { signal },
  );
  const showEditor = (form: HTMLFormElement, visible: boolean) => {
    form.hidden = !visible;
    const toggle = form.parentElement?.querySelector<HTMLButtonElement>('button[value="inspect"]');
    toggle?.setAttribute("aria-expanded", String(visible));
    if (toggle) toggle.disabled = visible;
    const close = form.parentElement?.querySelector<HTMLButtonElement>(
      'form:not([data-submitted-review]) button[type="submit"]',
    );
    if (close) close.disabled = visible;
    if (visible) form.querySelector("textarea")?.focus({ preventScroll: true });
    else {
      form.removeAttribute("data-unsaved-form");
      toggle?.focus({ preventScroll: true });
    }
  };
  document.addEventListener(
    "reset",
    (event) => {
      const form = event.target;
      if (form instanceof browser.HTMLFormElement && form.hasAttribute("data-submitted-review")) {
        showEditor(form, false);
        status("", form);
      }
    },
    { signal },
  );
  document.addEventListener(
    "input",
    (event) => {
      const form = event.target instanceof browser.HTMLTextAreaElement && event.target.form;
      if (form && form.hasAttribute("data-submitted-review")) form.dataset.unsavedForm = "";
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
      const name = event.submitter?.getAttribute("name");
      const operation =
        name === "edit_comment"
          ? "edit"
          : name === "remove_comment"
            ? "remove"
            : (event.submitter?.getAttribute("value") ?? null);
      const release = draft.prepare(form, operation);
      if (!release) return;
      const body = new URLSearchParams();
      for (const [name, value] of new browser.FormData(form, event.submitter))
        if (typeof value === "string") body.append(name, value);
      const fields = form.querySelector<HTMLFieldSetElement>("[data-submitted-editor] fieldset");
      if (fields) fields.disabled = true;
      form.setAttribute("aria-busy", "true");
      session.pendingActions.add(form);
      const deadline = new browser.AbortController();
      const timeout = browser.setTimeout(() => {
        deadline.abort();
      }, 30_000);
      const requestSignal = browser.AbortSignal.any([signal, session.signal, deadline.signal]);
      const active = () => !signal.aborted && !session.isStopped() && form.isConnected;
      const request = browser
        .fetch(form.action, {
          signal: requestSignal,
          method: "POST",
          body,
          headers: { Accept: "application/json" },
        })
        .then(async (response) => {
          if (!response.ok) throw await responseProblem(response);
          const result = readingResponse(await response.json());
          requestSignal.throwIfAborted();
          return result;
        })
        .finally(() => {
          browser.clearTimeout(timeout);
        });
      // Start within the user gesture. If permission is denied before the server
      // answers, the browser may never consume the ClipboardItem's promise.
      let clipboard: Promise<boolean> | undefined;
      if ((operation === "submit" || operation === "revise") && typeof browser.ClipboardItem === "function") {
        const text = request.then((result) => {
          if (result.kind !== "submitted" || !result.instruction) throw new Error("No agent instruction was returned");
          return new Blob([result.instruction], { type: "text/plain" });
        });
        void text.catch(() => undefined);
        clipboard = (async () => {
          try {
            await browser.navigator.clipboard.write([new browser.ClipboardItem({ "text/plain": text })]);
            return true;
          } catch {
            return false;
          }
        })();
      }
      void (async () => {
        try {
          const result = await request;
          if (!active()) return;
          if (result.kind === "inspect") {
            const editor = form.querySelector("[data-submitted-editor]");
            if (!editor) throw new Error("Refresh to view the submitted review.");
            editor.innerHTML = result.editor;
            showEditor(form, true);
            return;
          }
          if (result.kind === "draft") {
            const switching = operation === "start" || operation === "clear" || operation === "update";
            const mode = result.mode === null ? { id: "", version: "" } : result.mode;
            if (switching && !mode) throw new Error("Review mode changed. Refresh the page to see the current draft.");
            const documentBottom = switching ? readingPane(form)?.getBoundingClientRect().bottom : undefined;
            if (operation === "clear") draft.closeEdit(form, false);
            const pane = updateComments(form, result.comments, result.version);
            draft.saved(form, operation, body, mode);
            if (pane) restorePassages(pane, form);
            if (operation === "edit") {
              const index = body.get("edit_comment");
              document
                .querySelector<HTMLButtonElement>(`[form="${form.id}"][data-reading-edit="${index ?? ""}"]`)
                ?.focus({ preventScroll: true });
            }
            if (switching) {
              status(operation === "clear" ? "Review draft cleared." : "", form);
              if (pane && documentBottom !== undefined)
                browser.scrollBy(0, pane.getBoundingClientRect().bottom - documentBottom);
              if (operation === "clear") form.parentElement?.focus({ preventScroll: true });
            } else status(operation === "remove" ? "Draft comment removed." : "Comment saved to draft.", form);
            return;
          }
          if (result.kind === "closed") {
            session.refreshWhenIdle();
            return;
          }
          const { instruction } = result;
          const destination = new URL(result.redirect, browser.location.href);
          if (destination.origin !== browser.location.origin) throw new Error("Invalid review destination");
          if (operation === "revise") form.removeAttribute("data-unsaved-form");
          else draft.forget(form);
          const feedbackKey = "workbench-review-status:" + destination.pathname + destination.search;
          if (instruction) {
            const copied = await copyOutcome(clipboard ?? copyText(instruction));
            if (!active()) return;
            memory(
              feedbackKey,
              copied
                ? "Review submitted. Agent instruction copied."
                : "Review submitted. Use Copy instruction under Awaiting agent.",
            );
          }
          session.navigate(form, () => {
            browser.location.replace(destination.href);
          });
        } catch (error) {
          if (!active()) return;
          const message = deadline.signal.aborted
            ? "The save could not be confirmed. Your text is still here. Retry the same action to check the saved review."
            : error instanceof Error
              ? error.message
              : String(error);
          if (error instanceof ResponseProblem && error.recovery)
            session.notify(message, Notice.Action, error.recovery);
          else status(message, form);
        } finally {
          if (fields) fields.disabled = false;
          release();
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
