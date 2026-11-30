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
      if (!input?.hasAttribute("data-reading-anchor") || input.value || !composer) return;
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
      form.setAttribute("aria-busy", "true");
      session.pendingActions.add(form);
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
          draft.forget(form);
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
          session.navigate(form, () => {
            browser.location.replace(destination.href);
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (error instanceof ResponseProblem && error.recovery)
            session.notify(message, Notice.Action, error.recovery);
          else status(message, form);
        } finally {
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
