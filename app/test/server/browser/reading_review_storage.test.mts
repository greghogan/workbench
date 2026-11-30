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
