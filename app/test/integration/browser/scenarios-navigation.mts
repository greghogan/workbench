import { comparisonCookie, BrowserScenario, type ScenarioContext } from "./browser-scenario.mjs";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

export function navigationScenarios({
  page,
  newContext,
  root,
  directory,
  base,
  git,
  workbench,
  refreshChangedDocument,
}: ScenarioContext) {
  return [
    {
      name: BrowserScenario.Live,
      run: async () => {
        await page.goto(base + "/records/demo:CHARTER");
        const charter = join(root, "workbench/CHARTER.md");
        writeFileSync(charter, readFileSync(charter, "utf8") + "\nUpdated charter while reading.\n");
        await page.getByText("File changed on disk. Refresh to view the latest version.", { exact: true }).waitFor();
        assert.equal(await page.getByText("Updated charter while reading.", { exact: true }).count(), 0);
        await page.locator("#live-status").getByRole("link", { name: "Refresh", exact: true }).click();
        await page.getByText("Updated charter while reading.", { exact: true }).waitFor();
        await page.goto(base + "/records/demo:TSK-0");
        const task = join(root, "workbench/tasks/TSK-00.md");
        const other = await newContext({});
        try {
          const peer = await other.newPage();
          await peer.goto(base + "/records/demo:TSK-0");
          const refreshed = peer.waitForResponse((response) => new URL(response.url()).searchParams.has("documents"));
          writeFileSync(task, readFileSync(task, "utf8") + "\nLive refreshed content.\n");
          await page.getByText("File changed on disk. Refresh to view the latest version.", { exact: true }).waitFor();
          assert.equal(await page.getByText("Live refreshed content.", { exact: true }).count(), 0);
          await refreshed;
          await peer.locator("#live-status:not([hidden])").waitFor();
          await peer.locator("#live-status").getByRole("link", { name: "Refresh", exact: true }).click();
          await peer.getByText("Live refreshed content.", { exact: true }).waitFor();
          assert.equal(await page.locator("#live-status:not([hidden])").count(), 1);
        } finally {
          await other.close();
        }
        await page.locator("#live-status").getByRole("link", { name: "Refresh", exact: true }).click();
        await page.getByText("Live refreshed content.", { exact: true }).waitFor({ timeout: 10000 });
        const navigation = page
          .getByRole("navigation", { name: "Main navigation" })
          .getByRole("link", { name: /^Tasks/ });
        await navigation.focus();
        writeFileSync(task, readFileSync(task, "utf8") + "\nKeyboard focus retained.\n");
        await page.getByText("File changed on disk. Refresh to view the latest version.", { exact: true }).waitFor();
        assert.equal(await page.getByText("Keyboard focus retained.", { exact: true }).count(), 0);
        const focused = new URL((await page.locator(":focus").getAttribute("href")) ?? "", base);
        assert.equal(focused.pathname, new URL(base).pathname + "/records");
        assert.equal(focused.searchParams.get("type"), "TSK");
        assert.equal(focused.searchParams.get("scope"), "demo");
        const search = page.getByLabel("Search project records");
        await search.fill("Search draft retained during rename");
        const registry = join(root, "workbench/projects.toml");
        writeFileSync(
          registry,
          readFileSync(registry, "utf8").replace('id="demo"', 'id="demo"\nname="Renamed project"'),
        );
        await page.locator(".project-switch-name").getByText("Renamed project", { exact: true }).waitFor();
        assert.equal(await search.inputValue(), "Search draft retained during rename");
        await Promise.all([
          page.waitForResponse((response) => new URL(response.url()).searchParams.get("workflow") === "plans"),
          page.goto(base + "/plans"),
        ]);
        const plan = join(root, "workbench/tasks/TSK-0Z.md"),
          title = "TSK-Z: Explain notebook tags";
        writeFileSync(plan, `---\nstatus: Planned\n---\n\n# ${title}\n`);
        const draft = page.getByRole("link", { name: title, exact: true });
        await draft.waitFor();
        assert.equal(await page.locator("#workflow-notice").textContent(), "");
        await draft.click();
        await page.getByRole("button", { name: "Approve plan", exact: true }).click();
        await page.getByRole("heading", { name: "Work", exact: true }).waitFor();
        await Promise.all([
          page.waitForResponse((response) => new URL(response.url()).searchParams.get("workflow") === "reviews"),
          page.goto(base + "/reviews"),
        ]);
        writeFileSync(plan, readFileSync(plan, "utf8") + "\nInclude examples for offline notebooks.\n");
        await page.getByRole("region", { name: "Awaiting approval" }).getByRole("link", { name: title }).waitFor();
        await page.waitForFunction(
          () => document.getElementById("workflow-notice")?.textContent === "A plan needs approval",
        );
      },
    },
    {
      name: BrowserScenario.Responsive,
      run: async () => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(base);
        await page.screenshot({ path: join(directory, "charters-mobile.png"), fullPage: true });
        assert(
          await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
          "Mobile viewport overflows",
        );
        await page.getByLabel("Search project records").fill("Source document");
        await page.getByLabel("Record type", { exact: true }).selectOption("CIT");
        await page.getByRole("button", { name: "Search", exact: true }).click();
        await page.getByRole("heading", { name: /Source document/ }).waitFor();
        assert.equal(await page.getByLabel("Record type", { exact: true }).inputValue(), "CIT");
        for (const width of [320, 700]) {
          await page.setViewportSize({ width, height: 844 });
          assert(
            await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
            `Search controls overflow at ${String(width)} pixels`,
          );
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({ path: join(directory, "search-mobile.png"), fullPage: true });
        await comparisonCookie(page, base, "split");
        await page.goto(base + "/records/demo:ADR-0?view=changes");
        await page.screenshot({ path: join(directory, "adr-diff-mobile.png"), fullPage: true });
        assert(
          await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
          "Mobile diff overflows",
        );
        for (const width of [320, 700]) {
          await page.setViewportSize({ width, height: 844 });
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            `Side-by-side review overflows at ${String(width)} pixels`,
          );
        }
        await comparisonCookie(page, base, "split");
        await page.goto(base + "/records/demo:ADR-0/review");
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          "Review layout overflows",
        );
        await page.setViewportSize({ width: 320, height: 844 });
        const columns = ["Manager", ...Array.from({ length: 19 }, (_, index) => "Column " + String(index))];
        const values = ["Development", ...columns.slice(1)];
        writeFileSync(
          join(root, "workbench/decisions/ADR-01.md"),
          "---\nsummary: A wide table.\n---\n\n# ADR-1: Wide table\n\n| " +
            columns.join(" | ") +
            " |\n| " +
            columns.map(() => "---").join(" | ") +
            " |\n| " +
            values.join(" | ") +
            " |\n",
        );
        await page.goto(base + "/records/demo:ADR-1");
        const table = page.getByRole("region", { name: "Document table", exact: true });
        for (const [role, name] of [
          ["columnheader", "Manager"],
          ["cell", "Development"],
        ] as const) {
          const cell = table.getByRole(role, { name, exact: true });
          assert.equal(
            await cell.evaluate((element) => {
              const text = element.ownerDocument.createRange();
              text.selectNodeContents(element);
              return text.getClientRects().length;
            }),
            1,
            `Keep the table word "${name}" on one line`,
          );
        }
        await table.focus();
        assert(
          await table.evaluate((element) => element.scrollWidth > element.clientWidth),
          "Wide table must scroll independently",
        );
        await page.keyboard.press("ArrowRight");
        await page.waitForFunction(() => (document.querySelector(".table-wrap")?.scrollLeft ?? 0) > 0);
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          "Wide document table overflows the page",
        );
        await page.goto(base + "/records/demo:CIT-0");
        const longTitle = "Unbroken title " + "W".repeat(400);
        writeFileSync(
          join(root, "workbench/citations/CIT-00.json"),
          JSON.stringify([
            {
              id: "demo-CIT-0",
              type: "article-journal",
              title: longTitle,
              author: [{ given: "Ada", family: "Lovelace" }],
              issued: { "date-parts": [[2026]] },
            },
          ]),
        );
        await refreshChangedDocument();
        await page.getByRole("heading", { name: longTitle, exact: true }).waitFor();
        assert(
          await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth),
          "Long record title overflows the narrow viewport",
        );
        await page.screenshot({ path: join(directory, "wrapping-mobile.png"), fullPage: true });
        await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
        await page.goto(base + "/reviews");
        await page.screenshot({ path: join(directory, "review-forced-colors.png"), fullPage: true });
        await page.keyboard.press("Tab");
        assert.equal(await page.locator(":focus").textContent(), "Skip to content");
      },
    },
    {
      name: BrowserScenario.Sources,
      run: async () => {
        await page.emulateMedia({ forcedColors: "none", reducedMotion: "no-preference" });
        await page.setViewportSize({ width: 1440, height: 1000 });
        const registry = join(root, "workbench/projects.toml");
        writeFileSync(
          registry,
          readFileSync(registry, "utf8").replace('id="demo"', 'id="demo"\nname="GraphAI"') +
            '\n[[project]]\nid="graphmp"\nname="GraphMP"\npath="packages/compute"\n[[project]]\nid="solver"\npath="packages/compute/src/solver"\n',
        );
        for (const [id, path] of [
          ["graphmp", "packages/compute"],
          ["solver", "packages/compute/src/solver"],
        ]) {
          mkdirSync(join(root, path ?? "", "workbench/tasks"), { recursive: true });
          writeFileSync(
            join(root, path ?? "", "workbench/tasks/TSK-00.md"),
            `---\nstatus: Planned\n---\n\n# TSK-0: ${id ?? ""} nested discovery token\n`,
          );
        }
        await page.goto(base + "/records?scope=solver&type=TSK");
        const breadcrumbs = page.getByRole("navigation", { name: "Breadcrumb", exact: true });
        await breadcrumbs.getByRole("link", { name: "solver", exact: true }).waitFor();
        assert.equal(await page.title(), "GraphAI · solver · Tasks");
        assert.deepEqual(await breadcrumbs.getByRole("link").allTextContents(), ["GraphAI", "GraphMP", "solver"]);
        const sources = page.getByRole("navigation", { name: "Record sources" });
        const parent = sources.getByRole("link", { name: "GraphMP", exact: true });
        await parent.focus();
        await page.keyboard.press("ArrowLeft");
        await sources.getByRole("link", { name: "solver", exact: true }).waitFor({ state: "hidden" });
        await page.keyboard.press("ArrowRight");
        await sources.getByRole("link", { name: "solver", exact: true }).waitFor();
        const name = await page.locator(".project-switch-name").boundingBox();
        const action = await page.locator(".project-switch-action").boundingBox();
        assert(
          name && action && action.x >= name.x + name.width && action.y < name.y + name.height,
          "Switch project must appear beside the project name",
        );
        assert.equal(await page.locator("#record-source").count(), 0);
        assert.equal(await page.locator("a.brand").count(), 0);
        const rootName = await sources.getByRole("link", { name: "GraphAI", exact: true }).boundingBox();
        const groupName = await sources.locator(".source-group-label").boundingBox();
        const collectionName = await sources.getByRole("link", { name: "company", exact: true }).boundingBox();
        assert(
          rootName &&
            groupName &&
            collectionName &&
            Math.abs(rootName.x - groupName.x) < 1 &&
            collectionName.x > groupName.x,
          "Root source labels must align and collection items must be nested",
        );
        assert.equal(await sources.getByRole("link", { name: "All sources", exact: true }).count(), 0);
        const disclosure = sources.getByRole("button", { name: "Toggle subprojects of GraphMP", exact: true });
        await disclosure.focus();
        const nestedTask = join(root, "packages/compute/src/solver/workbench/tasks/TSK-00.md");
        writeFileSync(nestedTask, readFileSync(nestedTask, "utf8") + "\nLive nested summary.\n");
        await page.getByText("Live nested summary.", { exact: true }).waitFor();
        assert.equal(await page.title(), "GraphAI · solver · Tasks");
        assert.equal(await page.locator(":focus").getAttribute("aria-label"), "Toggle subprojects of GraphMP");
        for (const label of ["Plans", "Work", "Reviews"]) {
          await page
            .getByRole("navigation", { name: "Main navigation" })
            .getByRole("link", { name: new RegExp(`^${label}\\b`) })
            .click();
          await page.getByRole("heading", { name: label, exact: true }).waitFor();
          assert.equal(new URL(page.url()).searchParams.get("scope"), "solver");
          assert.equal(await page.title(), `GraphAI · solver · ${label}`);
          await page.screenshot({ path: join(directory, `scoped-${label.toLowerCase()}.png`), fullPage: true });
        }
        await page.getByLabel("Search project records").fill("nested discovery token");
        await page.getByRole("button", { name: "Search", exact: true }).click();
        await page.getByRole("heading", { name: "TSK-0: graphmp nested discovery token", exact: true }).waitFor();
        await page.getByRole("heading", { name: "TSK-0: solver nested discovery token", exact: true }).waitFor();
        await page
          .getByRole("navigation", { name: "Record sources" })
          .getByRole("link", { name: "GraphMP", exact: true })
          .click();
        await page.screenshot({ path: join(directory, "source-hierarchy-desktop.png"), fullPage: true });
        assert(!(await page.getByRole("navigation", { name: "Record sources" }).innerText()).includes("packages"));
        await breadcrumbs.getByRole("link", { name: "GraphAI", exact: true }).click();
        await page.getByRole("heading", { name: "Charters", exact: true }).waitFor();
        assert.equal(await page.title(), "GraphAI · Charters");
        assert.equal(new URL(page.url()).searchParams.get("scope"), "demo");

        await page.goto(base + "/records/solver:TSK-0");
        await page.getByRole("button", { name: "Approve plan", exact: true }).click();
        await page.getByRole("heading", { name: "Work", exact: true }).waitFor();
        workbench("queue", "start", "solver:TSK-0");
        await page.goto(base + "/reviews?collection=company");
        const parentReviews = sources.getByRole("link", { name: "1 pending review in GraphAI/GraphMP", exact: true });
        assert.equal(await parentReviews.count(), 0);
        const sharedPolicy = "workbench/decisions/ADR-0Y.md";
        writeFileSync(
          join(root, sharedPolicy),
          "---\nsummary: Shared solver policy.\n---\n\n# ADR-Y: Solver policy\n\nShared policy for the solver.\n",
        );
        writeFileSync(
          nestedTask,
          readFileSync(nestedTask, "utf8") + "\n## Implementation account\n\nDelivered the shared solver policy.\n",
        );
        git(root, "add", sharedPolicy, nestedTask, registry);
        git(
          root,
          "commit",
          "-qm",
          "Deliver shared solver policy\n\nWorkbench-Provisional: true",
          "--",
          sharedPolicy,
          nestedTask,
          registry,
        );
        workbench("queue", "implemented", "solver:TSK-0", "--evidence", "Verified shared solver policy");
        await parentReviews.waitFor();
        await parentReviews.click();
        await page.waitForURL(
          (url) => url.pathname.endsWith("/reviews") && url.searchParams.get("scope") === "graphmp",
        );
        const group = page.locator('[data-task-group="task:solver:TSK-0"]');
        await group.waitFor();
        const scopedReviews = page.url();
        await page.goto(base + "/records/graphmp:TSK-0");
        await page.getByRole("button", { name: "Approve plan", exact: true }).click();
        await page.getByRole("heading", { name: "Work", exact: true }).waitFor();
        workbench("queue", "start", "graphmp:TSK-0");
        workbench("queue", "implemented", "graphmp:TSK-0", "--evidence", "Verified the earlier outcome");
        await page.goto(scopedReviews);
        await group.waitFor();
        await page.screenshot({ path: join(directory, "subproject-review-queue.png"), fullPage: true });
        await page
          .locator('[data-task-group="task:graphmp:TSK-0"]')
          .getByRole("link", { name: "TSK-0: graphmp nested discovery token", exact: true })
          .click();
        await page.locator('a[rel="next"]').click();
        await page.getByRole("button", { name: "Confirm new file", exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("path"), sharedPolicy);
        await page.getByRole("heading", { name: "demo:ADR-Y: Solver policy", level: 1, exact: true }).waitFor();
        assert.deepEqual(await breadcrumbs.getByRole("link").allTextContents(), [
          "GraphAI",
          "GraphMP",
          "Reviews",
          "TSK-0: solver nested discovery token",
        ]);
        assert.doesNotMatch(await page.locator(".commit-review-context").innerText(), /solver nested discovery token/);
        const reviewURL = page.url();
        await page.getByRole("link", { name: /^Commit [0-9a-f]{12}$/ }).click();
        await page.getByRole("heading", { name: "Deliver shared solver policy", level: 1, exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("scope"), "graphmp");
        await page.getByRole("navigation", { name: "Changed files", exact: true }).waitFor();
        assert.equal(await page.locator("form[data-review]").count(), 0);
        await page.goBack();
        await page.waitForURL(reviewURL);
        await page.getByRole("button", { name: "Confirm new file", exact: true }).waitFor();
        await page.locator('a[rel="next"]').click();
        await page.getByRole("heading", { name: "TSK-0: solver nested discovery token", exact: true }).waitFor();
        await page.locator('a[rel="prev"]').click();
        await page.getByRole("button", { name: "Confirm new file", exact: true }).waitFor();
        await page.locator('a[rel="prev"]').click();
        await page.getByRole("heading", { name: "TSK-0: graphmp nested discovery token", exact: true }).waitFor();
        await page.getByRole("button", { name: "Accept outcome", exact: true }).click();
        await page.waitForURL(reviewURL);
        await page.getByRole("button", { name: "Confirm new file", exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("scope"), "graphmp");
        assert.equal(new URL(page.url()).searchParams.get("task"), "solver:TSK-0");
        await page.reload();
        await page.getByRole("button", { name: "Confirm new file", exact: true }).click();
        await page.waitForURL(
          (url) =>
            url.pathname.endsWith("/records/solver:TSK-0") &&
            url.searchParams.get("scope") === "graphmp" &&
            url.searchParams.get("workflow") === "1",
        );
        await parentReviews.waitFor();
        await page.getByRole("heading", { name: "TSK-0: solver nested discovery token", exact: true }).waitFor();
        await page.getByRole("button", { name: "Accept outcome", exact: true }).click();
        await page.waitForURL(scopedReviews);
        assert.equal(await group.getByRole("link", { name: "ADR-Y: Solver policy", exact: true }).count(), 0);
        assert.equal(await parentReviews.count(), 0);
      },
    },
    {
      name: BrowserScenario.Demonstration,
      run: async () => {
        await page.emulateMedia({ forcedColors: "none", reducedMotion: "no-preference" });
        await page.setViewportSize({ width: 1440, height: 1000 });
        const origin = new URL(base).origin;
        const demonstration = origin + "/demonstration";
        await page.goto(origin + "/projects");
        await page.getByRole("button", { name: "Open demonstration", exact: true }).click();
        await page.waitForURL(demonstration + "/");
        await page.getByText("Demonstration", { exact: true }).waitFor();
        assert.equal(await page.locator(".project-switch").getAttribute("href"), "/projects");
        await page.setViewportSize({ width: 320, height: 844 });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "200%";
        });
        assert(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
          "Demo project controls overflow with enlarged text",
        );
        await page.screenshot({ path: join(directory, "demonstration-large-text.png"), fullPage: true });
        await page.evaluate(() => {
          document.documentElement.style.fontSize = "";
        });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.goto(demonstration + "/records?type=TSK");
        await page.locator('.task-tree .task-tree [data-record-id="demo:TSK-A"]').waitFor();
        await page.locator('.task-tree .task-tree [data-record-id="demo:TSK-6"]').waitFor();
        await page.locator('details[data-task-branch="demo:TSK-9"] > summary').click();
        assert.equal(await page.locator('.task-tree .task-tree [data-record-id="demo:TSK-A"]').isVisible(), false);
        await page.waitForURL(
          (url) =>
            (JSON.parse(url.searchParams.get("task_windows") ?? "{}") as Record<string, unknown>)["demo:TSK-9"] ===
            false,
        );
        await page.reload();
        assert.equal(await page.locator('details[data-task-branch="demo:TSK-9"]').getAttribute("open"), null);
        await page.locator('details[data-task-branch="demo:TSK-9"] > summary').click();
        await page.locator('.task-tree .task-tree [data-record-id="demo:TSK-A"]').waitFor();
        await page.screenshot({ path: join(directory, "demonstration-tasks.png"), fullPage: true });
        await page.goto(demonstration + "/records/demo:TSK-9");
        await page.getByRole("heading", { name: "Questions and confirmed constraints", exact: true }).waitFor();
        await page.getByRole("button", { name: "Approve plan", exact: true }).waitFor();
        await page.goto(demonstration + "/plans");
        assert.equal(await page.locator('main [data-task-node="demo:TSK-2"]').count(), 0);
        await page.getByRole("link", { name: "Bookmark notes for later reading", exact: true }).waitFor();
        await page.locator('main [data-task-node="demo:TSK-9"] > .task-tree > [data-task-node="demo:TSK-A"]').waitFor();
        await page.goto(demonstration + "/work");
        for (const state of ["Implementing", "Blocked", "Awaiting implementation"])
          await page.getByText(state, { exact: true }).first().waitFor();
        await page.getByText("Waiting for demo:TSK-5 (Approved)", { exact: true }).waitFor();
        assert.equal(await page.locator('main [data-task-node="demo:TSK-2"]').count(), 0);
        await page.screenshot({ path: join(directory, "demonstration-task-queue.png"), fullPage: true });
        await page.goto(demonstration + "/reviews");
        const revisedTask = page
          .getByRole("region", { name: "Awaiting approval" })
          .locator('[data-task-node="demo:TSK-2"]');
        await revisedTask.getByText("demo:TSK-2", { exact: true }).waitFor();
        const outcome = page.locator('[data-task-group="task:demo:TSK-7"]');
        const rows = outcome.locator("[data-task-group-items] > [data-task-node]");
        const first = await rows.nth(0).boundingBox(),
          last = await rows.nth(1).boundingBox();
        assert(first && last && Math.abs(last.y - first.y - first.height) < 1, "Review rows stack without a gap");
        assert.deepEqual(
          await rows
            .locator("[data-record-id]")
            .evaluateAll((items) => items.map((item) => item.getAttribute("data-record-id"))),
          ["demo:ADR-1", "demo:TSK-7"],
        );
        await page.screenshot({ path: join(directory, "demonstration-review-groups.png"), fullPage: true });
        await outcome.getByRole("link", { name: "ADR-1: Offline search and previews", exact: true }).click();
        await page.getByRole("button", { name: "Confirm changes", exact: true }).click();
        await page.waitForURL((url) => url.origin === origin && url.pathname === "/demonstration/records/demo:TSK-7");
        const [acceptance] = await Promise.all([
          page.waitForResponse(
            (response) => response.request().method() === "POST" && response.url().endsWith("/actions/task-state"),
          ),
          page.getByRole("button", { name: "Accept outcome", exact: true }).click(),
        ]);
        assert.equal(acceptance.status(), 200, "Task outcome acceptance succeeds");
        // Accepting the last item in this delivery advances to the next pending review.
        await page.waitForURL(
          (url) => url.origin === origin && url.pathname === "/demonstration/records/demo:ADR-0/review",
        );
        await page.locator("form[data-review]").waitFor();
        await page.goto(demonstration + "/reviews?scope=demo");
        assert.equal(await page.locator('[data-task-group="task:demo:TSK-7"]').count(), 0);
        await page.goto(demonstration + "/records/demo:TSK-7");
        await page.locator(".record-metadata").getByText("Accepted", { exact: true }).waitFor();
        await page.goto(demonstration + "/records?type=ADR");
        const card = page.locator('[data-record-id="demo:ADR-0"]');
        const paragraph = card.locator("p").first();
        const bounds = await paragraph.boundingBox();
        if (!bounds) throw new Error("Missing demonstration card summary");
        const listing = page.url();
        assert.equal(await card.getByRole("link", { name: "demo:ADR-0: Needs review", exact: true }).count(), 1);
        await page.mouse.move(bounds.x + 2, bounds.y + bounds.height / 2);
        await page.mouse.down();
        await page.mouse.move(bounds.x + Math.min(180, bounds.width - 2), bounds.y + bounds.height / 2, { steps: 12 });
        await page.mouse.up();
        assert((await page.evaluate(() => globalThis.getSelection()?.toString().length ?? 0)) > 0);
        assert.equal(page.url(), listing);
        await page.evaluate(() => globalThis.getSelection()?.removeAllRanges());
        await card.click({ position: { x: 8, y: 8 } });
        await page.locator("h1").filter({ hasText: "ADR-0" }).waitFor();
        await page.goto(demonstration + "/reviews");
        const queueLinks = page
          .getByRole("region", { name: "Awaiting acceptance" })
          .locator("article.record-row a[data-card-link]");
        const paths = await queueLinks.evaluateAll((links) =>
          links.map((link) => link.closest("[data-record-id]")?.getAttribute("data-record-id")),
        );
        assert.deepEqual(paths, ["demo:ADR-0", "demo:EXP-0"]);
        await page.goto(demonstration + "/records/demo:EXP-0");
        const evidence = await page.getByRole("link", { name: /observation\.txt/ }).boundingBox(),
          decision = await page.getByRole("link", { name: "Review outcome", exact: true }).boundingBox();
        assert(evidence && decision && decision.y < evidence.y, "Experiment outcome review precedes supporting files");
        await page.goto(demonstration + "/reviews");
        await page.getByRole("link", { name: "EXP-0: Warm index versus scanning notes", exact: true }).click();
        await page.getByRole("heading", { name: "Supporting files", exact: true }).waitFor();
        const supportingFile = page.locator('[data-review-file$="/observation.txt"]');
        assert.equal(await supportingFile.count(), 0);
        await page.getByRole("link", { name: "observation.txt", exact: true }).click();
        await supportingFile.locator("form[data-review]").waitFor();
        assert.match(await supportingFile.innerText(), /edited-note query/);
        await page.screenshot({ path: join(directory, "demonstration-experiment-review.png"), fullPage: true });
        await page.goto(demonstration + "/records?type=ADR");
        await page.getByRole("link", { name: "demo:ADR-0: Needs review", exact: true }).click();
        assert.equal(new URL(page.url()).searchParams.has("review_source"), false);
        assert.equal(await page.getByRole("link", { name: "Review staged contents", exact: true }).count(), 0);
        assert.equal(await page.getByRole("link", { name: /Switch to/ }).count(), 0);
        await page.getByRole("button", { name: "Confirm changes", exact: true }).click();
        await page.getByRole("heading", { name: "observation.txt", exact: true }).waitFor();
        await page.goto(demonstration + "/records?type=ADR");
        assert.equal(await page.getByRole("link", { name: "demo:ADR-0: Needs review", exact: true }).count(), 0);
        await page.goto(demonstration + "/collections");
        await page.getByRole("button", { name: "Prepare preview", exact: true }).click();
        await page.getByRole("button", { name: "Accept all", exact: true }).waitFor({ timeout: 30000 });
        await page.screenshot({ path: join(directory, "demonstration-collection.png"), fullPage: true });
        await page.locator(".project-switch").click();
        await page.waitForURL(origin + "/projects");
        await page.getByRole("heading", { name: "Projects", exact: true }).waitFor();
        assert.equal(await page.locator(".project-switch .badge").count(), 0);
      },
    },
  ];
}
