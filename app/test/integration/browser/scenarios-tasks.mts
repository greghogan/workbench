import { BrowserScenario, type ScenarioContext } from "./browser-scenario.mjs";
import axe from "axe-core";
import type { Locator } from "playwright-core";
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import assert from "node:assert/strict";

export function tasksScenarios({
  page,
  newContext,
  root,
  directory,
  base,
  git,
  workbench,
  waitForFixturePage,
}: ScenarioContext) {
  return [
    {
      name: BrowserScenario.Tasks,
      run: async () => {
        const alignedControls = async (row: Locator, pane: Locator) => {
          const buttons = row.getByRole("group").getByRole("button");
          assert.equal(await buttons.count(), 2);
          const boxes = await Promise.all((await buttons.all()).map((button) => button.boundingBox())),
            [up, down] = boxes,
            bounds = await pane.boundingBox();
          assert(up && down && bounds);
          assert(Math.abs(up.y - bounds.y) <= 1, "Move up aligns with the pane's top");
          assert(
            Math.abs(down.y + down.height - bounds.y - bounds.height) <= 1,
            "Move down aligns with the pane's bottom",
          );
          assert(
            boxes.every((box) => box && Math.abs(box.width - up.width) <= 1),
            "Queue buttons have equal widths",
          );
          assert(up.x + up.width <= bounds.x, "Controls stay beside their task");
          return bounds.height;
        };
        const path = join(root, "workbench/tasks/TSK-ZZ.md");
        const taskSource =
          "---\nstatus: Planned\n---\n\n# TSK-ZZ: Deliver the task workflow\n\n## Overview\n\n" +
          "Preserve user work while reviewing the delivered behavior and recovering interrupted operations. "
            .repeat(6)
            .trim() +
          "\n\n## Details\n\n- [x] Check the browser workflow.\n";
        writeFileSync(path, taskSource);
        const taskEvidence = "workbench/tasks/TSK-ZZ/evidence.txt";
        mkdirSync(dirname(join(root, taskEvidence)), { recursive: true });
        writeFileSync(join(root, taskEvidence), "Browser workflow evidence.\n");
        const plain = await newContext({ javaScriptEnabled: false });
        const plainPath = join(root, "workbench/tasks/TSK-ZY.md");
        const plainSource = taskSource.replace("TSK-ZZ", "TSK-ZY");
        writeFileSync(plainPath, plainSource);
        try {
          const review = await plain.newPage();
          await review.goto(base + "/records/demo:TSK-ZY");
          await review.getByRole("button", { name: "Review plan", exact: true }).waitFor();
          assert.equal(readFileSync(plainPath, "utf8"), plainSource, "Reading a plan does not write formatting");
          await review.getByRole("button", { name: "Review plan", exact: true }).click();
          await review.getByRole("button", { name: "Approve plan", exact: true }).waitFor();
          assert.notEqual(
            readFileSync(plainPath, "utf8"),
            plainSource,
            "Review preparation saves canonical formatting",
          );
          assert.match(readFileSync(plainPath, "utf8"), /status: Planned/, "Formatting does not grant approval");
        } finally {
          await plain.close();
          rmSync(plainPath);
        }
        const task = base + "/records/demo:TSK-ZZ";
        await waitForFixturePage(task, (probe) => probe.getByRole("button", { name: "Review plan", exact: true }));
        const preparation = page.waitForResponse(
          (response) =>
            response.request().method() === "POST" &&
            response.url().endsWith("/actions/review-prepare") &&
            response.status() === 200,
        );
        await page.goto(task);
        await preparation;
        await page.getByRole("button", { name: "Approve plan", exact: true }).waitFor();
        assert.notEqual(
          readFileSync(path, "utf8"),
          taskSource,
          "Browser enhancement prepares formatting automatically",
        );
        assert.equal(await page.getByRole("checkbox", { name: "Approve plan", exact: true }).count(), 0);
        assert.equal(await page.locator('main textarea[name="reason"]').count(), 0);
        const primary = page.getByRole("button", { name: "Approve plan", exact: true });
        const placement = () =>
          primary.evaluate((button) => {
            const surface = button.closest(".task-decision-actions")?.getBoundingClientRect();
            const bounds = button.getBoundingClientRect();
            if (!surface) throw new Error("Missing task decision surface");
            return { x: bounds.x - surface.x, y: bounds.y - surface.y };
          });
        const collapsedPosition = await placement();
        const toggle = page.locator(".task-decision-actions summary");
        await toggle.focus();
        await toggle.press("Space");
        await page.getByText("Hide plan actions", { exact: true }).waitFor();
        assert.deepEqual(await placement(), collapsedPosition, "Opening secondary actions keeps approval in place");
        assert.equal(await page.getByRole("link", { name: "Revert work", exact: true }).count(), 0);
        await page.getByRole("link", { name: "Cancel plan", exact: true }).click();
        assert.equal(await page.getByRole("button", { name: "Approve plan", exact: true }).count(), 0);
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          const reason = await page.getByLabel("Reason (optional)").boundingBox(),
            back = await page.getByRole("link", { name: "Back", exact: true }).boundingBox(),
            confirm = await page.getByRole("button", { name: "Confirm cancellation", exact: true }).boundingBox(),
            pane = await page.locator("main").boundingBox();
          assert(reason && back && confirm && pane);
          assert(reason.height < 130, "Short reasons must not inherit document-editor height");
          assert(Math.abs(back.y - confirm.y) < 2, "Confirmation controls share a row");
          assert(
            Math.abs((back.x + confirm.x + confirm.width) / 2 - (reason.x + reason.width / 2)) < 2,
            "Confirmation controls are centered",
          );
          await page.screenshot({ path: join(directory, `task-cancel-${String(width)}.png`), fullPage: true });
        }
        await page.getByRole("link", { name: "Back", exact: true }).click();
        assert.match(readFileSync(path, "utf8"), /status: Planned/);
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.getByRole("button", { name: "Approve plan", exact: true }).click();
        await page.getByRole("heading", { name: "Work", exact: true }).waitFor();
        const work = page.getByRole("main");
        assert.equal(await page.getByRole("button", { name: "Start task", exact: true }).count(), 0);
        workbench("queue", "start", "demo:TSK-ZZ");
        await work.getByText("Implementing", { exact: true }).waitFor();
        writeFileSync(join(root, "task-delivery.ts"), 'export const outcome = "Initial browser result";\n');
        const contextSource = Array.from(
          { length: 100 },
          (_, index) => `Paragraph ${String(index + 1)} **context**.\n`,
        ).join("");
        writeFileSync(join(root, "task-context.md"), contextSource);
        git(root, "add", "workbench/tasks/TSK-ZZ.md", taskEvidence, "task-delivery.ts", "task-context.md");
        git(root, "commit", "-qm", "Start the task workflow\n\nWorkbench-Provisional: true");
        writeFileSync(join(root, "task-delivery.ts"), 'export const outcome = "Verified in Chromium";\n');
        writeFileSync(
          path,
          readFileSync(path, "utf8") + "\n## Implementation account\n\nDelivered the browser workflow.\n",
        );
        writeFileSync(join(root, "task-context.md"), contextSource.replace("Paragraph 50", "Changed paragraph 50"));
        const extraPaths = Array.from({ length: 51 }, (_, index) => `zz-extra-${String(index).padStart(2, "0")}.ts`);
        for (const [index, file] of extraPaths.entries())
          writeFileSync(join(root, file), `export const value = ${String(index)};\n`);
        writeFileSync(join(root, "zz-large.md"), "Long document line. ".repeat(5000));
        git(
          root,
          "add",
          "workbench/tasks/TSK-ZZ.md",
          "task-delivery.ts",
          "task-context.md",
          "zz-large.md",
          ...extraPaths,
        );
        git(
          root,
          "commit",
          "-qm",
          "Deliver the task workflow\n\nVerify human approval and task acceptance in the browser.\n\nWorkbench-Provisional: true",
        );
        workbench(
          "queue",
          "implemented",
          "demo:TSK-ZZ",
          "--evidence",
          "Verified the human approval and queue workflow in Chromium.",
        );
        let outcomePage = await page.goto(base + "/reviews");
        // The CLI just changed the queue while the server may be capturing a review snapshot.
        const refreshDeadline = Date.now() + 5000;
        while (outcomePage?.status() === 409 && Date.now() < refreshDeadline) {
          await new Promise((resolve) => {
            setTimeout(resolve, 100);
          });
          outcomePage = await page.reload();
        }
        assert(outcomePage?.ok(), "Task outcome page returned " + String(outcomePage?.status()));
        await page
          .locator('[data-task-group^="task:"]')
          .getByRole("link", { name: /Deliver the task workflow/ })
          .click();
        assert.equal(await page.locator('.sidebar a[href*="/history"]').count(), 0);
        await page
          .getByRole("region", { name: "Task commits", exact: true })
          .getByRole("link", { name: /Deliver the task workflow/ })
          .click();
        const commitMessage = page.locator('pre[aria-label="Commit message"]');
        assert(await commitMessage.isVisible(), "Commit messages are visible without opening a disclosure");
        assert.match(await commitMessage.innerText(), /Verify human approval and task acceptance in the browser/);
        const contextFile = page.locator('[data-commit-file="task-context.md"]');
        assert.equal(await contextFile.locator(".document-diff").count(), 0);
        assert.equal(await contextFile.getByText("Paragraph 1 **context**.", { exact: true }).count(), 0);
        await contextFile.getByRole("link", { name: "Show more lines above", exact: true }).click();
        await contextFile.getByText("Paragraph 30 **context**.", { exact: true }).waitFor();
        assert(
          await page.locator('[data-commit-file="task-delivery.ts"]').isVisible(),
          "Context expansion retains other files",
        );
        await page.locator('[data-commit-file="task-delivery.ts"] .hljs-keyword').first().waitFor();
        await page.getByRole("button", { name: "Side-by-side", exact: true }).click();
        await page.locator('[data-commit-file="task-delivery.ts"] .file-diff-split').waitFor();
        await page.getByRole("button", { name: "Unified", exact: true }).click();
        assert.equal(await page.getByRole("link", { name: "More files", exact: true }).count(), 0);
        assert.equal(await page.getByRole("link", { name: "Previous files", exact: true }).count(), 0);
        assert((await page.locator("[data-commit-file]").count()) >= 4, "All file headers are present immediately");
        const lastPath = extraPaths.at(-1);
        assert(lastPath, "The fixture includes a deferred small file");
        const lastSmall = page.locator(`[data-commit-file="${lastPath}"]`);
        await lastSmall.locator(".file-diff code").first().waitFor();
        assert.equal(await page.evaluate(() => window.scrollY), 0, "Small diffs finish without scrolling");
        assert(await page.locator('[data-commit-file="zz-large.md"]').getByRole("link", { name: "Load diff" }).count());
        await page.reload();
        assert(
          (await page.locator("[data-commit-file]").count()) >= 4,
          "Reload retains the complete changed-file list",
        );
        await page.setViewportSize({ width: 1440, height: 1000 });
        const fileNavigation = page.getByRole("navigation", { name: "Changed files", exact: true });
        const fileList = fileNavigation.getByRole("region", { name: "File list", exact: true });
        const pageScroll = await page.evaluate(() => window.scrollY);
        assert(
          await fileList.evaluate((list) => {
            list.scrollTop = list.scrollHeight;
            return list.scrollTop > 0;
          }),
          "The visible file list has an independent scroll area",
        );
        assert.equal(await page.evaluate(() => window.scrollY), pageScroll);
        await contextFile.evaluate((file) => {
          file.scrollIntoView({ block: "start" });
        });
        await fileNavigation
          .getByRole("link", { name: "task-context.md", exact: true })
          .and(page.locator('[aria-current="location"]'))
          .waitFor();
        const navigationBounds = await fileNavigation.boundingBox();
        assert(navigationBounds && navigationBounds.y >= 0, "The file list stays in view while the diff scrolls");
        await contextFile.locator(":scope > .commit-file-heading").hover();
        await fileNavigation.locator('a[title="task-context.md"][data-file-hover]').waitFor();
        await fileList.hover();
        assert.equal(await fileNavigation.locator("[data-file-hover]").count(), 0);
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            "Inline comparisons fit the viewport",
          );
          await page.evaluate(axe.source);
          const inlineAccessibility = await page.evaluate<axe.AxeResults>("axe.run(document)");
          assert.deepEqual(inlineAccessibility.violations, [], "Inline commit-file accessibility violations");
          await page.screenshot({ path: join(directory, `task-inline-${String(width)}.png`), fullPage: true });
        }
        const filter = page.locator("[data-commit-file-filter]"),
          large = page.locator('[data-commit-file="zz-large.md"]'),
          largeLink = fileNavigation.getByRole("link", { name: "zz-large.md", exact: true }),
          delivery = page.locator('[data-commit-file="task-delivery.ts"]'),
          inlineURL = new URL(page.url());
        await filter.fill("ZZ-LARGE");
        await large.evaluate((file) => {
          (file as HTMLDetailsElement).open = false;
        });
        const anchor = await largeLink.getAttribute("href");
        assert(anchor?.startsWith("#"));
        await largeLink.click();
        await page.waitForURL((url) => url.hash === anchor && url.search === inlineURL.search);
        assert.equal(await filter.inputValue(), "ZZ-LARGE", "A jump preserves the file filter");
        assert.equal(await large.getAttribute("open"), "");
        await large.getByRole("link", { name: "Load diff", exact: true }).click();
        await large.locator(".file-diff code").first().waitFor();
        await filter.fill("");
        await fileNavigation.getByRole("link", { name: "task-delivery.ts", exact: true }).click();
        await fileNavigation.locator('a[title="task-delivery.ts"][aria-current="location"]').waitFor();
        await delivery.getByText('export const outcome = "Verified in Chromium";', { exact: true }).waitFor();
        assert.match(await delivery.locator(".file-diff .diff-removed").innerText(), /Initial browser result/);
        await page.getByLabel("File actions: task-delivery.ts", { exact: true }).click();
        assert(
          await page.getByRole("link", { name: "Download current file", exact: true }).isVisible(),
          "File downloads are available from the compact header menu",
        );
        await page.getByLabel("File actions: task-delivery.ts", { exact: true }).click();
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            "Commit inspection fits the viewport",
          );
          await page.evaluate(axe.source);
          const accessibility = await page.evaluate<axe.AxeResults>("axe.run(document)");
          writeFileSync(
            join(directory, `task-commit-${String(width)}-accessibility.json`),
            JSON.stringify(accessibility, null, 2),
          );
          assert.deepEqual(accessibility.violations, [], "Commit-file accessibility violations");
          await page.screenshot({ path: join(directory, `task-commit-${String(width)}.png`), fullPage: true });
        }
        const scroll = delivery.locator(".file-diff-scroll");
        await scroll.focus();
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(
          () =>
            (document.querySelector('[data-commit-file="task-delivery.ts"] .file-diff-scroll')?.scrollLeft ?? 0) > 0,
        );
        const plainContext = await newContext({ javaScriptEnabled: false }),
          plainPage = await plainContext.newPage();
        try {
          const url = new URL(inlineURL);
          url.hash = "";
          await plainPage.goto(url.href);
          await plainPage
            .getByRole("navigation", { name: "Changed files", exact: true })
            .getByRole("link", { name: "task-context.md", exact: true })
            .click();
          const target = await plainPage.locator('[data-commit-file="task-context.md"]').getAttribute("id");
          assert(target, "The selected file has a fragment target");
          assert.equal(new URL(plainPage.url()).hash, "#" + target);
          url.searchParams.set("path", "task-context.md");
          url.searchParams.delete("context");
          await plainPage.goto(url.href);
          await plainPage.getByRole("link", { name: "Show more lines above", exact: true }).click();
          await plainPage.getByText("Paragraph 30 **context**.", { exact: true }).waitFor();
          assert.equal(await plainPage.locator("form[data-review]").count(), 0);
          assert.equal(await plainPage.locator("[data-commit-file]").count(), 1);
          await plainPage
            .getByRole("navigation", { name: "Changed files", exact: true })
            .getByRole("link", { name: "task-delivery.ts", exact: true })
            .click();
          const destination = new URL(plainPage.url()),
            destinationFile = plainPage.locator('[data-commit-file="task-delivery.ts"]'),
            destinationId = await destinationFile.getAttribute("id");
          assert(destinationId, "File selection from a single comparison returns to the commit file list");
          assert.equal(destination.search, inlineURL.search);
          assert.equal(destination.hash, "#" + destinationId);
          await plainPage.reload();
          assert.equal(plainPage.url(), destination.href);
          assert(await plainPage.locator('[data-commit-file="task-context.md"]').isVisible());
          const heading = await destinationFile.locator(":scope > summary").boundingBox(),
            viewport = plainPage.viewportSize();
          assert(heading && viewport && heading.y >= 0 && heading.y < viewport.height, "Reload jumps to the file");
        } finally {
          await plainContext.close();
        }
        await page
          .getByRole("navigation", { name: "Breadcrumb" })
          .getByRole("link", { name: /Deliver the task workflow/ })
          .click();
        const taskActions = page.locator(".task-decision-actions summary");
        const acceptOutcome = page.getByRole("button", { name: "Accept outcome", exact: true });
        const documentHeading = await page
            .getByRole("heading", { name: "Implementation account", exact: true })
            .boundingBox(),
          commits = await page.getByRole("region", { name: "Task commits", exact: true }).boundingBox(),
          evidence = await page.getByRole("link", { name: /evidence\.txt/ }).boundingBox(),
          decision = await acceptOutcome.boundingBox();
        assert(documentHeading && commits && evidence && decision);
        assert(
          documentHeading.y < decision.y && decision.y < commits.y && commits.y < evidence.y,
          "Acceptance follows the task document and precedes commits and supporting files",
        );
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          const actions = await taskActions.boundingBox();
          const accept = await acceptOutcome.boundingBox();
          assert(actions && accept, "Both task decisions are visible");
          assert.equal(actions.y, accept.y, "Task decisions share the same top edge");
          assert.equal(actions.height, accept.height, "Task decisions share the same height");
        }
        await page.setViewportSize({ width: 1440, height: 1000 });
        await Promise.all([
          page.waitForResponse(
            (response) =>
              response.request().method() === "POST" &&
              response.url().endsWith("/actions/task-state") &&
              response.status() === 200,
          ),
          page.getByRole("button", { name: "Accept outcome", exact: true }).click(),
        ]);
        // This scope still owns a pending ADR. Accepting the task advances to that document.
        await page.getByRole("heading", { name: "demo:ADR-0: Authoritative files", exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("scope"), "demo");
        await page.goto(base + "/reviews?scope=demo");
        await page.getByRole("heading", { name: "Reviews", exact: true }).waitFor();
        assert.match(readFileSync(path, "utf8"), /status: Accepted/);
        assert.equal(
          await page
            .locator('[data-task-group^="task:"]')
            .getByRole("link", { name: /Deliver the task workflow/ })
            .count(),
          0,
        );
        await page.screenshot({ path: join(directory, "task-queue.png"), fullPage: true });
        await page.goto(base + "/records/demo:TSK-ZZ");
        assert.equal(await page.getByRole("link", { name: "Cancel task", exact: true }).count(), 0);
        const planText = "---\nstatus: Planned\nadded_at: 2026-11-12T12:39:15.000Z\n---\n\n# Disposable browser plan\n",
          input = join(root, "browser-plan.md");
        writeFileSync(input, planText);
        workbench("task", "plan", "create", "discarded", "--file", input);
        rmSync(input);
        await page.goto(base + "/plans");
        await page.getByRole("link", { name: "Disposable browser plan", exact: true }).click();
        await page.getByRole("heading", { name: "Disposable browser plan", exact: true }).waitFor();
        assert.deepEqual(await page.locator("main .task-secondary-actions").locator("a, button").allTextContents(), [
          "Delete plan",
          "Cancel plan",
        ]);
        assert.equal(await page.getByRole("link", { name: "Delete plan", exact: true }).isVisible(), false);
        assert.equal(await page.getByRole("link", { name: "Cancel plan", exact: true }).isVisible(), false);
        assert.equal(
          await page
            .getByRole("button", { name: "Approve plan", exact: true })
            .evaluate((button) => button.classList.contains("secondary")),
          false,
        );
        const added = page.locator(".record-location time");
        assert.equal(await added.getAttribute("datetime"), "2026-11-12T12:39:15.000Z");
        assert.doesNotMatch(await added.innerText(), /T12:39:15/);
        const planAddress = page.url(),
          shortHeights = new Map<number, number>();
        for (const profile of ["short", "long"]) {
          if (profile === "long") {
            await page.getByRole("link", { name: "Edit", exact: true }).click();
            assert.deepEqual(await page.locator("form[data-editor] .actions").locator("a, button").allTextContents(), [
              "Cancel",
              "Save draft",
            ]);
            await page
              .getByLabel("Plan", { exact: true })
              .fill(
                planText +
                  "\nA shared service keeps project activity available across command-line and browser sessions. It preserves unfinished work, separates approval from execution, and reports failures with enough context to recover. Its lifecycle supports installation, startup, shutdown, and upgrades while protecting active operations. The implementation must keep local access usable without introducing additional privileges or requiring developers to restart their projects.\n\n" +
                  "Keep the service available while unrelated work continues.\n\n".repeat(20) +
                  "## Prepare and verify\n\n" +
                  "The started service must report its status.\n\n".repeat(20),
              );
            let finishPreparation: () => void = () => undefined;
            const preparation = new Promise<void>((resolve) => {
              finishPreparation = resolve;
            });
            const preparationRoute = "**/actions/review-prepare";
            await page.route(preparationRoute, async (route) => {
              await preparation;
              await route.continue();
            });
            try {
              await page.getByRole("button", { name: "Save draft", exact: true }).click();
              await page.waitForURL((url) => url.searchParams.get("view") !== "edit");
              const passage = page.getByRole("heading", { name: "Prepare and verify", exact: true });
              await passage.waitFor();
              await passage.evaluate((node) => {
                window.scrollBy(0, node.getBoundingClientRect().top - 180);
              });
              const before = await passage.evaluate((node) => node.getBoundingClientRect().top);
              assert(Math.abs(before - 180) < 2);
              finishPreparation();
              await page.getByRole("button", { name: "Approve plan", exact: true }).waitFor();
              await page.waitForLoadState("load");
              const after = await passage.evaluate((node) => node.getBoundingClientRect().top);
              assert(
                Math.abs(after - before) < 2,
                `Review preparation moved the reading position from ${String(before)} to ${String(after)}`,
              );
            } finally {
              finishPreparation();
              await page.unroute(preparationRoute);
            }
          }
          await page.goto(base + "/plans");
          const row = page.locator('[data-task-node="demo:plan/discarded"]');
          for (const width of [1440, 390, 320]) {
            await page.setViewportSize({ width, height: 1000 });
            assert.equal(await row.getByRole("group").count(), 0, "Unapproved plans have no execution-order controls");
            const bounds = await row.boundingBox();
            assert(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width);
            const height = bounds.height;
            if (profile === "short") shortHeights.set(width, height);
            else assert(height > (shortHeights.get(width) ?? Infinity), "The fixture exercises a taller pane");
            await row.screenshot({ path: join(directory, `plan-list-${profile}-${String(width)}.png`) });
          }
          await page.goto(planAddress);
          await page.getByRole("button", { name: "Approve plan", exact: true }).waitFor();
        }
        await page.getByText("Show plan actions", { exact: true }).click();
        await page.getByRole("link", { name: "Cancel plan", exact: true }).click();
        await page.getByRole("button", { name: "Confirm cancellation", exact: true }).click();
        await page.waitForURL((url) => url.searchParams.get("view") !== "cancel");
        await page.getByText("Show plan actions", { exact: true }).click();
        await page.getByRole("link", { name: "Delete plan", exact: true }).click();
        assert.equal(await page.getByLabel("Reason (optional)").count(), 0);
        assert.equal(await page.getByRole("button", { name: "Approve plan", exact: true }).count(), 0);
        await page.getByRole("button", { name: "Confirm deletion", exact: true }).click();
        await page.getByRole("heading", { name: "Plans", exact: true }).waitFor();
        assert.equal(await page.getByRole("link", { name: /Disposable browser plan/ }).count(), 0);

        for (const [id, title] of [
          ["V", "Prepare data"],
          ["W", "Build the report"],
          ["X", "Publish the report"],
        ] as const)
          writeFileSync(
            join(root, `workbench/tasks/TSK-0${id}.md`),
            `---\nstatus: Approved\n---\n\n# TSK-${id}: ${title}\n\n## Overview\n\nA browser fixture task.\n`,
          );
        workbench("queue", "add", "demo:TSK-V", "demo:TSK-W", "demo:TSK-X");
        await page.goto(base + "/work");
        const queued = page.locator(".task-queue > [data-task-node]");
        await queued.nth(2).waitFor();
        for (const width of [1440, 390, 320]) {
          await page.setViewportSize({ width, height: 1000 });
          for (const [index, row] of (await queued.all()).entries()) {
            const controls = row.getByRole("group"),
              buttons = controls.getByRole("button");
            await alignedControls(row, row.locator(".task-queue-content"));
            assert.equal(await buttons.count(), 2);
            assert.equal(await buttons.nth(0).isDisabled(), index === 0);
            assert.equal(await buttons.nth(1).isDisabled(), index === 2);
            assert.match((await buttons.nth(0).getAttribute("aria-label")) ?? "", /^Move up:/);
            assert.match((await buttons.nth(1).getAttribute("aria-label")) ?? "", /^Move down:/);
          }
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            "Task controls and content fit a narrow window",
          );
          await page.screenshot({ path: join(directory, `task-order-${String(width)}.png`), fullPage: true });
        }
        await page.getByRole("button", { name: "Move down: Prepare data", exact: true }).click();
        await page.waitForFunction(
          () => document.querySelector(".task-queue > li")?.getAttribute("data-task-node") === "demo:TSK-W",
        );
        assert.deepEqual(
          await queued.evaluateAll((items) => items.map((item) => item.getAttribute("data-task-node"))),
          ["demo:TSK-W", "demo:TSK-V", "demo:TSK-X"],
        );
        workbench("queue", "remove", "demo:TSK-V");
        await page.waitForFunction(() => document.querySelectorAll(".task-queue > li").length === 2);
        assert.deepEqual(
          await queued.evaluateAll((items) => items.map((item) => item.getAttribute("data-task-node"))),
          ["demo:TSK-W", "demo:TSK-X"],
        );
        assert.match(readFileSync(join(root, "workbench/tasks/TSK-0V.md"), "utf8"), /status: Approved/);
        await page.screenshot({ path: join(directory, "task-removed-from-queue.png"), fullPage: true });
        rmSync(path);
      },
    },
    {
      name: BrowserScenario.Windows,
      run: async () => {
        for (let number = 1; number < 120; number++)
          writeFileSync(
            join(root, `workbench/tasks/TSK-${number.toString(36).toUpperCase().padStart(2, "0")}.md`),
            `---\nstatus: Planned\n---\n\n# TSK-${number.toString(36).toUpperCase()}: Task ${String(number)}\n`,
          );
        await page.goto(base + "/records?type=TSK&status=Planned");
        await page.getByRole("heading", { name: "TSK-3B: Task 119", exact: true }).waitFor();
        assert.equal(await page.locator('[data-task-window="roots"] [data-record-id]').count(), 100);
        await page.evaluate(() => {
          globalThis.scrollTo(0, globalThis.document.documentElement.scrollHeight);
        });
        await page.getByRole("heading", { name: "TSK-0: Inspect the interface", exact: true }).waitFor();
        assert.equal(await page.locator('[data-task-window="roots"] [data-record-id]').count(), 120);
        const manualContext = await newContext();
        const manual = await manualContext.newPage();
        await manual.addInitScript(() => {
          Object.defineProperty(globalThis, "IntersectionObserver", { value: undefined, configurable: true });
        });
        await manual.goto(base + "/records?type=TSK&status=Planned");
        await manual.getByRole("link", { name: "Load more", exact: true }).click();
        await manual.getByRole("heading", { name: "TSK-0: Inspect the interface", exact: true }).waitFor();
        const taskZero = join(root, "workbench/tasks/TSK-00.md");
        writeFileSync(
          taskZero,
          readFileSync(taskZero, "utf8").replace("TSK-0: Inspect the interface", "TSK-0: Refreshed expanded result"),
        );
        await manual.getByRole("heading", { name: "TSK-0: Refreshed expanded result", exact: true }).waitFor();
        assert.equal(await manual.locator('[data-task-window="roots"] [data-record-id]').count(), 120);
        await manualContext.close();
        await page.goto(base + "/records?type=TSK");
        assert.equal(await page.locator("[data-task-node]").count(), 100);
        await page.evaluate(() => {
          globalThis.scrollTo(0, globalThis.document.documentElement.scrollHeight);
        });
        await page.getByRole("heading", { name: "TSK-0: Refreshed expanded result", exact: true }).waitFor();
        assert.equal(await page.locator("[data-task-node]").count(), 120);
        assert.equal(new URL(page.url()).searchParams.get("through"), "demo:TSK-0");
        for (let number = 120; number < 500; number++)
          writeFileSync(
            join(root, `workbench/tasks/TSK-${number.toString(36).toUpperCase().padStart(2, "0")}.md`),
            `---\nstatus: Planned\n---\n\n# TSK-${number.toString(36).toUpperCase()}: Task ${String(number)}\n`,
          );
        await page.goto(base + "/records?type=TSK&status=Planned&q=TSK-");
        await page.getByRole("heading", { name: "TSK-DV: Task 499", exact: true }).waitFor();
        for (const end of [300, 200, 100]) {
          await page.evaluate(() => {
            globalThis.scrollTo(0, globalThis.document.documentElement.scrollHeight);
          });
          await page
            .getByRole("heading", { name: `TSK-${end.toString(36).toUpperCase()}: Task ${String(end)}`, exact: true })
            .waitFor();
        }
        assert.equal(await page.locator("#record-list [data-record-id]").count(), 300);
        // Automatic loading may already have advanced another batch. Reopen an exact retained window before
        // exercising keyboard-focus protection, rather than racing the observer from the automation process.
        await page.goto(base + "/records?type=TSK&status=Planned&q=TSK-&after=demo:TSK-B4&through=demo:TSK-2S");
        await page.getByRole("heading", { name: "TSK-B3: Task 399", exact: true }).waitFor();
        const first = page.locator("#record-list [data-record-id]").first();
        await first.focus();
        await page.evaluate(() => {
          globalThis.scrollTo(0, globalThis.document.documentElement.scrollHeight);
        });
        await page
          .getByText("Automatic loading paused to preserve keyboard focus. Use Load more to continue.", { exact: true })
          .waitFor();
        assert.equal(await page.locator(":focus").getAttribute("data-record-id"), "demo:TSK-B3");
        await page.getByRole("link", { name: "Load more", exact: true }).click();
        await page.getByRole("heading", { name: "TSK-0: Refreshed expanded result", exact: true }).waitFor();
        assert.equal(await page.locator("#record-list [data-record-id]").count(), 300);
        await page.reload();
        assert.equal(await page.locator("#record-list [data-record-id]").count(), 300);
        await page.locator("#record-list [data-record-id]").last().getByRole("link").click();
        await page.getByRole("heading", { name: "TSK-0: Refreshed expanded result", exact: true }).waitFor();
        await page.goBack();
        await page.getByRole("heading", { name: "TSK-0: Refreshed expanded result", exact: true }).waitFor();
        assert.equal(await page.locator("#record-list [data-record-id]").count(), 300);
        await page.getByRole("link", { name: "Load previous records", exact: true }).click();
        await page.getByRole("heading", { name: "TSK-8C: Task 300", exact: true }).waitFor();
        assert.equal(await page.locator("#record-list [data-record-id]").count(), 100);
      },
    },
  ];
}
