import { draftActions, savedPassage } from "../../../src/server/browser/reading-review-draft.ts";
import { expect, test } from "vitest";
import { recoveredDraft, recoveredEdit } from "../../../src/server/browser/reading-review-storage.ts";
test("recover notes without carrying an outdated anchor across a version change", () => {
  const input = { text: "overall", passage: "row 11", passageText: "specific", version: "original" };
  expect(recoveredDraft(JSON.stringify(input), ["new"])).toEqual({ whole: "overall\n\nspecific", detached: true });
  expect(recoveredDraft(JSON.stringify(input), ["new", "original"])).toEqual({
    whole: "overall",
    passage: { note: "specific", version: "original", anchor: "row 11" },
  });
  expect(
    recoveredDraft(JSON.stringify({ text: "old", passage: "paragraph", version: "v" }), ["v"])?.passage?.note,
  ).toBe("old");
  expect(recoveredDraft("bad", [])).toBeUndefined();
  expect(recoveredEdit('{"id":"1","text":"new"}')).toEqual({ id: "1", text: "new" });
  expect(recoveredEdit('{"id":false}')).toBeUndefined();
});

test("draft commands cannot submit unfinished edits or detach a later selection with identical text", () => {
  const note = { anchor: "a", version: "v", text: "Change this." };
  const sent = new URLSearchParams({ passage: note.anchor, anchor_version: note.version, passage_comment: note.text });
  expect(savedPassage(note, sent)).toBe(true);
  for (const later of [{ anchor: "b" }, { text: "Updated" }, { version: "new" }]) {
    expect(savedPassage({ ...note, ...later }, sent)).toBe(false);
  }
  expect(draftActions("a", "", "", true, false)).toEqual({ add: false, submit: false });
  expect(draftActions("a", "Note", "", true, false)).toEqual({ add: true, submit: false });
  expect(draftActions("a", "Note", "", true, true)).toEqual({ add: false, submit: false });
  expect(draftActions("", "Note", "", true, false).submit).toBe(false);
  expect(draftActions("", "", "whole", false, false).submit).toBe(true);
  expect(draftActions("", "", "", true, false).submit).toBe(true);
});
