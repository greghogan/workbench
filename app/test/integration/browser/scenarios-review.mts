import { comparisonCookie, BrowserScenario, type ScenarioContext } from "./browser-scenario.mjs";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

export function reviewScenarios({
  page,
  newContext,
  root,
  adr,
  staged,
  directory,
  base,
  git,
  distribution,
  refreshChangedDocument,
  documentNavigation,
}: ScenarioContext) {
  return [
    {
      name: BrowserScenario.Paragraphs,
      run: async () => {
        const original = readFileSync(adr, "utf8"),
          baseline = git(root, "show", "HEAD:workbench/decisions/ADR-00.md") + "\n";
        const rewrite = JSON.parse(
          readFileSync(join(distribution, "app/test/fixtures/paragraph-diff.json"), "utf8"),
        ) as { before: string; after: string };
        try {
          writeFileSync(
            adr,
            baseline.replace("Keep project documents in plain files.", "Keep project documents\nin plain files."),
          );
          await page.goto(base + "/records/demo:ADR-0?view=changes");
          await page.getByText(/Only source formatting or comments changed/).waitFor({ timeout: 10000 });
          assert.equal(await page.locator(".document-diff ins, .document-diff del").count(), 0);
          writeFileSync(
            adr,
            baseline.replace("Keep project documents in plain files.", "Store project documents\nin plain files."),
          );
          await refreshChangedDocument();
          await page.locator(".document-diff p ins").filter({ hasText: "Store" }).waitFor({ timeout: 10000 });
          assert.equal(await page.locator(".document-diff p del").count(), 1);
          assert.equal(await page.locator(".document-diff p ins").count(), 1);
          assert.equal(
            await page
              .locator(".document-diff")
              .getByText(/diff --git|index [a-f0-9]+/)
              .count(),
            0,
          );
          await page.screenshot({ path: join(directory, "adr-paragraph-diff-desktop.png"), fullPage: true });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.evaluate(() => globalThis.document.fonts.ready);
          await page.screenshot({ path: join(directory, "adr-paragraph-diff-mobile.png"), fullPage: true });
          assert(
            await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
            `Inline paragraph diff overflows on a narrow window: ${JSON.stringify(
              await page.evaluate(() => ({
                width: globalThis.innerWidth,
                scrollWidth: globalThis.document.documentElement.scrollWidth,
                elements: [...globalThis.document.querySelectorAll("body *")]
                  .filter((element) => element.getBoundingClientRect().right > globalThis.innerWidth)
                  .map((element) => ({
                    tag: element.tagName,
                    class: element.className,
                    right: element.getBoundingClientRect().right,
                  }))
                  .slice(0, 20),
              })),
            )}`,
          );
          await page.setViewportSize({ width: 1440, height: 1000 });
          writeFileSync(adr, baseline.replace("Keep project documents in plain files.", rewrite.after.trim()));
          await page.goto(base + "/review?path=workbench%2Fdecisions%2FADR-00.md&view=diff");
          await page
            .context()
            .grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(base).origin });
          const paragraph = page.locator(".document-diff p").first();
          const rendered = await paragraph.evaluate((element) => {
            const project = (side: "before" | "after") => {
              const copy = element.cloneNode(true) as Element;
              for (const node of copy.querySelectorAll(`${side === "before" ? "ins" : "del"},.diff-separator`))
                node.remove();
              return copy.textContent;
            };
            return { text: element.textContent, before: project("before"), after: project("after") };
          });
          assert.equal(rendered.before, "Keep project documents in plain files.");
          assert.equal(rendered.after, rewrite.after.trim().replace(/\n/g, " "));
          assert(!/End added|End removed|Previous|Revised/.test(rendered.text));
          assert.deepEqual(
            await paragraph.locator("del,ins").evaluateAll((elements) => elements.map((element) => element.tagName)),
            ["DEL", "INS"],
          );
          for (const forcedColors of ["active", "none"] as const) {
            await page.emulateMedia({ forcedColors });
            const annotations = await paragraph.locator("del,ins").evaluateAll((elements) =>
              elements.map((element) => ({
                decoration: getComputedStyle(element).textDecorationLine,
                prefix: getComputedStyle(element, "::before").content,
              })),
            );
            assert(annotations.every(({ prefix }) => prefix === "none" || prefix === "normal"));
            assert.deepEqual(
              annotations.map(({ decoration }) => decoration),
              forcedColors === "active" ? ["line-through", "underline"] : ["none", "none"],
            );
          }
          assert.equal(await page.locator(".diff-legend,.diff-change-label").count(), 0);
          await paragraph.evaluate((element) => {
            const range = globalThis.document.createRange();
            range.selectNodeContents(element);
            const selection = globalThis.getSelection();
            selection?.removeAllRanges();
            selection?.addRange(range);
          });
          await page.keyboard.press(process.platform === "darwin" ? "Meta+C" : "Control+C");
          assert.equal(await page.evaluate(() => globalThis.navigator.clipboard.readText()), rendered.text);
          await page.evaluate(() => globalThis.getSelection()?.removeAllRanges());
          const crumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true });
          assert.deepEqual(await crumbs.getByRole("link").allTextContents(), ["demo", "Reviews"]);
          assert.equal(
            await page.locator(".panel-controls").getByRole("group", { name: "Difference layout" }).count(),
            1,
          );
          assert.equal(await page.getByText("Layout", { exact: true }).count(), 0);
          assert.equal(await page.getByRole("link", { name: "Download committed file", exact: true }).count(), 0);
          await page.screenshot({ path: join(directory, "adr-grouped-paragraph-diff.png"), fullPage: true });
          await page.getByRole("button", { name: "Side-by-side", exact: true }).click();
          // Wait for the layout form's redirect before seeding the next comparison cookie.
          await page.getByRole("button", { name: "Side-by-side", exact: true, pressed: true }).waitFor();
          const comparison = new URL(page.url());
          assert.equal(comparison.searchParams.has("review_source"), false);
          assert.equal(comparison.searchParams.has("baseline"), false);
          assert.match(await page.locator("h1").innerText(), /ADR-0/);
          assert.deepEqual(
            await page
              .getByRole("group", { name: "Difference layout", exact: true })
              .getByRole("button")
              .allTextContents(),
            ["Auto", "Unified", "Side-by-side"],
          );
          assert.equal(await page.getByRole("navigation", { name: "Reviewed file views", exact: true }).count(), 0);
          assert.equal(await page.locator("[data-review-file]").getByText("Needs review", { exact: true }).count(), 0);
          assert.equal(
            await page.locator(".column-labels").evaluate((element) => element.getBoundingClientRect().height),
            0,
          );
          assert.equal(await page.getByRole("columnheader", { name: "Previous", exact: true }).count(), 1);
          assert.equal(await page.getByRole("columnheader", { name: "Current", exact: true }).count(), 1);
          for (const cell of await page.locator(".document-diff-table > tbody > tr > td").all())
            assert.equal(
              await cell.evaluate((element) => globalThis.getComputedStyle(element).borderBottomWidth),
              "0px",
            );
          for (const section of await page.locator(".document-diff-table .record-metadata").all())
            assert.equal(
              await section.evaluate((element) => globalThis.getComputedStyle(element).borderBottomWidth),
              "1px",
            );
          assert.equal(await page.getByText("Inspect source", { exact: true }).count(), 0);
          assert.equal(await page.locator(".source-comparison,.diff-row").count(), 0);
          const contextParagraphs = Array.from(
            { length: 40 },
            (_, index) => `Context paragraph ${String(index)} stays readable.`,
          );
          const unchanged = "Keep [platform guidance](https://example.invalid/storage) unchanged.";
          const complete =
            baseline +
            "\n" +
            contextParagraphs.join("\n\n") +
            `\n\nPreserve old state. ${unchanged} Use the old guide.\n`;
          writeFileSync(adr, complete);
          git(root, "add", "workbench/decisions/ADR-00.md");
          git(root, "commit", "-qm", "Long document comparison fixture");
          writeFileSync(adr, complete.replace("paragraph 20 stays", "paragraph 20 remains").replaceAll("old", "new"));
          for (const layout of ["unified", "split"]) {
            await comparisonCookie(page, base, layout);
            await page.goto(base + "/records/demo:ADR-0/review");
            const comparison = page.locator(".document-diff");
            const sides = layout === "split" ? ["before", "after"] : [""];
            for (const side of sides) {
              const region = side ? comparison.locator(`[data-diff-side="${side}"]`) : comparison;
              await region.getByText(contextParagraphs[0] ?? "", { exact: true }).waitFor();
              await region.getByText(contextParagraphs[39] ?? "", { exact: true }).waitFor();
              assert.equal(
                await region
                  .locator("p")
                  .filter({ hasText: /^Context paragraph \d+ / })
                  .count(),
                contextParagraphs.length,
              );
            }
            assert.deepEqual(await comparison.locator("del").allTextContents(), ["stays", "old", "old"]);
            assert.deepEqual(await comparison.locator("ins").allTextContents(), ["remains", "new", "new"]);
            const guidance = comparison.locator('a[href="https://example.invalid/storage"]');
            assert.equal(await guidance.count(), layout === "split" ? 2 : 1);
            assert(await guidance.evaluateAll((links) => links.every((link) => !link.closest("ins,del"))));
          }
          await page.screenshot({ path: join(directory, "adr-full-context-side-by-side.png"), fullPage: true });
        } finally {
          writeFileSync(adr, original);
          await page.setViewportSize({ width: 1440, height: 1000 });
        }
      },
    },
    {
      name: BrowserScenario.Charters,
      run: async () => {
        const charter = join(root, "workbench/CHARTER.md");
        const original = readFileSync(charter, "utf8");
        const receipt = join(root, ".git/workbench/review.json");
        const priorReceipt = existsSync(receipt) ? readFileSync(receipt) : undefined;
        const stagedCharter = git(root, "show", ":workbench/CHARTER.md");
        const browserText = "# Charter\n\nMaintain a collection of human-authored project records.\n";
        try {
          await page.goto(base + "/records/demo:CHARTER?view=edit");
          const authorship = page.getByRole("checkbox", { name: "I wrote this charter text myself." });
          assert.equal(await authorship.isChecked(), false);
          await page.getByRole("textbox", { name: "Charter text", exact: true }).fill(browserText);
          await authorship.check();
          await page.getByRole("button", { name: "Save charter", exact: true }).click();
          await page.waitForURL(/saved=1/);
          await page.getByText("Maintain a collection of human-authored project records.", { exact: true }).waitFor();
          assert.equal(readFileSync(charter, "utf8"), browserText);
          assert.equal(git(root, "show", ":workbench/CHARTER.md"), stagedCharter);
          assert.match(readFileSync(receipt, "utf8"), /"human_written_charter"\s*:\s*true/);
        } finally {
          writeFileSync(charter, original);
          if (priorReceipt) writeFileSync(receipt, priorReceipt);
          else rmSync(receipt, { force: true });
        }
      },
    },
    {
      name: BrowserScenario.Reviews,
      run: async () => {
        const original = readFileSync(adr, "utf8");
        const unformatted =
          original + "\n" + "Review preparation preserves the document contents. ".repeat(12).trim() + "\n";
        const receiptPath = join(root, ".git/workbench/review.json");
        const receiptBefore = existsSync(receiptPath) ? readFileSync(receiptPath, "utf8") : null;
        writeFileSync(adr, unformatted);
        const coldContext = await newContext({ javaScriptEnabled: false });
        try {
          const cold = await coldContext.newPage();
          await comparisonCookie(cold, base, "unified");
          const response = await cold.goto(base + "/records/demo:ADR-0/review");
          assert.equal(response?.status(), 200);
          await cold.getByRole("button", { name: "Review file", exact: true }).waitFor();
          const trail = cold.getByRole("navigation", { name: "Breadcrumb" });
          assert.equal(
            new URL((await trail.getByRole("link", { name: "Reviews", exact: true }).getAttribute("href")) ?? "", base)
              .pathname,
            new URL(base + "/reviews").pathname,
          );
          assert.equal(readFileSync(adr, "utf8"), unformatted, "GET must not format the file");
          await cold.getByRole("button", { name: "Review file", exact: true }).click();
          await cold.locator("form[data-review]").waitFor();
          assert.notEqual(readFileSync(adr, "utf8"), unformatted);
          assert.deepEqual(readFileSync(adr, "utf8").split(/\s+/), unformatted.split(/\s+/));
          await cold.getByRole("button", { name: "Side-by-side", exact: true }).click();
          assert.equal(new URL(cold.url()).searchParams.get("layout"), null);
          await cold.locator(".document-diff").first().waitFor();
        } finally {
          await coldContext.close();
        }
        writeFileSync(adr, unformatted);
        await comparisonCookie(page, base, "split");
        await page.goto(base + "/records/demo:ADR-0/review");
        await page.locator("form[data-review]").waitFor();
        assert.equal(new URL(page.url()).searchParams.get("layout"), null);
        assert.notEqual(readFileSync(adr, "utf8"), unformatted);
        assert.equal(existsSync(receiptPath) ? readFileSync(receiptPath, "utf8") : null, receiptBefore);
        writeFileSync(adr, original);
        await page.goto(base + "/records/demo:ADR-0?view=edit");
        assert.deepEqual(await page.locator("form[data-editor] .actions").locator("a, button").allTextContents(), [
          "Cancel",
          "Save draft",
        ]);
        await page.getByLabel("ADR source").fill("Unsaved browser draft <retained>");
        writeFileSync(adr, staged + "\nExternal concurrent edit.\n");
        await page.locator("#live-status:not([hidden])").waitFor();
        assert.equal(await page.getByLabel("ADR source").inputValue(), "Unsaved browser draft <retained>");
        await page.getByRole("button", { name: "Save draft", exact: true }).click();
        await page.getByText(/file changed since this editor opened/).waitFor();
        assert.equal(await page.getByLabel("ADR source").inputValue(), "Unsaved browser draft <retained>");
        await page.screenshot({ path: join(directory, "stale-editor-desktop.png"), fullPage: true });
        await page.goto(base + "/records/demo:ADR-0?view=edit");
        const edited = staged + "\nSaved browser draft. See ADR-0.\n";
        await page.getByLabel("ADR source").fill(edited);
        await page.getByRole("button", { name: "Save draft", exact: true }).click();
        await page.waitForURL(/saved=1/);
        assert.equal(readFileSync(adr, "utf8"), edited);
        assert.equal(git(root, "show", ":workbench/decisions/ADR-00.md"), staged.trim());
        await comparisonCookie(page, base, "unified");
        await page.goto(base + "/review?path=workbench/decisions/ADR-00.md");
        await page
          .getByRole("group", { name: "Difference layout" })
          .locator('button[aria-pressed="true"]')
          .filter({ hasText: "Unified" })
          .waitFor();
        assert.equal(await page.getByRole("navigation", { name: "Reviewed file views" }).count(), 0);
        await page.locator('.document-diff a[data-record-reference="demo:ADR-0"]').first().hover();
        await page.getByRole("tooltip").waitFor();
        assert.match(await page.getByRole("tooltip").innerText(), /demo:ADR-0[\s\S]*Authoritative files/);
        await page.keyboard.press("Escape");
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          await documentNavigation();
        }
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.screenshot({ path: join(directory, "review-default-changes-desktop.png"), fullPage: true });
        await page.getByRole("button", { name: "Side-by-side", exact: true }).click();
        await page.locator(".document-diff.split").waitFor();
        await page.locator('[data-diff-side="after"] a[data-record-reference="demo:ADR-0"]').first().focus();
        await page.getByRole("tooltip").waitFor();
        assert.match(await page.getByRole("tooltip").innerText(), /demo:ADR-0[\s\S]*Authoritative files/);
        await page.keyboard.press("Escape");
        await documentNavigation();
        assert.match(
          (await page.locator('[data-diff-side="before"] .document').allInnerTexts()).join(" "),
          /Keep project documents in plain files/,
        );
        assert.match(
          (await page.locator('[data-diff-side="after"] .document').allInnerTexts()).join(" "),
          /Saved browser draft/,
        );
        assert.equal(await page.locator("form[data-review]").count(), 1);
        const nextReview = await page.getByRole("link", { name: "Next review", exact: true }).getAttribute("href");
        if (!nextReview) throw new Error("Expected the next protected record");
        await page.getByRole("button", { name: "Confirm changes", exact: true }).click();
        await page.waitForURL(new URL(nextReview, base).href);
        assert.equal(new URL(page.url()).searchParams.get("layout"), null);
        assert.equal(new URL(page.url()).searchParams.has("review_source"), false);
        const receipt = JSON.parse(readFileSync(join(root, ".git/workbench/review.json"), "utf8")) as {
          changes: unknown[];
        };
        assert.equal(receipt.changes.length, 1);
        await page.goto(base + "/records/demo:ADR-0?view=changes");
        assert.equal(await page.getByRole("link", { name: "Compare with committed HEAD", exact: true }).count(), 0);
        await page.getByText("No changes.", { exact: true }).waitFor();
        assert.equal(await page.getByRole("link", { name: "Changes", exact: true }).count(), 0);
        assert.equal(await page.locator(".document-diff ins,.document-diff del").count(), 0);
        writeFileSync(adr, edited + "\nAfter the last review.\n");
        await page.getByText("File changed on disk. Refresh to view the latest version.", { exact: true }).waitFor();
        assert.equal(await page.locator(".document-diff p ins").count(), 0);
        await page.locator("#live-status").getByRole("link", { name: "Refresh", exact: true }).click();
        await page.locator(".document-diff p ins").filter({ hasText: "After the last review." }).waitFor();
        assert.equal(await page.locator(".document-diff p del").count(), 0);
        await page.screenshot({ path: join(directory, "since-last-review-desktop.png"), fullPage: true });
        const shown = edited + "\nAfter the last review.\n";
        await page.goto(base + "/records/demo:ADR-0/review");
        const digest = await page.locator('form[data-review] input[name="digest"]').inputValue();
        const refreshReview = page.getByRole("link", { name: "Refresh displayed version", exact: true });
        assert.equal(await refreshReview.isVisible(), false);
        assert.equal(
          await page.getByRole("button", { name: "Confirm changes", exact: true }).innerText(),
          "Confirm changes",
        );
        writeFileSync(adr, shown + "\nA later edit on disk.\n");
        await page.getByText("File changed on disk. Refresh to view the latest version.", { exact: true }).waitFor();
        await refreshReview.waitFor();
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          await refreshReview.scrollIntoViewIfNeeded();
          const refreshBounds = await refreshReview.boundingBox();
          assert(refreshBounds && refreshBounds.x >= 0 && refreshBounds.x + refreshBounds.width <= width);
          assert.equal(await page.getByRole("button", { name: "Confirm changes", exact: true }).isVisible(), true);
        }
        await page.setViewportSize({ width: 1440, height: 1000 });
        assert.equal(await page.locator('form[data-review] input[name="digest"]').inputValue(), digest);
        assert.equal(await page.getByRole("button", { name: "Confirm changes", exact: true }).isEnabled(), true);
        await Promise.all([
          page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              response.url().endsWith("/actions/approve") &&
              response.status() === 200,
          ),
          page.getByRole("button", { name: "Confirm changes", exact: true }).click(),
        ]);
        await page.locator(".document-diff p ins").filter({ hasText: "A later edit on disk." }).waitFor();
        assert.match(await page.locator("h1").innerText(), /ADR-0/);
        assert.equal(await refreshReview.isVisible(), false);
        writeFileSync(adr, shown + "\nA further edit for reload.\n");
        await refreshReview.waitFor();
        const beforeRefresh = readFileSync(join(root, ".git/workbench/review.json"), "utf8");
        await refreshReview.click();
        await page.locator(".document-diff p ins").filter({ hasText: "A further edit for reload." }).waitFor();
        assert.equal(await refreshReview.isVisible(), false);
        assert.equal(readFileSync(join(root, ".git/workbench/review.json"), "utf8"), beforeRefresh);
        assert.equal(await page.locator('form[data-review] input[type="checkbox"]').count(), 0);
        const action = page.getByRole("button", { name: "Confirm changes", exact: true });
        for (const width of [1920, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          const bounds = await action.boundingBox(),
            documentBounds = await page.locator("[data-review-file] .panel").boundingBox();
          assert(bounds && documentBounds);
          assert(bounds.width < documentBounds.width);
          assert(
            Math.abs(bounds.x + bounds.width / 2 - (documentBounds.x + documentBounds.width / 2)) < 2,
            "The confirmation button is centered under the document panel",
          );
        }
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto(base + "/records/demo:TSK-0");
        assert.equal(await page.getByRole("link", { name: "Edit", exact: true }).count(), 0);
        const added = "workbench/decisions/ADR-01.md";
        const contents = "# ADR-1: New record\n\nRead the complete new record before approval.\n";
        writeFileSync(join(root, added), contents);
        await page.goto(base + "/review?path=" + encodeURIComponent(added));
        const views = page.getByRole("navigation", { name: "Reviewed file views" });
        assert.equal(await views.count(), 0);
        await page.getByText("Read the complete new record before approval.", { exact: true }).waitFor();
        assert.equal(await page.getByRole("link", { name: "Raw", exact: true }).count(), 0);
        assert.equal(await page.locator("[data-review-file] > .file-path .badge").textContent(), "New file");
        assert.equal(await page.locator("[data-file-mode]").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Confirm new file", exact: true }).isEnabled(), true);
        await page.screenshot({ path: join(directory, "new-file-review.png"), fullPage: true });
        const projects = join(root, "workbench/projects.toml");
        const entries = readFileSync(projects, "utf8");
        const charter = "example/workbench/CHARTER.md";
        mkdirSync(join(root, "example/workbench"), { recursive: true });
        writeFileSync(join(root, charter), "# Charter\n\nExample application.\n");
        writeFileSync(projects, entries + '\n[[project]]\nid = "example"\npath = "example"\n');
        // Compare the same reading column. A session override also applies to the next review.
        await comparisonCookie(page, base, "unified");
        const leftInset = async (location: string) => {
          await page.goto(base + location);
          const panel = page.locator(".record-pane .panel").first();
          const outer = await panel.boundingBox();
          const prose = await panel.locator(".document p").first().boundingBox();
          assert(outer && prose);
          return prose.x - outer.x;
        };
        try {
          for (const width of [1920, 390]) {
            await page.setViewportSize({ width, height: 1000 });
            const charterInset = await leftInset("/records/example:CHARTER");
            assert(charterInset < 40, "The charter starts at the panel's standard left padding");
            assert.equal(await page.getByRole("button", { name: "Start review", exact: true }).count(), 0);
            assert.equal(charterInset, await leftInset("/review?path=" + encodeURIComponent(added)));
            assert.equal(charterInset, await leftInset("/records/demo:ADR-0/review"));
          }
        } finally {
          writeFileSync(projects, entries);
          rmSync(join(root, "example"), { recursive: true, force: true });
          await page.setViewportSize({ width: 1440, height: 1000 });
        }
        const task = "workbench/tasks/TSK-00.md";
        writeFileSync(join(root, task), "---\nstatus: Canceled\n---\n\n# TSK-0: Inspect the interface\n");
        git(root, "add", "workbench/decisions/ADR-00.md", added, task);
        git(root, "commit", "-qm", "Retained policy updates\n\nWorkbench-Provisional: true");
        const revision = git(root, "rev-parse", "HEAD");
        await page.goto(base + "/reviews");
        const unit = page.locator(`[data-review-commit="${revision}"]`);
        await unit.waitFor();
        assert.equal(await unit.locator(".panel-heading a").count(), 0);
        await unit
          .locator(".commit-review-context")
          .getByText(/demo:TSK-0/)
          .waitFor();
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          const metadata = await unit.locator(".commit-review-context > p").last().boundingBox(),
            title = await unit.getByRole("heading", { name: "Retained policy updates", exact: true }).boundingBox(),
            path = await unit.locator(".record-row > .file-path").first().boundingBox();
          assert(metadata && title && path);
          assert(Math.abs(metadata.x - path.x) <= 1, "Review counts align with record text");
          assert(Math.abs(title.x - path.x) <= 1, "Commit headings align with record text");
          assert(metadata.x + metadata.width <= width, "Commit context fits the viewport");
        }
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.screenshot({ path: join(directory, "commit-review-queue.png"), fullPage: true });
        await unit.locator("[data-review-record] a[data-card-link]").first().click();
        await page.locator("form[data-review]").waitFor();
        assert.match(
          await page.locator(".commit-review-context").innerText(),
          /demo:TSK-0[\s\S]*Retained policy updates/,
        );
        assert.equal(await page.getByText(/\d+ changed files/, { exact: true }).count(), 0);
        await documentNavigation();
      },
    },
  ];
}
