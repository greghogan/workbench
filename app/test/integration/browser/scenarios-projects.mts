import { BrowserScenario, type ScenarioContext } from "./browser-scenario.mjs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";

export function projectsScenarios({
  page,
  root,
  directory,
  base,
  refreshChangedDocument,
  documentNavigation,
}: ScenarioContext) {
  return [
    {
      name: BrowserScenario.Projects,
      run: async () => {
        const origin = new URL(base).origin;
        await page.goto(origin + "/projects");
        await page.getByRole("heading", { name: "Projects", exact: true }).waitFor();
        assert.deepEqual(await page.locator("table th").allTextContents(), ["Project", "Reviews", "Cache", "Actions"]);
        const cache = page.locator("button[data-cache-preview]").first();
        await cache.hover();
        const breakdown = page.locator(".cache-breakdown:popover-open");
        await breakdown.waitFor();
        assert.deepEqual(await breakdown.locator("dt").allTextContents(), [
          "Owned",
          "Eligible",
          "Retained",
          "Tools",
          "Shared",
          "Images",
        ]);
        await breakdown.getByRole("link", { name: "Cache details" }).hover();
        await breakdown.waitFor();
        await page.screenshot({ path: join(directory, "cache-breakdown.png"), fullPage: true });
        await page.keyboard.press("Escape");
        await breakdown.waitFor({ state: "hidden" });
        const viewport = page.viewportSize();
        await page.setViewportSize({ width: 390, height: 240 });
        await cache.click();
        await breakdown.waitFor();
        await page.waitForFunction(() => {
          const box = document.querySelector(".cache-breakdown:popover-open")?.getBoundingClientRect();
          return !!box && box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
        });
        const bounds = await breakdown.boundingBox();
        assert(
          bounds && bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= 390 && bounds.y + bounds.height <= 240,
          "Cache breakdown stays inside a narrow, short viewport",
        );
        await breakdown.getByRole("link", { name: "Cache details" }).focus();
        await page.keyboard.press("Escape");
        await breakdown.waitFor({ state: "hidden" });
        if (viewport) await page.setViewportSize(viewport);
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await breakdown.waitFor();
        await page.keyboard.press("Escape");
        await breakdown.waitFor({ state: "hidden" });
        assert.equal(
          await page
            .getByRole("navigation", { name: "Workbench", exact: true })
            .getByRole("link", { name: "Projects", exact: true })
            .getAttribute("aria-current"),
          "page",
        );
        await page.screenshot({ path: join(directory, "projects-desktop.png"), fullPage: true });
        await page.goto(origin + "/caches");
        await page.getByRole("heading", { name: "Shared tool installations", exact: true }).waitFor();
        assert.equal(
          await page
            .getByRole("navigation", { name: "Workbench", exact: true })
            .getByRole("link", { name: "Caches", exact: true })
            .getAttribute("aria-current"),
          "page",
        );
        const unknownRelease = await page.request.get(origin + "/caches/toolchains/upstream?tools=unknown-tool");
        assert.equal(unknownRelease.status(), 200);
        assert.deepEqual(await unknownRelease.json(), {
          "unknown-tool": { label: "—", description: "No upstream release source is configured." },
        });
        await page.route("**/caches/toolchains/upstream?*", async (route) => {
          await route.fulfill({
            json: {
              "workbench@git+https://workbench.example/browser-fixture.git": {
                label: "1.2.3",
                url: "https://workbench.example/browser-fixture/releases",
              },
            },
          });
        });
        await page.getByRole("link", { name: "Toolchains", exact: true }).click();
        await page.getByRole("heading", { name: "Toolchains", exact: true }).waitFor();
        const pins = page.getByRole("main").getByRole("link", { name: "Workbench", exact: true });
        await pins.waitFor();
        assert.equal(await pins.getAttribute("aria-expanded"), "false");
        await page.getByRole("link", { name: "1.2.3", exact: true }).waitFor();
        const report = page.getByRole("table", { name: "Toolchains", exact: true });
        await report.getByRole("rowheader", { name: "JavaScript and TypeScript", exact: true }).waitFor();
        await report.getByRole("rowheader", { name: "General tools", exact: true }).waitFor();
        const projectsSort = report.getByRole("link", { name: "Projects", exact: true });
        await projectsSort.click();
        assert.equal(
          await report.getByRole("columnheader", { name: "Projects", exact: true }).getAttribute("aria-sort"),
          "descending",
        );
        assert.equal(await report.locator(".tool-pin-summary").first().getAttribute("id"), "workbench");
        assert.equal(await report.locator(".toolchain-group").count(), 0);
        const chromium = await report.getByRole("link", { name: "chromium-headless-shell", exact: true }).boundingBox();
        const firstCount = await report.locator("#chromium-headless-shell td").first().boundingBox();
        const otherCount = await report.locator("#workbench td").first().boundingBox();
        assert(chromium && firstCount && otherCount);
        assert(chromium.x + chromium.width <= firstCount.x, "The widest tool name fits before the next column");
        assert.equal(firstCount.x, otherCount.x, "Numeric columns align across tool rows");
        await pins.click();
        await page.getByRole("table", { name: "Workbench executable pins", exact: true }).waitFor();
        assert.equal(await pins.getAttribute("aria-expanded"), "true");
        await page.getByText("a".repeat(40), { exact: true }).waitFor();
        if (viewport) {
          await page.setViewportSize({ width: 1440, height: 900 });
          const brand = await page.locator(".hub-header .brand").boundingBox();
          const primary = await page.getByRole("navigation", { name: "Workbench", exact: true }).boundingBox();
          const heading = await page.getByRole("heading", { name: "Toolchains", exact: true }).boundingBox();
          assert(brand && primary && heading, "The hub shows its brand, navigation, and heading");
          assert.equal(brand.x, heading.x, "The header and report share the content edge");
          assert(primary.x - (brand.x + brand.width) <= 32, "Primary navigation sits beside the brand");
          assert(brand.x > 100, "The full page is centered within a readable desktop width");
          await page.screenshot({ path: join(directory, "toolchain-pins-desktop.png"), fullPage: true });
          await page.setViewportSize({ width: 390, height: 900 });
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            "The expanded toolchain pins table stays inside the page on narrow screens",
          );
          await page.screenshot({ path: join(directory, "toolchain-pins-narrow.png"), fullPage: true });
          await page.setViewportSize(viewport);
        }
        await report.getByRole("link", { name: "Tool", exact: true }).click();
        await report.getByRole("rowheader", { name: "JavaScript and TypeScript", exact: true }).waitFor();
        await report.getByRole("rowheader", { name: "General tools", exact: true }).waitFor();
        assert.equal(await page.getByRole("checkbox", { name: "Multiple pins only" }).count(), 0);
        assert.equal(await page.getByRole("textbox", { name: "Tool", exact: true }).count(), 0);
        const recovered = await page.goto(
          origin +
            "/caches/toolchains?group=language&tool=workbench&multiple=1&sort=projects&order=desc&expand=workbench",
        );
        assert.equal(recovered?.status(), 200);
        assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), {
          sort: "projects",
          order: "desc",
          expand: "workbench",
        });
        assert.equal(await pins.getAttribute("aria-expanded"), "true");
        assert.equal(await report.locator(".toolchain-group").count(), 0);
        await page.unroute("**/caches/toolchains/upstream?*");
        await page.goto(base + "/records/demo:TSK-0?view=read&obsolete=1");
        assert.equal(page.url(), base + "/records/demo:TSK-0?view=read");
        const reference = page.getByRole("link", { name: "the governing decision", exact: true });
        await reference.focus();
        await page.getByRole("tooltip").waitFor();
        assert.match(
          await page.getByRole("tooltip").innerText(),
          /demo:ADR-0[\s\S]*Authoritative files[\s\S]*Preserve authoritative files/,
        );
        await page.keyboard.press("Escape");
        await page.getByRole("tooltip").waitFor({ state: "hidden" });
        await reference.blur();
        await reference.hover();
        await page.getByRole("tooltip").waitFor();
        await page.screenshot({ path: join(directory, "reference-preview.png"), fullPage: true });
        await page.keyboard.press("Escape");
        const implicit = page.locator('.document a[data-record-reference="demo:ADR-0"]').filter({ hasText: /^ADR-0$/ });
        await implicit.hover();
        await page.getByRole("tooltip").waitFor();
        assert.match(await page.getByRole("tooltip").innerText(), /demo:ADR-0[\s\S]*Authoritative files/);
        await page.keyboard.press("Escape");
        for (const width of [1440, 390]) {
          await page.setViewportSize({ width, height: 1000 });
          await documentNavigation();
          await page.screenshot({ path: join(directory, `record-navigation-${String(width)}.png`), fullPage: true });
        }
        const task = join(root, "workbench/tasks/TSK-00.md");
        const initial = readFileSync(task, "utf8");
        try {
          writeFileSync(
            task,
            initial +
              "\n" +
              Array.from({ length: 60 }, (_, index) => `Long document paragraph ${String(index)}.\n\n`).join(""),
          );
          await refreshChangedDocument();
          await page.getByText("Long document paragraph 59.", { exact: true }).waitFor();
          const content = await documentNavigation();
          assert(content.height > 1500, "The long document extends beyond the viewport");
          await page.evaluate(
            (y) => {
              window.scrollTo(0, y);
            },
            content.y + content.height / 2,
          );
          for (const icon of await page.locator(".record-step svg").all()) {
            const bounds = await icon.boundingBox();
            assert(
              bounds && bounds.y >= 0 && bounds.y + bounds.height <= 1000,
              "Navigation arrows remain visible while scrolling",
            );
          }
          await page.screenshot({ path: join(directory, "record-navigation-long.png"), fullPage: false });
        } finally {
          writeFileSync(task, initial);
        }
      },
    },
    {
      name: BrowserScenario.Search,
      run: async () => {
        await page.goto(base);
        await page.getByRole("heading", { name: "Charters", exact: true }).waitFor();
        assert.equal(await page.locator(".metric,.metrics").count(), 0);
        assert.equal(await page.locator('.sidebar a[href="/projects"]').count(), 0);
        assert.equal(await page.locator("[data-preview-error]").count(), 0);
        const summary = page.locator('[data-record-id="demo:CHARTER"] p').first();
        assert.equal(await summary.locator("xpath=ancestor::a").count(), 0);
        await page.getByRole("link", { name: /Switch project/ }).click();
        await page.getByRole("heading", { name: "Projects", exact: true }).waitFor();
        await page.goto(base);
        await page.screenshot({ path: join(directory, "charters-desktop.png"), fullPage: true });
        assert.equal(await page.getByLabel("Record type", { exact: true }).inputValue(), "");
        await page.getByLabel("Search project records").fill("distinctive search phrase");
        await page.getByLabel("Record type", { exact: true }).selectOption("TSK");
        await page.getByRole("button", { name: "Search", exact: true }).click();
        await page.getByRole("heading", { name: "TSK-0: Inspect the interface", exact: true }).waitFor();
        assert.equal(new URL(page.url()).searchParams.get("type"), "TSK");
        assert.equal(await page.locator('main input[name="q"],main select[name="type"]').count(), 0);
        assert.equal(await page.getByLabel("Search project records").inputValue(), "distinctive search phrase");
        await page.getByLabel("Record type", { exact: true }).selectOption("ADR");
        await page.getByRole("button", { name: "Search", exact: true }).click();
        await page.getByText("No matching records.", { exact: true }).waitFor();
        await page.getByLabel("Record type", { exact: true }).selectOption("");
        await page.getByRole("button", { name: "Search", exact: true }).click();
        await page.getByRole("heading", { name: "TSK-0: Inspect the interface", exact: true }).waitFor();
        await page.goto(base + "/records/demo:ADR-0");
        await page.getByText("Working-only phrase.", { exact: true }).waitFor();
        await page.getByRole("link", { name: "Changes", exact: true }).click();
        await page.getByRole("button", { name: "Side-by-side", exact: true }).click();
        assert(await page.locator(".document-diff.split").count());
        for (const layout of ["unified", "split"] as const) {
          await page
            .getByRole("button", { name: layout === "split" ? "Side-by-side" : "Unified", exact: true })
            .click();
          const spacing = await page
            .locator(".document-diff .record-metadata")
            .first()
            .evaluate((metadata) => {
              const field = metadata.lastElementChild;
              if (!field) throw new Error("Missing summary field");
              return {
                gap: metadata.getBoundingClientRect().bottom - field.getBoundingClientRect().bottom,
                line: Number.parseFloat(globalThis.getComputedStyle(field).lineHeight),
              };
            });
          assert(spacing.gap <= spacing.line, "The summary divider should sit within one line of its content");
          await page.screenshot({ path: join(directory, `adr-diff-${layout}.png`), fullPage: true });
        }
        await page.screenshot({ path: join(directory, "adr-diff-desktop.png"), fullPage: true });
      },
    },
  ];
}
