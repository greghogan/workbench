import { comparisonCookie, BrowserScenario, type ScenarioContext } from "./browser-scenario.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

export function commentsScenarios({ page, root, base, git, workbench, waitForFixturePage }: ScenarioContext) {
  // Exercise the exact arguments an agent receives. The test never invokes a shell.
  function readCopiedComments(instruction: string) {
    const args = /`(?:\.\/bin\/)?workbench (review comments [^`]+)`/.exec(instruction)?.[1];
    assert(args, "The copied instruction includes one executable comment request");
    return workbench(...args.split(" "));
  }
  return [
    {
      name: BrowserScenario.Comments,
      run: async () => {
        await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
        const target = join(root, "workbench/decisions/ADR-00.md");
        await comparisonCookie(page, base, "unified");
        const url = base + "/records/demo:ADR-0/review?scope=demo";
        const original = readFileSync(target, "utf8");
        const support = join(dirname(target), "ADR-00");
        mkdirSync(support, { recursive: true });
        writeFileSync(
          join(support, "illustration.svg"),
          '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="1800"><rect width="600" height="1800" fill="gray"/></svg>',
        );
        const previousWording = "Reviewers can compare archived wording before accepting a record.";
        const currentWording = previousWording.replace("archived", "updated");
        writeFileSync(
          target,
          original + "\n" + previousWording + "\n\n![Removed illustration](ADR-00/illustration.svg)\n",
        );
        writeFileSync(
          join(dirname(target), "ADR-01.md"),
          "---\nsummary: Keep referenced context.\n---\n\n# ADR-1: Reference target\n\nKeep referenced context.\n",
        );
        git(root, "add", "workbench/decisions");
        git(root, "commit", "-qm", "Retain the illustration before removing it from the record");
        const paragraph =
          "Paragraph selection includes the full passage and its inline formatting even when the text wraps across several lines in the review.";
        const referenceParagraph = "Read demo:ADR-1 before continuing.";
        writeFileSync(
          target,
          original +
            "\n" +
            currentWording +
            "\n" +
            "\nFirst occurrence.\n\nFirst occurrence.\n\n" +
            paragraph.replace("full passage", "**full passage**") +
            "\n\n" +
            referenceParagraph +
            "\n\n| Column one | Column two | Column three |\n| --- | --- | --- |\n| First cell | Second cell | Third cell |\n\n1. First listed requirement.\n2. Second listed requirement.\n",
        );
        await page.goto(url);
        await page.getByText("First occurrence.", { exact: true }).last().waitFor();
        const gutter = page.getByRole("slider", { name: "Document position", exact: true });
        const waitForGutter = (comment: boolean) =>
          page.waitForFunction((comment) => {
            const canvas = document.querySelector<HTMLCanvasElement>(".document-gutter canvas");
            const context = canvas?.getContext("2d");
            if (!canvas || !context || !canvas.clientWidth) return false;
            const colored = [0, 1, 2].map((lane) => {
              const x = Math.floor(((lane + 0.5) * canvas.width) / 3);
              const pixels = context.getImageData(x, 0, 1, canvas.height).data;
              for (let index = 0; index < pixels.length; index += 4) {
                const [red, green, blue, alpha] = pixels.subarray(index, index + 4);
                if (!alpha || red === undefined || green === undefined || blue === undefined) continue;
                if (lane === 0 && red > green && red > blue) return true;
                if (lane === 1 && green > red && green > blue) return true;
                if (lane === 2 && red > green && green > blue) return true;
              }
              return false;
            });
            return colored[0] && colored[1] && colored[2] === comment;
          }, comment);
        await waitForGutter(false);
        await page.evaluate(() => {
          const fixture = document.createElement("p");
          fixture.dataset.gutterLineFixture = "";
          fixture.style.cssText = "width: 180px; font: 12px/40px sans-serif; padding-block: 50vh";
          const first = document.createElement("ins");
          first.textContent = "Changed words ".repeat(12);
          const last = document.createElement("ins");
          last.textContent = "Another change";
          fixture.append(first, "Unchanged words ".repeat(12), last);
          document.querySelector(".document-diff")?.prepend(fixture);
        });
        await page.waitForFunction(() => {
          const content = document.querySelector(".document-diff")?.getBoundingClientRect();
          const canvas = document.querySelector<HTMLCanvasElement>(".document-gutter canvas");
          const fixture = document.querySelector("[data-gutter-line-fixture]");
          const [first, last] = fixture?.querySelectorAll("ins") ?? [];
          const lines = [...(first?.getClientRects() ?? [])];
          const viewport = document.scrollingElement;
          const context = canvas?.getContext("2d");
          if (!content || !viewport || !canvas || !context || lines.length < 3 || !last) return false;
          const limit = viewport.scrollHeight - viewport.clientHeight;
          const clamp = (position: number) => Math.max(0, Math.min(limit, scrollY + position - innerHeight / 2));
          const start = clamp(content.top),
            height = clamp(content.bottom) - start;
          if (height <= 0) return false;
          const marked = (top: number) => {
            const y = Math.floor(((clamp(top) - start) * canvas.height) / height);
            return context.getImageData(Math.floor(canvas.width / 2), y, 1, 1).data[3] !== 0;
          };
          const tail = lines.at(-1);
          return (
            tail &&
            lines.slice(1).every((line, index) => marked(((lines[index]?.bottom ?? 0) + line.top) / 2)) &&
            !marked((tail.bottom + last.getBoundingClientRect().top) / 2)
          );
        });
        await page.locator("[data-gutter-line-fixture]").evaluate((fixture) => {
          // Reflow one hunk into another without changing the comparison's outer height.
          const first = fixture.querySelector("ins"),
            last = fixture.querySelector("ins:last-child");
          if (!first || !last) throw new Error("Missing gutter anchors");
          const firstText = first.textContent;
          first.textContent = last.textContent;
          last.textContent = firstText;
        });
        await page.waitForFunction(() => {
          const last = document.querySelector("[data-gutter-line-fixture] ins:last-child");
          const box = document.querySelector(".document-diff")?.getBoundingClientRect();
          const bar = document.querySelector<HTMLCanvasElement>(".document-gutter canvas");
          const view = document.scrollingElement;
          const context = bar?.getContext("2d");
          if (!last || !box || !view || !context || !bar) return false;
          const project = (top: number) =>
            Math.max(0, Math.min(view.scrollHeight - view.clientHeight, scrollY + top - innerHeight / 2));
          const top = project(box.top),
            extent = project(box.bottom) - top;
          return [...last.getClientRects()].slice(1).every((rect) => {
            const y = Math.floor(((project(rect.top + rect.height / 2) - top) * bar.height) / extent);
            return context.getImageData(Math.floor(bar.width / 2), y, 1, 1).data[3] !== 0;
          });
        });
        await page.locator("[data-gutter-line-fixture]").evaluate((fixture) => {
          fixture.remove();
        });
        const track = await gutter.boundingBox();
        assert(track && track.height > 0);
        await gutter.click({ position: { x: track.width / 2, y: track.height * 0.65 } });
        await page.waitForFunction(() => {
          const slider = document.activeElement;
          const bounds = document.querySelector(".document-diff")?.getBoundingClientRect();
          const viewport = document.scrollingElement;
          if (!(slider instanceof HTMLInputElement) || !bounds || !viewport) return false;
          const clamp = (top: number) => Math.max(0, Math.min(top, viewport.scrollHeight - viewport.clientHeight));
          const start = clamp(scrollY + bounds.top - innerHeight / 2);
          const end = clamp(scrollY + bounds.bottom - innerHeight / 2);
          const percent = ((scrollY - start) / (end - start)) * 100;
          return percent >= 63 && percent <= 67 && Math.abs(slider.valueAsNumber - percent) < 1;
        });
        await gutter.press("Home");
        await gutter.press("ArrowDown");
        await page.waitForFunction(
          () => document.activeElement instanceof HTMLInputElement && document.activeElement.valueAsNumber > 0,
        );
        await page.evaluate(() => {
          window.scrollTo(0, 0);
        });
        const start = page.getByRole("button", { name: "Start review", exact: true });
        const toolbar = page.locator(".panel-controls").filter({ has: start });
        const layout = toolbar.getByRole("group", { name: "Difference layout" });
        const documentColumn = async () => {
          const heading = await page.locator("main .page-heading").boundingBox();
          const frame = await page.locator(".record-pane").boundingBox();
          assert(heading && frame);
          assert(Math.abs(heading.x - frame.x) < 1 && Math.abs(heading.width - frame.width) < 1);
          return frame;
        };
        await page.setViewportSize({ width: 1920, height: 1000 });
        const unifiedColumn = await documentColumn();
        const prose = await page.locator(".document-diff").boundingBox();
        const border = await page.locator(".record-pane .panel").boundingBox();
        assert(prose && border && border.width - prose.width < 55, "The panel fits the prose plus padding");
        await page.setViewportSize({ width: 1440, height: 1000 });
        const startBox = await start.boundingBox();
        const toolBox = await toolbar.boundingBox();
        const layoutBox = await layout.boundingBox();
        assert(startBox && toolBox && layoutBox, "Start review and diff layouts are in the document toolbar");
        assert(layoutBox.x - toolBox.x < 32, "The diff layout is at the left of the toolbar");
        assert(Math.abs(startBox.x + startBox.width / 2 - (toolBox.x + toolBox.width / 2)) < 2);
        assert(Math.abs(startBox.y + startBox.height / 2 - (layoutBox.y + layoutBox.height / 2)) < 2);
        await page.setViewportSize({ width: 390, height: 844 });
        assert((await start.isVisible()) && (await layout.isVisible()));
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
        await page.setViewportSize({ width: 1440, height: 1000 });
        const main = page.locator("main");
        await main.evaluate((node) => {
          node.setAttribute("data-review-page-marker", "draft");
        });
        await start.click();
        const whole = page.getByLabel("Whole-document comments", { exact: true });
        const passage = page.getByLabel("Passage comment", { exact: true });
        await whole.waitFor();
        const submitReview = page.getByRole("button", { name: "Submit review", exact: true });
        assert(await submitReview.isDisabled());
        await whole.fill("  ");
        assert(await submitReview.isDisabled());
        await whole.fill("A question about the document.");
        assert(await submitReview.isEnabled());
        await whole.fill("");
        assert(await submitReview.isDisabled());
        assert.equal(await main.getAttribute("data-review-page-marker"), "draft");
        const draftColumn = await documentColumn();
        const wholeBox = await whole.boundingBox();
        assert(
          wholeBox && Math.abs(wholeBox.x - draftColumn.x) < 1 && Math.abs(wholeBox.width - draftColumn.width) < 1,
        );
        const draftLayout = await page.getByRole("group", { name: "Difference layout" }).boundingBox();
        assert(draftLayout && Math.abs(draftLayout.x - layoutBox.x) < 2, "The diff layout stays in place");
        assert.equal(await passage.isVisible(), false);
        const pane = page.locator("[data-reading-content]");
        const image = pane.locator("img[alt='Removed illustration']");
        await image.waitFor();
        assert.equal(await image.evaluate((node) => (node as HTMLImageElement).naturalHeight), 1800);
        await pane.evaluate((node) => {
          // Leave room for the browser to retain the viewport as the draft controls disappear.
          const spacer = document.createElement("div");
          spacer.id = "test-review-spacer";
          spacer.style.height = String(window.innerHeight) + "px";
          node.closest("main")?.append(spacer);
        });
        const bottom = () => pane.evaluate((node) => node.getBoundingClientRect().bottom);
        const second = await page.context().newPage();
        try {
          await second.goto(url);
          const otherNotes = second.getByLabel("Whole-document comments", { exact: true });
          await otherNotes.fill("Second tab's unsent comment.");
          await whole.fill("First tab's unsent comment.");
          await second.reload();
          assert.equal(await otherNotes.inputValue(), "Second tab's unsent comment.");
          assert.equal(await whole.inputValue(), "First tab's unsent comment.");
        } finally {
          await second.close();
        }
        await whole.fill("Discard this draft.");
        const clear = page.getByRole("button", { name: "Clear review", exact: true });
        await clear.scrollIntoViewIfNeeded();
        const previousBottom = await bottom();
        await clear.click();
        await whole.waitFor({ state: "hidden" });
        assert.equal(await main.getAttribute("data-review-page-marker"), "draft");
        assert.equal(await image.count(), 1);
        assert(Math.abs((await bottom()) - previousBottom) < 2, "The end of the document stays in place");
        await page.locator("#test-review-spacer").evaluate((node) => {
          node.remove();
        });

        await start.click();
        await whole.waitFor();
        assert.equal(await whole.inputValue(), "");
        for (const value of ["Preserve authoritative files.", "Preserve human-readable records."]) {
          const field = pane.locator(".metadata-field").filter({ hasText: value });
          await field.getByText(value, { exact: true }).evaluate((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const selection = document.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          });
          await passage.waitFor();
          assert(
            await field.evaluate((node) => node.nextElementSibling?.hasAttribute("data-reading-editor") === true),
            "Selecting record metadata opens the editor directly below the field",
          );
          await passage.fill("Metadata comment.");
          await passage.press("Shift+Enter");
          const note = pane.locator("[data-reading-note]").filter({ hasText: "Metadata comment." });
          await note.waitFor();
          await page.reload();
          await note.waitFor();
          assert(
            await field.evaluate((node) => node.nextElementSibling?.hasAttribute("data-reading-note") === true),
            "Reload restores the comment below its metadata field",
          );
          await note.getByRole("button", { name: "Remove comment 1", exact: true }).click();
          await note.waitFor({ state: "detached" });
        }
        await main.evaluate((node) => {
          node.setAttribute("data-review-page-marker", "draft");
        });
        await whole.fill("Keep this whole-document comment.");
        assert.equal(await page.getByRole("button", { name: "Add comment", exact: true }).isVisible(), false);
        const selectPassage = (length = 0) =>
          page
            .getByText("First occurrence.", { exact: true })
            .filter({ visible: true })
            .last()
            .evaluate((node, length) => {
              const range = document.createRange();
              range.selectNodeContents(node);
              if (length && node.firstChild) range.setEnd(node.firstChild, length);
              const selection = document.getSelection();
              selection?.removeAllRanges();
              selection?.addRange(range);
            }, length);
        const markedText = (name = "workbench-passage") =>
          page.evaluate(
            (name) =>
              Array.from(CSS.highlights.get(name) ?? [], (range) =>
                range instanceof Range ? range.cloneContents().textContent : "",
              ).join(""),
            name,
          );
        const dragText = page.getByText("First occurrence.", { exact: true }).last();
        await dragText.scrollIntoViewIfNeeded();
        const dragBox = await dragText.boundingBox();
        assert(dragBox);
        const dragY = dragBox.y + dragBox.height / 2;
        await page.mouse.move(dragBox.x + 1, dragY);
        await page.mouse.down();
        await page.mouse.move(dragBox.x + dragBox.width / 2, dragY, { steps: 4 });
        await page.waitForFunction(() => document.getSelection()?.toString().trim());
        assert.equal(await passage.isVisible(), false, "The passage editor waits for the drag to finish");
        await page.mouse.move(dragBox.x + dragBox.width - 1, dragY, { steps: 4 });
        await page.mouse.up();
        await passage.waitFor();
        assert.equal(await passage.evaluate((input) => input === document.activeElement), true);
        const cancelPassage = page
          .locator("[data-reading-editor]")
          .getByRole("button", { name: "Cancel", exact: true });
        await cancelPassage.click();
        await passage.waitFor({ state: "hidden" });
        assert.equal(await whole.inputValue(), "Keep this whole-document comment.");
        assert.equal(await pane.locator("[data-reading-note]").count(), 0);

        const changedWording = pane.locator("p").filter({ hasText: "Reviewers can compare" });
        assert.equal((await changedWording.locator("del").innerText()).trim(), "archived");
        assert.equal((await changedWording.locator("ins").innerText()).trim(), "updated");
        for (const [bounds, expected] of [
          ["through-removal", "Reviewers can compare archived"],
          ["whole-paragraph", currentWording],
          ["from-removal", "archived wording before accepting a record."],
        ] as const) {
          await changedWording.evaluate((element, bounds) => {
            const removed = element.querySelector("del");
            if (!removed?.firstChild) throw new Error("Missing removed wording");
            const range = document.createRange();
            range.selectNodeContents(element);
            if (bounds === "through-removal") range.setEndAfter(removed);
            if (bounds === "from-removal") range.setStart(removed.firstChild, 0);
            const selection = document.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          }, bounds);
          await passage.waitFor();
          assert.equal((await markedText()).trim(), expected);
          if (bounds === "whole-paragraph") {
            const wordingNote = "Keep the revised wording.";
            await passage.fill(wordingNote);
            await passage.press("Shift+Enter");
            await pane.getByText(wordingNote, { exact: true }).waitFor();
            await page.getByRole("button", { name: "Side-by-side", exact: true }).click();
            const retainedNote = pane
              .locator('[data-diff-side="after"] [data-reading-note]')
              .filter({ hasText: wordingNote });
            await retainedNote.waitFor();
            assert.equal((await markedText()).trim(), currentWording);
            await retainedNote.getByRole("button", { name: "Remove comment 1", exact: true }).click();
            await retainedNote.waitFor({ state: "detached" });
            await page.getByRole("button", { name: "Unified", exact: true }).click();
          } else await cancelPassage.click();
          await passage.waitFor({ state: "hidden" });
        }

        const commentRow = pane.locator("[data-reading-annotation-row]");
        for (const text of ["First cell", "Second cell"]) {
          await pane.getByRole("cell", { name: text, exact: true }).evaluate((cell) => {
            const range = document.createRange();
            range.selectNodeContents(cell);
            const selection = document.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          });
          await commentRow.getByLabel("Passage comment").waitFor();
          assert.equal(await commentRow.locator("td").count(), 1);
          assert.equal(await commentRow.locator("td").getAttribute("colspan"), "3");
          assert(await submitReview.isDisabled());
          await passage.fill(`Note on ${text}.`);
          assert(await submitReview.isDisabled());
          await passage.press("Shift+Enter");
          await commentRow.getByText(`Note on ${text}.`, { exact: true }).waitFor();
          assert(await submitReview.isEnabled());
        }
        assert.equal(await commentRow.locator("[data-reading-note]").count(), 2);
        await page.reload();
        await commentRow.getByText("Note on First cell.", { exact: true }).waitFor();
        await commentRow.getByText("Note on Second cell.", { exact: true }).waitFor();
        await commentRow.getByRole("button", { name: "Remove comment 2", exact: true }).click();
        await commentRow.getByText("Note on Second cell.", { exact: true }).waitFor({ state: "detached" });
        await commentRow.getByRole("button", { name: "Remove comment 1", exact: true }).click();
        await commentRow.waitFor({ state: "detached" });

        const linkedParagraph = pane.locator("p").filter({ hasText: referenceParagraph });
        const reference = linkedParagraph.getByRole("link", { name: "demo:ADR-1", exact: true });
        const wrapping = await reference.evaluate((link) => {
          const paragraph = link.closest("p");
          if (!paragraph) throw new Error("Missing reference paragraph");
          const label = document.createRange();
          label.selectNodeContents(link);
          const width = label.getBoundingClientRect().width;
          paragraph.style.inlineSize = `${String(width + 6)}px`;
          const fitsOnNextLine = label.getClientRects().length === 1;
          paragraph.style.inlineSize = `${String(width / 2)}px`;
          const fitsNarrowColumn = paragraph.scrollWidth <= paragraph.clientWidth;
          paragraph.style.removeProperty("inline-size");
          return { fitsOnNextLine, fitsNarrowColumn };
        });
        assert.deepEqual(wrapping, { fitsOnNextLine: true, fitsNarrowColumn: true });
        await reference.hover();
        const preview = page.locator("#record-reference-preview");
        await preview.waitFor();
        const bounds = await linkedParagraph.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const { left, right } = range.getBoundingClientRect();
          return { left, right };
        });
        const link = await reference.boundingBox();
        assert(link);
        const y = link.y + link.height / 2;
        for (const [from, to, quote] of [
          [link.x + 12, bounds.right - 1, /:ADR-1 before continuing/],
          [bounds.left + 1, link.x + link.width - 8, /^Read demo:ADR/],
          [bounds.left + 1, bounds.right - 1, /^Read demo:ADR-1 before continuing/],
        ] as const) {
          await page.mouse.move(from, y);
          await page.mouse.down();
          await page.mouse.move(to, y, { steps: 12 });
          assert.equal(await preview.isVisible(), false, "Reference previews stay out of a text drag");
          await page.mouse.up();
          await passage.waitFor();
          assert.match(await markedText(), quote);
          await cancelPassage.click();
          await passage.waitFor({ state: "hidden" });
        }

        await page.setViewportSize({ width: 720, height: 900 });
        const wrapped = pane.locator("p").filter({ hasText: paragraph });
        await wrapped.scrollIntoViewIfNeeded();
        const editorFollowsParagraph = () =>
          wrapped.evaluate((node) => node.nextElementSibling?.hasAttribute("data-reading-editor") === true);
        await wrapped.evaluate((node) => {
          const separator = node.nextSibling;
          if (!(separator instanceof Text) || separator.data.trim()) throw new Error("Missing paragraph whitespace");
          const range = document.createRange();
          range.selectNodeContents(node);
          range.setEndAfter(separator);
          const selection = document.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        });
        await passage.waitFor();
        assert(await editorFollowsParagraph(), "A selection ending in paragraph whitespace keeps its editor inline");
        await passage.fill("Full paragraph note.");
        await passage.press("Shift+Enter");
        const paragraphNote = pane.locator("[data-reading-note]").filter({ hasText: "Full paragraph note." });
        await paragraphNote.waitFor();
        await waitForGutter(true);
        await page.reload();
        await paragraphNote.waitFor();
        await waitForGutter(true);
        await main.evaluate((node) => {
          node.setAttribute("data-review-page-marker", "draft");
        });
        assert(
          await wrapped.evaluate((node) => node.nextElementSibling?.hasAttribute("data-reading-note") === true),
          "Reload keeps the comment next to the selected paragraph",
        );
        await paragraphNote.getByRole("button", { name: "Remove comment 1", exact: true }).click();
        await paragraphNote.waitFor({ state: "detached" });
        await waitForGutter(false);
        await wrapped.scrollIntoViewIfNeeded();
        const click = await wrapped.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          const line = range.getClientRects()[0];
          // Click within the first word on the first visual line.
          return {
            x: line?.left ?? 0,
            y: (line?.top ?? 0) + (line?.height ?? 0) / 2,
            wrapped: new Set(Array.from(range.getClientRects(), ({ top }) => top)).size > 1,
          };
        });
        assert(click.wrapped, "The paragraph spans multiple visual lines");
        await page.mouse.click(click.x + 12, click.y, { clickCount: 2 });
        await page.evaluate(
          () =>
            new Promise<void>((resolve) => {
              requestAnimationFrame(() => {
                requestAnimationFrame(() => {
                  resolve();
                });
              });
            }),
        );
        assert.equal(await passage.isVisible(), false, "Double-click waits for a possible third click");
        await page.mouse.down({ clickCount: 3 });
        await page.mouse.up({ clickCount: 3 });
        await passage.waitFor();
        assert.equal(await passage.evaluate((input) => input === document.activeElement), true);
        assert.equal(await markedText(), paragraph);
        assert(await editorFollowsParagraph(), "Triple-click places the editor after the selected paragraph");
        await cancelPassage.click();
        await page.mouse.click(click.x + 12, click.y, { clickCount: 2 });
        await passage.waitFor();
        assert.equal((await markedText()).trimEnd(), "Paragraph");
        await cancelPassage.click();
        await page.setViewportSize({ width: 1440, height: 1000 });

        await selectPassage();
        await passage.waitFor();
        assert.equal(await passage.inputValue(), "");
        await page.evaluate(() => {
          document.getSelection()?.removeAllRanges();
        });
        assert.equal(await markedText(), "First occurrence.");
        const addPassage = page.locator("[data-reading-editor]").getByRole("button", { name: "Add comment" });
        assert(await addPassage.isDisabled());
        await passage.fill("  ");
        assert(await addPassage.isDisabled());
        await passage.fill("Temporary inline comment.");
        assert(await addPassage.isEnabled());
        assert.match((await addPassage.getAttribute("class")) ?? "", /\bprimary\b/);
        await passage.press("Shift+Enter");
        const savedNote = page.locator("[data-reading-content] [data-reading-note]");
        await savedNote.getByText("Temporary inline comment.", { exact: true }).waitFor();
        assert.equal(await main.getAttribute("data-review-page-marker"), "draft");
        assert.equal(await whole.inputValue(), "Keep this whole-document comment.");
        assert.equal(
          await page
            .getByText("First occurrence.", { exact: true })
            .filter({ visible: true })
            .last()
            .evaluate((node) =>
              node.closest("p")?.nextElementSibling?.textContent.includes("Temporary inline comment."),
            ),
          true,
        );
        await savedNote.getByText("Temporary inline comment.", { exact: true }).click();
        const editNote = page.getByRole("textbox", { name: "Edit comment", exact: true });
        assert.equal(await editNote.inputValue(), "Temporary inline comment.");
        assert(await submitReview.isDisabled());
        await page.keyboard.insertText(" Added detail.");
        assert.equal(await editNote.inputValue(), "Temporary inline comment. Added detail.");
        const saveComment = page.getByRole("button", { name: "Save comment", exact: true });
        await saveComment.click();
        const editedNote = savedNote.getByText("Temporary inline comment. Added detail.", { exact: true });
        await editedNote.waitFor();
        assert.equal(await markedText(), "First occurrence.");
        assert.equal(await main.getAttribute("data-review-page-marker"), "draft");
        await editedNote.click();
        await editNote.fill("   ");
        assert.equal(await saveComment.isDisabled(), true);
        await editNote.fill("Discard this change.");
        assert.equal(await saveComment.isEnabled(), true);
        await page.locator(".reading-comment-editor").getByRole("button", { name: "Cancel", exact: true }).click();
        await editedNote.waitFor();
        assert(await submitReview.isEnabled());
        await selectPassage(5);
        await passage.fill("Overlapping note.");
        await addPassage.click();
        await savedNote.getByText("Overlapping note.", { exact: true }).waitFor();
        const overlap = savedNote.getByRole("button", { name: "Remove comment 2", exact: true });
        await overlap.focus();
        assert.equal(await markedText("workbench-passage-active"), "First");
        await overlap.click();
        await overlap.waitFor({ state: "detached" });
        assert.equal(await markedText(), "First occurrence.");
        await page.getByRole("button", { name: "Side-by-side", exact: true }).click();
        await page
          .locator('[data-diff-side="after"] [data-reading-note]')
          .getByText("Temporary inline comment. Added detail.")
          .waitFor();
        const previousParagraph = pane.locator('[data-diff-side="before"] p').filter({ hasText: previousWording });
        await previousParagraph.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const selection = document.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
        });
        await passage.waitFor();
        assert((await markedText()).includes(previousWording));
        await cancelPassage.click();
        await passage.waitFor({ state: "hidden" });
        await waitForGutter(true);
        await page.setViewportSize({ width: 1920, height: 1000 });
        assert((await documentColumn()).width > unifiedColumn.width);
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.getByRole("button", { name: "Unified", exact: true }).click();
        await main.evaluate((node) => {
          node.setAttribute("data-review-page-marker", "draft");
        });
        const savedWholeText = await whole.inputValue();
        await whole.fill("");
        assert(await submitReview.isEnabled());
        await savedNote.getByRole("button", { name: "Remove comment 1", exact: true }).click();
        await savedNote.waitFor({ state: "detached" });
        assert(await submitReview.isDisabled());
        await whole.fill(savedWholeText);
        assert.equal(await main.getAttribute("data-review-page-marker"), "draft");
        assert.equal(await whole.inputValue(), "Keep this whole-document comment.");
        // Recover a mixed draft before submitting it against the version that
        // was displayed. The removed illustration has no selectable text node.
        await image.click();
        await passage.fill("Retain this illustration.");
        assert.equal(await image.evaluate((node) => getComputedStyle(node).outlineStyle), "solid");
        assert.equal(
          await image.evaluate((node) =>
            Array.from(CSS.highlights.get("workbench-passage-active") ?? []).some(
              (range) => range instanceof Range && range.intersectsNode(node),
            ),
          ),
          false,
        );
        await passage.press("Shift+Enter");
        await pane.getByText("Retain this illustration.", { exact: true }).waitFor();
        for (const [locator, note] of [
          [pane.locator("li").filter({ hasText: "Second listed requirement." }), "Change the second requirement."],
          [pane.getByRole("cell", { name: "Third cell", exact: true }), "Check the last column."],
        ] as const) {
          await locator.evaluate((element) => {
            const range = document.createRange();
            range.selectNodeContents(element);
            const selection = document.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          });
          await passage.fill(note);
          await passage.press("Shift+Enter");
          await pane.getByText(note, { exact: true }).waitFor();
        }
        await page.reload();
        await pane.getByText("Retain this illustration.", { exact: true }).waitFor();
        await pane.locator("li").getByText("Change the second requirement.", { exact: true }).waitFor();
        await commentRow.getByText("Check the last column.", { exact: true }).waitFor();
        await selectPassage();
        await passage.fill("Check the second occurrence.");
        writeFileSync(target, readFileSync(target, "utf8").replaceAll("First occurrence.", "Updated occurrence."));
        await page.getByText("File changed on disk. Refresh to view the latest version.", { exact: true }).waitFor();
        assert.equal(await page.getByText("Updated occurrence.", { exact: true }).count(), 0);
        await page.locator("#live-status").getByRole("link", { name: "Refresh", exact: true }).click();
        await page.getByText("This draft covers an earlier presentation.", { exact: false }).waitFor();
        await passage.waitFor();
        assert.equal(await passage.inputValue(), "Check the second occurrence.");
        assert.equal(await whole.inputValue(), "Keep this whole-document comment.");
        assert(await submitReview.isDisabled());
        await passage.press("Shift+Enter");
        await page.getByText("Check the second occurrence.", { exact: true }).waitFor();
        await submitReview.click();
        await page.waitForURL(base + "/reviews?scope=demo");
        await page.getByText("Review submitted. Agent instruction copied.", { exact: true }).waitFor();
        const clipboard = await page.evaluate(() => navigator.clipboard.readText());
        const id = /workbench review comments ([0-9a-f-]{36})/.exec(clipboard)?.[1];
        assert(id, "The clipboard contains the submitted review ID");
        assert(!clipboard.includes(JSON.stringify(root)), "The review ID is sufficient to find the comments");
        assert(clipboard.includes(`workbench review addressed ${id}`), "The clipboard identifies the review to close");
        const reviews = JSON.parse(readCopiedComments(clipboard)) as {
          comments: { text: string; passage?: { quote: string; side: string; occurrence: number } }[];
        }[];
        const comments = reviews.at(0)?.comments;
        assert.equal(comments?.length, 5);
        for (const [text, quote, side] of [
          ["Retain this illustration.", "[Image: Removed illustration]", "before"],
          ["Change the second requirement.", "Second listed requirement.", "after"],
          ["Check the last column.", "Third cell", "after"],
        ] as const) {
          const anchor: { quote: string; side: string } | undefined = comments.find(
            (item) => item.text === text,
          )?.passage;
          assert.equal(anchor?.quote.trim(), quote);
          assert.equal(anchor.side, side);
        }
        const wholeComment = comments.find(({ text }) => text === "Keep this whole-document comment.");
        assert(wholeComment && !wholeComment.passage);
        const comment = comments.find(({ text }) => text === "Check the second occurrence.");
        assert(comment?.passage);
        assert.equal(comment.passage.quote, "First occurrence.");
        assert.equal(comment.passage.side, "after");
        assert.equal(comment.passage.occurrence, 2);
        assert.equal(await page.getByRole("button", { name: "Copy instruction", exact: true }).count(), 1);
        // Submit a second review in the backlog and exercise the exact copied commands.
        const taskPath = join(root, "workbench/tasks/TSK-08.md");
        mkdirSync(dirname(taskPath), { recursive: true });
        writeFileSync(taskPath, "---\nstatus: Planned\n---\n\n# TSK-8: Revise policy\n");
        await waitForFixturePage(base + "/plans?scope=demo", (probe) =>
          probe.getByRole("link", { name: /Revise policy/ }).first(),
        );
        await page.goto(base + "/plans?scope=demo");
        await page
          .getByRole("link", { name: /Revise policy/ })
          .first()
          .click();
        await start.click();
        await whole.fill("Which policy?");
        await submitReview.click();
        await page.waitForURL(base + "/plans?scope=demo");
        await page.getByText("Review submitted. Agent instruction copied.", { exact: true }).waitFor();
        const single = await page.evaluate(() => navigator.clipboard.readText());
        const planId = /workbench review comments ([0-9a-f-]{36})/.exec(single)?.[1];
        assert(planId && planId !== id);
        assert.match(readCopiedComments(single), /Which policy/);
        const feedback = page.getByRole("region", { name: "Awaiting agent" });
        await feedback.getByText(/2 reviews awaiting a reply/).waitFor();
        await page.getByRole("button", { name: "Copy all instructions" }).click();
        const copied = await page.evaluate(() => navigator.clipboard.readText());
        const checkout = /workbench review comments --all --checkout ([0-9a-f]{24})`/.exec(copied)?.[1];
        assert(checkout, "Copy all identifies the checkout before selecting open reviews");
        const all = JSON.parse(readCopiedComments(copied)) as { id: string }[];
        assert.deepEqual(all.map((row) => row.id).sort(), [planId, id].sort());
        assert.match(workbench("review", "comments", "--all", "--workflow", "plans"), new RegExp(planId));
        assert.equal(workbench("review", "comments", id).includes(planId), false);
        workbench("review", "addressed", planId);
        await page.goto(base + "/plans?scope=demo");
        await feedback.getByText(/1 review awaiting a reply/).waitFor();
        assert.match(readCopiedComments(copied), new RegExp(id));
        await feedback.getByRole("link", { name: "1 in Reviews" }).click();
        await page.getByRole("button", { name: "Withdraw review", exact: true }).click();
        await feedback.waitFor({ state: "hidden" });
        assert.equal(workbench("review", "comments", "--all", "--workflow", "reviews").trim(), "[]");
        assert.match(workbench("review", "comments", id), /Check the second occurrence\./);

        // Layout changes share a draft. Confirming the edit advances past its committed baseline.
        const record = join(root, "workbench/decisions/ADR-08.md");
        mkdirSync(join(root, "workbench/tasks"), { recursive: true });
        writeFileSync(
          join(root, "workbench/tasks/TSK-08.md"),
          "---\nstatus: Approved\n---\n\n# TSK-8: Revise policy\n",
        );
        const heading = "---\nsummary: Review changes.\n---\n\n# ADR-8: Navigation\n\n";
        writeFileSync(record, heading + "Committed policy.\n");
        git(root, "add", "workbench/tasks/TSK-08.md", "workbench/decisions/ADR-08.md");
        git(root, "commit", "-qm", "Deliver policy\n\nWorkbench-Provisional: true");
        const revision = git(root, "rev-parse", "HEAD").trim();
        writeFileSync(record, heading + "Working policy.\n");
        const queue = base + "/reviews?scope=demo";
        const item = '[data-record-id="demo:ADR-8"] [data-card-link][href*="fromCommit=' + revision + '"]';
        await waitForFixturePage(queue, (probe) => probe.locator(item));
        await page.goto(queue);
        await page.locator(item).click();
        const toggle = page.locator("input[data-working-copy]");
        await toggle.waitFor();
        assert(await toggle.isChecked());
        // Each click navigates. Check the switch on the destination form once its revision is present.
        await toggle.click();
        await page.locator('input[name="review_commit"]').waitFor({ state: "attached" });
        assert.equal(await toggle.isChecked(), false);
        await toggle.click();
        await page.locator('input[name="review_from_commit"]').waitFor({ state: "attached" });
        assert(await toggle.isChecked());
        await start.click();
        await whole.waitFor();
        assert(await toggle.isDisabled());
        const note = "Keep the selected revision.";
        await whole.fill(note);
        await page.getByRole("button", { name: "Side-by-side", exact: true }).click();
        await page.locator('[data-diff-layout="split"][aria-pressed="true"]').first().waitFor();
        // The server renders the selected layout before the browser restores the unsent note.
        await page.waitForFunction(
          (text) => document.querySelector<HTMLTextAreaElement>('textarea[name="comment"]')?.value === text,
          note,
        );
        assert.equal(await whole.inputValue(), note);
        await clear.click();
        await whole.waitFor({ state: "hidden" });
        await page.locator("form[data-review] [data-approve]").click();
        await page.locator('input[name="review_from_commit"]').waitFor({ state: "detached" });
        assert.equal(await page.locator('input[name="review_commit"]').count(), 0);
        await page.goto(queue);
        assert.equal(await page.locator(item).count(), 0);
      },
    },
  ];
}
