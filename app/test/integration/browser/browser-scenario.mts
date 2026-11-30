import { setTimeout as pause } from "node:timers/promises";
import type { BrowserContext, BrowserContextOptions, Locator, Page } from "playwright-core";
import assert from "node:assert/strict";
export const BrowserScenario = {
  Diagrams: "Offline Mermaid diagrams and safe source fallback",
  Accessibility: "Automated accessibility evidence",
  Projects: "Projects dashboard, cache inventory, and accessible reference previews",
  Search: "Search and ADR differences",
  Paragraphs: "Paragraph differences ignore soft wrapping",
  Reviews: "Drafts and record review",
  Charters: "Charter authorship in the browser",
  Comments: "Document comments, clipboard, and explicit refresh",
  Collections: "Collection preview and adaptations",
  Compatibility: "Policy incompatibility proposals in the unified review queue",
  Metadata: "Bibliographic and record metadata",
  Citations: "Retained citation documents",
  Performance: "Document loading performance",
  Tasks: "Human task decisions and local execution queue",
  Windows: "Incremental record windows",
  Live: "Live updates and focus",
  Responsive: "Narrow windows and accessibility preferences",
  Sources: "Nested project names, source hierarchy, and global search",
  Demonstration: "Isolated demonstration and bundled collection preview",
} as const;
export interface BrowserScenarioContext {
  distribution: string;
  page: Page;
  browserVersion: string;
  newContext: (options?: BrowserContextOptions) => Promise<BrowserContext>;
  root: string;
  provider: string;
  commit: string;
  adr: string;
  staged: string;
  directory: string;
  base: string;
  git: (where: string, ...args: string[]) => string;
  workbench: (...args: string[]) => string;
}

export function scenarioContext(context: BrowserScenarioContext) {
  const { page, newContext } = context;
  const refreshChangedDocument = async () => {
    const notice = page.locator("#live-status");
    await notice.getByText("File changed on disk. Refresh to view the latest version.", { exact: true }).waitFor();
    await notice.getByRole("link", { name: "Refresh", exact: true }).click();
  };
  const waitForFixturePage = async (url: string, find: (probe: Page) => Locator) => {
    // Observe the server snapshot without submitting the enhanced review-preparation form.
    const plain = await newContext({ javaScriptEnabled: false });
    try {
      const probe = await plain.newPage();
      const expected = find(probe);
      const deadline = performance.now() + 30_000;
      do {
        const response = await probe.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: Math.max(1, deadline - performance.now()),
        });
        if (response?.ok() && (await expected.count()) > 0) return;
        await pause(150);
      } while (performance.now() < deadline);
      throw new Error(`Timed out waiting for ${expected.toString()} at ${url}`);
    } finally {
      await plain.close();
    }
  };
  const documentNavigation = async () => {
    const content = await page.locator(".record-pane-content > .panel").first().boundingBox();
    assert(content, "The document pane is visible");
    const controls = await page.locator(".record-step").all();
    assert.equal(controls.length, 2);
    for (const [index, control] of controls.entries()) {
      const bounds = await control.boundingBox();
      assert(bounds, "The navigation control is visible");
      assert(Math.abs(bounds.y - content.y) <= 1, "Navigation starts at the document panel's top edge");
      assert(
        Math.abs(bounds.y + bounds.height - content.y - content.height) <= 1,
        "Navigation ends at the document panel's bottom edge",
      );
      assert(
        index === 0 ? bounds.x + bounds.width <= content.x + 1 : bounds.x >= content.x + content.width - 1,
        "Navigation stays beside the document",
      );
    }
    return content;
  };

  return { ...context, refreshChangedDocument, waitForFixturePage, documentNavigation };
}
export type ScenarioContext = ReturnType<typeof scenarioContext>;

/** Seed the session for screenshots and cold navigation without embedding preferences in document links. */
export async function comparisonCookie(page: Page, base: string, mode: string) {
  await page.context().addCookies([{ name: "workbench-layout", value: mode, url: new URL(base).origin + "/" }]);
}
