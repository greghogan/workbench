import type { BrowserSession } from "./browser-session.js";
import { field, reviewSession, recoveredDraft, recoveredEdit } from "./reading-review-storage.js";
export interface DraftMode {
  id: string;
  version: string;
}

interface PassageInput {
  anchor: string;
  version: string;
  text: string;
}

// A save response owns only the submitted selection. Equal text can be typed on a different passage.
export function savedPassage(current: PassageInput, body: URLSearchParams) {
  return (
    current.anchor === body.get("passage") &&
    current.version === body.get("anchor_version") &&
    current.text === body.get("passage_comment")
  );
}

export function draftActions(anchor: string, passage: string, whole: string, hasSaved: boolean, editing: boolean) {
  const composing = Boolean(anchor || passage.trim());
  return {
    add: Boolean(anchor && passage.trim()) && !editing,
    submit: !composing && !editing && (hasSaved || Boolean(whole.trim())),
  };
}

export { field } from "./reading-review-storage.js";

// The server owns saved comments. This controller owns unsent input, its local
// recovery copy and the actions available while a request is outstanding.
export function startReviewDrafts(
  session: BrowserSession,
  signal: AbortSignal,
  status: (message: string, form: HTMLFormElement) => void,
  detach: (node: HTMLElement, home?: HTMLElement) => void,
) {
  const { browser, document } = session;
  const { memory, draftKey, editKey } = reviewSession(browser);
  const draftContent = (form: HTMLFormElement) => form.querySelector<HTMLElement>("[data-reading-draft]");
  const editor = (form: HTMLFormElement) => document.getElementById(form.id + "-editor");
  const commentEditor = (form: HTMLFormElement) => document.getElementById(form.id + "-comment-editor");
  const editField = (form: HTMLFormElement) => commentEditor(form)?.querySelector("textarea");
  const forget = (form: HTMLFormElement) => {
    memory(draftKey(form), "");
    memory(editKey(form), "");
  };
  const closeEdit = (form: HTMLFormElement, focus: boolean) => {
    const edit = commentEditor(form);
    const text = edit?.parentElement?.querySelector<HTMLButtonElement>("[data-reading-edit]");
    edit?.remove();
    updateButtons(form);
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
    if (retained !== undefined) input.value = retained;
    save.value = text.dataset.readingEdit ?? "";
    const syncEdit = () => {
      const changed = input.value !== input.defaultValue;
      save.disabled = !input.value.trim();
      form.toggleAttribute("data-unsaved-form", changed);
      memory(editKey(form), changed ? JSON.stringify({ id: save.value, text: input.value }) : "");
    };
    syncEdit();
    input.addEventListener("input", syncEdit);
    text.hidden = true;
    text.after(fragment);
    updateButtons(form);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  };
  const wholeNote = (form: HTMLFormElement) => form.querySelector<HTMLTextAreaElement>('textarea[name="comment"]');
  const passageNote = (form: HTMLFormElement) =>
    editor(form)?.querySelector<HTMLTextAreaElement>('textarea[name="passage_comment"]');
  const addPassage = (form: HTMLFormElement) =>
    editor(form)?.querySelector<HTMLButtonElement>('button[value="add-passage"]');
  const passageState = (form: HTMLFormElement): PassageInput => ({
    anchor: field(form, "passage"),
    version: field(form, "anchor_version"),
    text: passageNote(form)?.value ?? "",
  });
  // Buttons, submission and recovery must all observe the same selection and version.
  const draftState = (form: HTMLFormElement) => ({
    passage: passageState(form),
    whole: wholeNote(form)?.value ?? "",
    hasSaved: form.hasAttribute("data-reading-comments"),
    editing: Boolean(editField(form)),
  });
  const actionsFor = ({ passage, whole, hasSaved, editing }: ReturnType<typeof draftState>) =>
    draftActions(passage.anchor, passage.text, whole, hasSaved, editing);
  const updateButtons = (form: HTMLFormElement, actions = actionsFor(draftState(form))) => {
    const add = addPassage(form);
    const submit = form.querySelector<HTMLButtonElement>('button[value="submit"]');
    if (add) add.disabled = !actions.add;
    if (submit) submit.disabled = !actions.submit;
  };
  const syncDraftInputs = (form: HTMLFormElement) => {
    const state = draftState(form);
    const { passage, whole } = state;
    updateButtons(form, actionsFor(state));
    if (field(form, "draft"))
      memory(
        draftKey(form),
        JSON.stringify({ text: whole, passageText: passage.text, passage: passage.anchor, version: passage.version }),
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
        detach(composer, home ?? undefined);
      }
    }
  };
  const restoreDraftFields = (form: HTMLFormElement) => {
    if (!field(form, "draft")) return;
    const whole = wholeNote(form),
      passage = passageNote(form);
    const stored = whole && passage && memory(draftKey(form));
    if (!whole || !passage || !stored) return;
    const draft = recoveredDraft(stored, [field(form, "version"), field(form, "draft_version")]);
    if (!draft) return;
    whole.value = draft.whole;
    if (draft.passage) {
      passage.value = draft.passage.note;
      setPassage(form, draft.passage.anchor, draft.passage.version);
    } else if (draft.detached) {
      setPassage(form, "", field(form, "version"));
      passage.value = "";
      syncDraftInputs(form);
      status(
        "The passage changed. Your unsent note is in Whole-document comments; review its location before submitting.",
        form,
      );
    }
  };
  const setDraftMode = (form: HTMLFormElement, mode: DraftMode) => {
    const active = mode.id !== "";
    if (!active) {
      forget(form);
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
    for (const control of inactive.get(form.id) ?? []) control.hidden = active;
    const versionSwitch = document.getElementById(form.id + "-working-copy");
    if (versionSwitch instanceof browser.HTMLInputElement) versionSwitch.disabled = active;
    const stale = active && mode.version !== field(form, "version");
    for (const control of form.querySelectorAll<HTMLElement>("[data-reading-stale]")) control.hidden = !stale;
    passageNote(form)?.toggleAttribute("data-reading-anchor", active && !stale);
    restoreDraftFields(form);
  };
  for (const control of document.querySelectorAll<HTMLInputElement>("input[data-working-copy]")) {
    control.addEventListener(
      "change",
      () => {
        const href = control.dataset.workingCopy;
        // The URL owns the selection, including on browser back/forward restoration.
        control.checked = control.defaultChecked;
        if (!href || control.disabled || (control.form && session.pendingActions.has(control.form))) return;
        const target = new URL(href, browser.location.href);
        if (target.origin === browser.location.origin) browser.location.assign(target.href);
      },
      { signal },
    );
  }
  for (const form of document.querySelectorAll<HTMLFormElement>("form[data-reading-form]")) {
    restoreDraftFields(form);
    updateButtons(form);
  }

  const restoreEdit = (form: HTMLFormElement) => {
    const saved = memory(editKey(form));
    if (!saved) return;
    const edit = recoveredEdit(saved);
    if (!edit) return;
    const note = Array.from(form.elements).find(
      (control): control is HTMLButtonElement =>
        control instanceof browser.HTMLButtonElement && control.dataset.readingEdit === edit.id,
    );
    if (note) {
      startEdit(form, note, edit.text);
      status("Your unsaved comment edit was restored.", form);
    } else {
      const whole = wholeNote(form);
      if (!whole) return;
      whole.value = [whole.value, edit.text].filter(Boolean).join("\n\n");
      memory(editKey(form), "");
      syncDraftInputs(form);
      status("The original comment was removed. Your edit is in Whole-document comments.", form);
    }
  };
  // Review controls may live outside the form. Bound their lifetime to this page.
  const inactive = new Map<string, HTMLElement[]>();
  for (const control of document.querySelectorAll<HTMLElement>("[data-reading-inactive]")) {
    const id = control.dataset.readingInactive;
    if (!id) continue;
    const group = inactive.get(id) ?? [];
    group.push(control);
    inactive.set(id, group);
  }
  const select = (form: HTMLFormElement, anchor: string) => {
    setPassage(form, anchor, field(form, "version"));
    syncDraftInputs(form);
  };
  const prepare = (form: HTMLFormElement, operation: string | null) => {
    // A saved note must never let a second, unfinished comment disappear on submission.
    if (operation === "submit" && !actionsFor(draftState(form)).submit) return;
    const edit = editField(form);
    if (edit && operation !== "edit" && operation !== "clear") {
      if (form.hasAttribute("data-unsaved-form")) {
        status("Save or cancel the comment edit first.", form);
        edit.focus();
        return;
      }
      closeEdit(form, false);
    }
    const fields =
      operation === "submit" || operation === "clear"
        ? [edit, wholeNote(form), passageNote(form)]
        : operation === "edit"
          ? [edit]
          : [];
    // Freeze only the text the response can discard. An in-flight passage save
    // deliberately leaves the next selection and whole-document note editable.
    const frozen = fields.filter((input) => input && !input.readOnly);
    for (const input of frozen) if (input) input.readOnly = true;
    return () => {
      for (const input of frozen) if (input) input.readOnly = false;
    };
  };
  const saved = (
    form: HTMLFormElement,
    operation: string | null,
    body: URLSearchParams,
    mode: DraftMode | undefined,
  ) => {
    if (mode) setDraftMode(form, mode);
    if (operation === "edit") {
      delete form.dataset.unsavedForm;
      memory(editKey(form), "");
    }
    // Only clear the submitted text. The reviewer may have kept typing.
    if (operation === "add-passage" || operation === "update") {
      const input = passageNote(form);
      if (input && savedPassage(passageState(form), body)) {
        input.value = "";
        setPassage(form, "", field(form, "version"));
      }
    }
    syncDraftInputs(form);
  };
  document.addEventListener(
    "click",
    (event) => {
      if (!(event.target instanceof browser.Element)) return;
      const cancel = event.target.closest<HTMLButtonElement>("[data-reading-cancel-passage]");
      const edit = event.target.closest<HTMLButtonElement>("[data-reading-edit],[data-reading-cancel-edit]");
      if (edit?.form) {
        if (!session.pendingActions.has(edit.form)) {
          if (edit.hasAttribute("data-reading-cancel-edit")) closeEdit(edit.form, true);
          else startEdit(edit.form, edit);
        }
        return;
      }
      if (!cancel?.form || session.pendingActions.has(cancel.form)) return;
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
      if (input.name !== "edited_comment") syncDraftInputs(form);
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

  return { memory, editor, passageNote, closeEdit, restoreEdit, select, prepare, saved, forget };
}
