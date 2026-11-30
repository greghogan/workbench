import { isRecord } from "../../core/runtime/values.mjs";
import type { BrowserSession } from "./browser-session.js";

export const field = (form: HTMLFormElement, name: string) =>
  form.querySelector<HTMLInputElement>('input[name="' + name + '"]')?.value ?? "";

export function reviewSession(browser: BrowserSession["browser"]) {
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
  const draftKey = (form: HTMLFormElement) => "workbench-review-input:" + field(form, "draft");
  const editKey = (form: HTMLFormElement) => draftKey(form) + ":edit";
  return { memory, draftKey, editKey };
}

/** Older drafts stored the selected comment in text. Recover the note without
 * ever attaching it to the wrong document version. */
export function recoveredDraft(stored: string, versions: readonly string[]) {
  let input: unknown;
  try {
    input = JSON.parse(stored);
  } catch {
    return;
  }
  if (!isRecord(input) || typeof input.text !== "string") return;
  const anchor = typeof input.passage === "string" ? input.passage : "";
  const legacy = anchor && typeof input.passageText !== "string";
  const whole = legacy ? "" : input.text;
  const note = typeof input.passageText === "string" ? input.passageText : legacy ? input.text : "";
  if (anchor && typeof input.version === "string" && versions.includes(input.version))
    return { whole, passage: { anchor, note, version: input.version } };
  if (note.trim()) return { whole: [whole, note].filter(Boolean).join("\n\n"), detached: true };
  return { whole };
}

export function recoveredEdit(stored: string) {
  let edit: unknown;
  try {
    edit = JSON.parse(stored);
  } catch {
    return;
  }
  if (isRecord(edit) && typeof edit.id === "string" && typeof edit.text === "string")
    return { id: edit.id, text: edit.text };
  return undefined;
}
