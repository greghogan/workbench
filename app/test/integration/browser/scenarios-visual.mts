import { comparisonCookie, BrowserScenario, type ScenarioContext } from "./browser-scenario.mjs";
import { accessibilityEvidence } from "./web-accessibility.mjs";
import axe from "axe-core";
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { required } from "../../../src/core/runtime/values.mjs";
import assert from "node:assert/strict";

export function visualScenarios({
  page,
  browserVersion,
  newContext,
  root,
  adr,
  directory,
  base,
  git,
  distribution,
}: ScenarioContext) {
  return [
    {
      name: BrowserScenario.Diagrams,
      run: async () => {
        const requests: string[] = [];
        const record = join(root, "workbench/decisions/ADR-0Z.md");
        const files = join(root, "workbench/decisions/ADR-0Z");
        let releaseMedia: () => void = () => undefined;
        const rendering = new Promise<void>((resolve) => {
          releaseMedia = resolve;
        });
        let delayMedia = false;
        const graph =
          "flowchart LR\n  Profile[Artifact profile] --> Toolchain[Toolchain artifact]\n  Toolchain --> CI[CI with separately acquired project dependencies]\n  Toolchain --> Development[Offline development artifact]\n  Toolchain --> Release[Application release artifact]\n  Development --> Verify[Verify actual outputs and intended use]\n  Release --> Verify\n  Verify --> Deliver[Export, transfer, import, or publish]\n";
        const unsafe =
          "flowchart LR\n  A[\"<img src='https://example.invalid/leak' onerror='alert(1)'>\"] --> B[Safe]\n";
        const contents =
          "---\nsummary: Workflow diagrams.\n---\n\n# ADR-Z: Workflow diagrams\n\n![Workflow notes](ADR-0Z/notes.svg)\n\n## Artifact workflow\n\n```mermaid\n" +
          graph +
          "```\n\n## Invalid diagram\n\n```mermaid\nflowchart LR\n  A[Unclosed\n```\n\n## Untrusted labels\n\n```mermaid\n" +
          unsafe +
          "```\n\n" +
          "These steps apply to every artifact profile in the reference project.\n\n".repeat(8) +
          "## Reading position\n\n" +
          "Follow the artifact preparation and delivery workflow.\n\n".repeat(28);
        await page.route("**/*", async (route) => {
          const url = route.request().url();
          requests.push(url);
          assert(
            url.startsWith("blob:") || new URL(url).origin === new URL(base).origin,
            "Diagrams work without external requests",
          );
          if (delayMedia && (url.includes("/assets/diagrams.html") || url.includes("notes.svg"))) await rendering;
          await route.continue();
        });
        try {
          await page.goto(base + "/records/demo:ADR-0");
          assert(
            !requests.some((url) => url.includes("/assets/diagrams.html")),
            "Ordinary pages do not load the renderer",
          );
          mkdirSync(files, { recursive: true });
          writeFileSync(
            join(files, "notes.svg"),
            '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 400"><title>Workflow notes</title></svg>',
          );
          writeFileSync(record, contents);
          delayMedia = true;
          await page.goto(base + "/records/demo:ADR-Z", { waitUntil: "domcontentloaded" });
          const position = page.getByRole("heading", { name: "Reading position" });
          const notes = page.getByRole("img", { name: "Workflow notes" });
          assert.equal(await notes.getAttribute("width"), "200");
          assert.equal(await notes.getAttribute("height"), "400");
          await page.getByRole("button", { name: "Diagram", exact: true }).first().waitFor();
          await position.evaluate((node) => {
            window.scrollBy(0, node.getBoundingClientRect().top - 160);
          });
          const before = await position.evaluate((node) => node.getBoundingClientRect().top);
          assert(Math.abs(before - 160) < 2);
          assert(
            await page
              .locator("[data-diagram-comparison]")
              .evaluateAll((diagrams) => diagrams.every((diagram) => diagram.getBoundingClientRect().bottom <= 0)),
            "The reader has scrolled past the diagrams before they render",
          );
          releaseMedia();
          await notes.evaluate((node) => (node as HTMLImageElement).decode());
          await page.locator(".diagram-viewport img").nth(1).waitFor();
          const after = await position.evaluate((node) => node.getBoundingClientRect().top);
          assert(
            Math.abs(after - before) < 2,
            `Late SVG and Mermaid rendering moved the reading position from ${String(before)} to ${String(after)}`,
          );
          const diagrams = page.locator("[data-diagram-comparison]");
          await diagrams.nth(1).locator("output").filter({ hasText: "source is shown" }).waitFor();
          assert.equal(await page.locator(".diagram-renderer").count(), 1, "One renderer serves all diagrams");
          assert.equal(await page.locator(".diagram-renderer").getAttribute("sandbox"), "allow-scripts");
          assert.equal(await page.locator(".diagram-viewport img").count(), 2);
          assert(
            (await page.locator(".diagram-viewport img").first().getAttribute("alt"))?.includes("Artifact profile"),
          );
          assert(
            await page
              .locator(".diagram-viewport img")
              .first()
              .evaluate((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 1),
          );
          assert.equal(await diagrams.nth(1).locator("output").textContent(), "Diagram unavailable; source is shown.");
          assert.equal(
            await page
              .locator(".diagram-renderer")
              .evaluate((frame) => frame instanceof HTMLIFrameElement && frame.contentDocument === null),
            true,
            "The renderer cannot access the parent document",
          );
          await diagrams.first().getByRole("button", { name: "Source", exact: true }).click();
          assert.equal(await diagrams.first().locator("[data-diagram-source] pre").textContent(), graph);
          assert(await diagrams.first().locator("[data-diagram-graphics]").isHidden());
          await diagrams.first().getByRole("button", { name: "Diagram", exact: true }).click();
          assert(await diagrams.first().locator("[data-diagram-source]").isHidden());
          await diagrams.nth(1).getByRole("button", { name: "Retry diagram" }).click();
          await diagrams.nth(1).locator("output").filter({ hasText: "source is shown" }).waitFor();
          await page.screenshot({ path: join(directory, "diagrams.png"), fullPage: true });
          await page.evaluate(axe.source);
          const accessibility = await page.evaluate<import("axe-core").AxeResults>("axe.run(document)");
          writeFileSync(join(directory, "diagrams-accessibility.json"), JSON.stringify(accessibility, null, 2));
          assert.deepEqual(
            accessibility.violations,
            [],
            "Diagram accessibility violations; see diagrams-accessibility.json",
          );
          await page.setViewportSize({ width: 375, height: 800 });
          assert(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
            "Wide diagrams scroll within the document",
          );
          const plain = await newContext({ javaScriptEnabled: false });
          try {
            const fallback = await plain.newPage();
            await fallback.goto(base + "/records/demo:ADR-Z");
            assert.equal(await fallback.locator("[data-diagram-source] code").first().textContent(), graph);
            assert.equal(await fallback.getByRole("button", { name: "Diagram", exact: true }).count(), 0);
            assert.equal(await fallback.locator(".diagram-renderer").count(), 0);
          } finally {
            await plain.close();
          }
          git(root, "add", "workbench/decisions/ADR-0Z.md", "workbench/decisions/ADR-0Z");
          git(root, "commit", "-qm", "Diagram fixture");
          writeFileSync(record, contents.replace("Toolchain artifact", "Prepared toolchain"));
          for (const layout of ["unified", "split"]) {
            await comparisonCookie(page, base, layout);
            await page.goto(base + "/records/demo:ADR-Z/review");
            const comparison = page.locator(".document-diff"),
              removed = comparison.locator(".diagram-removed"),
              added = comparison.locator(".diagram-added"),
              paired = comparison
                .locator("[data-diagram-comparison]")
                .filter({ has: page.locator(".diagram-removed,.diagram-added") });
            await removed.locator("img").waitFor();
            await added.locator("img").waitFor();
            assert.equal(await removed.count(), 1);
            assert.equal(await added.count(), 1);
            assert.equal(await paired.getByRole("group", { name: "Diagram view" }).count(), 1);
            assert((await removed.locator("img").getAttribute("alt"))?.includes("Toolchain artifact"));
            assert((await added.locator("img").getAttribute("alt"))?.includes("Prepared toolchain"));
            await paired.getByRole("button", { name: "Source", exact: true }).click();
            assert(await removed.isHidden());
            assert(await added.isHidden());
            assert.equal(await comparison.locator("del").textContent(), "Toolchain artifact");
            assert.equal(await comparison.locator("ins").textContent(), "Prepared toolchain");
            await paired.getByRole("button", { name: "Diagram", exact: true }).click();
            assert(await removed.isVisible());
            assert(await added.isVisible());
            assert(
              await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
              "Diagram comparisons remain within the page on narrow screens",
            );
            await page.evaluate(axe.source);
            const checked = await page.evaluate<import("axe-core").AxeResults>("axe.run(document)");
            writeFileSync(join(directory, `diagrams-${layout}-accessibility.json`), JSON.stringify(checked, null, 2));
            assert.deepEqual(checked.violations, [], `Diagram ${layout} accessibility violations`);
            await page.screenshot({ path: join(directory, `diagrams-${layout}.png`), fullPage: true });
            await page.getByRole("button", { name: "Start review", exact: true }).click();
            const whole = page.getByLabel("Whole-document comments", { exact: true });
            await whole.waitFor();
            const image = (layout === "split" ? removed : added).locator("img");
            await image.click();
            const passage = page.getByLabel("Passage comment", { exact: true });
            await passage.waitFor();
            assert(await passage.evaluate((node) => node === document.activeElement));
            const selected = await page.locator('form[data-reading-form] input[name="passage"]').inputValue();
            assert(
              selected.includes(layout === "split" ? "Toolchain artifact" : "Prepared toolchain"),
              "Comment uses the clicked diagram version",
            );
            await passage.fill("Check the rendered workflow.");
            await page.locator("[data-reading-editor]").getByRole("button", { name: "Add comment" }).click();
            await page.getByText("Check the rendered workflow.", { exact: true }).first().waitFor();
            await page.getByRole("button", { name: "Clear review", exact: true }).click();
            await whole.waitFor({ state: "hidden" });
          }
        } finally {
          releaseMedia();
          await page.unroute("**/*");
        }
      },
    },
    {
      name: BrowserScenario.Performance,
      run: async () => {
        // Playwright disables Chromium's cache while intercepting authentication challenges.
        // The browser has signed in and can now use its native credentials and cache.
        await page.context().setHTTPCredentials(null);
        const samples: { name: string; durationMs: number; ttfbMs: number; timing: string | undefined }[] = [];
        const navigate = async (name: string, path: string) => {
          const response = await page.goto(base + path, { waitUntil: "load" });
          assert.equal(response?.status(), 200);
          const navigation = await page.evaluate(() => {
            const timing = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
            return { durationMs: timing.loadEventEnd, ttfbMs: timing.responseStart };
          });
          samples.push({ name, ...navigation, timing: response.headers()["server-timing"] });
        };
        await navigate("first-project-record", "/records/demo:ADR-0");
        for (const [name, path] of [
          ["record", "/records/demo:ADR-0"],
          ["unified-review", "/records/demo:ADR-0/review"],
          ["split-review", "/records/demo:ADR-0/review"],
        ] as const) {
          await comparisonCookie(page, base, name === "split-review" ? "split" : "unified");
          for (let run = 0; run < 5; run++) await navigate(name, path);
        }
        const resources = await page.evaluate(() =>
          performance
            .getEntriesByType("resource")
            .filter((entry) => /\/assets\/(style\.css|client\.js)\?v=/.test(entry.name))
            .map((entry) => ({ name: entry.name, bytes: (entry as PerformanceResourceTiming).transferSize })),
        );
        assert.equal(resources.length, 2);
        assert(
          resources.every((entry) => entry.bytes === 0),
          "Unchanged assets are served from the browser cache",
        );
        const concurrent = await page.evaluate(
          async (paths) =>
            Promise.all(
              paths.map(async (path) => {
                const started = performance.now();
                const response = await fetch(path);
                const text = await response.text();
                if (!response.ok || !text.includes("Working-only phrase")) throw new Error("Concurrent review failed");
                return { durationMs: performance.now() - started, timing: response.headers.get("server-timing") };
              }),
            ),
          Array.from({ length: 4 }, () => base + "/records/demo:ADR-0/review"),
        );
        const summarize = (values: number[]) => {
          const sorted = [...values].sort((a, b) => a - b),
            middle = Math.floor(sorted.length / 2);
          return {
            count: sorted.length,
            medianMs:
              sorted.length % 2
                ? required(sorted[middle], "Missing middle timing")
                : (required(sorted[middle - 1], "Missing adjacent timing") +
                    required(sorted[middle], "Missing middle timing")) /
                  2,
            minMs: required(sorted[0], "Missing minimum timing"),
            maxMs: required(sorted.at(-1), "Missing maximum timing"),
          };
        };
        writeFileSync(adr, readFileSync(adr, "utf8") + "\nFresh content invalidates the document cache.\n");
        await comparisonCookie(page, base, "unified");
        await navigate("changed-review", "/records/demo:ADR-0/review");
        await page.getByText("Fresh content invalidates the document cache.", { exact: true }).waitFor();
        writeFileSync(
          join(directory, "performance.json"),
          JSON.stringify(
            {
              version: 2,
              kind: "workbench-web-performance",
              environment: {
                platform: process.platform,
                arch: process.arch,
                node: process.version,
                browser: browserVersion,
                userAgent: await page.evaluate(() => navigator.userAgent),
              },
              workload: {
                name: "document-navigation",
                version: 1,
                records: readdirSync(join(root, "workbench"), { recursive: true }).filter((name) =>
                  /(?:ADR|TSK|EXP|ENV|CIT|REL)-[^/]+\.(md|json)$/.test(String(name)),
                ).length,
                warmSamples: 5,
                concurrentReaders: concurrent.length,
              },
              summary: Object.fromEntries(
                [...new Set(samples.map((sample) => sample.name))].map((name) => [
                  name,
                  summarize(samples.filter((sample) => sample.name === name).map((sample) => sample.durationMs)),
                ]),
              ),
              samples,
              concurrent,
              concurrentSummary: summarize(concurrent.map((sample) => sample.durationMs)),
              resources,
              note: "Advisory timings include browser and instrumentation cost; behavioral checks verify cache reuse and content freshness.",
            },
            null,
            2,
          ),
        );
      },
    },
    {
      name: BrowserScenario.Accessibility,
      run: async () => accessibilityEvidence(page, base, directory, distribution),
    },
  ];
}
