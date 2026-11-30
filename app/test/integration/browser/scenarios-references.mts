import { BrowserScenario, type ScenarioContext } from "./browser-scenario.mjs";
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { brotliCompressSync } from "node:zlib";
import { citationPdf, citationImage } from "../../../src/core/verification/document-fixtures.mjs";
import { join } from "node:path";
import assert from "node:assert/strict";

export function referencesScenarios({
  page,
  root,
  provider,
  commit,
  adr,
  directory,
  base,
  git,
  refreshChangedDocument,
  waitForFixturePage,
}: ScenarioContext) {
  return [
    {
      name: BrowserScenario.Collections,
      run: async () => {
        await page.goto(base + "/collections");
        await page.getByLabel("Git repository", { exact: true }).fill(provider);
        await page.getByLabel("Full immutable Git commit").fill(commit);
        await page.getByLabel("Audience", { exact: true }).selectOption("public");
        await page.getByRole("button", { name: "Prepare preview", exact: true }).click();
        await page.waitForURL(/collection-proposal/, { timeout: 30000 });
        assert(!existsSync(join(root, "workbench/collections/company")));
        await page.screenshot({ path: join(directory, "collection-preview-desktop.png"), fullPage: true });
        await page.getByRole("button", { name: "Adopt for review", exact: true }).click();
        await page.waitForURL(base + "/reviews?collection_applied=company", { timeout: 30000 });
        const applicationResult = page.getByLabel("Collection application result");
        await applicationResult.waitFor();
        assert.match(await applicationResult.innerText(), /Project context synchronized and validation passed\./);
        await page.locator('main a[data-card-link][href*="/records/company:ADR-0/review"]').waitFor();
        assert(existsSync(join(root, "workbench/collections/company/decisions/ADR-00.md")));
        await page.goto(base + "/records?type=ADR");
        assert.equal(await page.locator('#record-list [data-record-id="company:ADR-0"]').count(), 0);
        await page
          .getByRole("navigation", { name: "Record sources" })
          .getByRole("link", { name: "company", exact: true })
          .click();
        await page.waitForURL(/collection=company/);
        assert.equal(await page.locator('#record-list [data-record-id="demo:ADR-0"]').count(), 0);
        await page.locator('#record-list [data-record-id="company:ADR-0"]').waitFor();
        const adapted = join(root, "workbench/collections/company/decisions/ADR-00.md");
        writeFileSync(adapted, readFileSync(adapted, "utf8") + "\nA committed project adaptation.\n");
        git(root, "add", "workbench/collections/company");
        git(root, "commit", "-qm", "Adapted fixture");
        const changes = base + "/records/company:ADR-0?view=changes";
        await waitForFixturePage(base + "/records/company:ADR-0?view=read", (probe) =>
          probe.getByText("A committed project adaptation.", { exact: true }),
        );
        // The reviewed comparison may still reflect an earlier commit after the working text is visible.
        await waitForFixturePage(changes + "&baseline=reviewed", (probe) =>
          probe.getByText("No changes.", { exact: true }),
        );
        await page.goto(changes);
        await page
          .getByText("Pinned upstream → project copy (working file). This includes committed adaptations.", {
            exact: true,
          })
          .waitFor();
        await page
          .locator(".badge")
          .filter({ hasText: /^Adapted$/ })
          .waitFor();
        assert.equal(
          await page
            .locator(".badge")
            .filter({ hasText: /^Adapted$/ })
            .count(),
          1,
        );
        await page.getByRole("link", { name: "Compare with reviewed record", exact: true }).click();
        await page.getByText("No changes.", { exact: true }).waitFor();
        assert.equal(await page.getByRole("link", { name: "Changes", exact: true }).count(), 1);
        await page.getByRole("link", { name: "Compare with pinned upstream", exact: true }).waitFor();
        await page
          .getByRole("navigation", { name: "Record sources" })
          .getByRole("link", { name: "demo", exact: true })
          .click();
        await page.waitForURL(
          (url) => !url.searchParams.has("collection") || url.searchParams.get("collection") === "",
        );
      },
    },
    {
      name: BrowserScenario.Compatibility,
      run: async () => {
        await page.goto(base + "/reviews");
        await page
          .locator("[data-compatibility-item]")
          .getByRole("link", { name: "Resolve policy incompatibilities" })
          .click();
        await page.waitForURL((url) => url.searchParams.get("compatibility") === "1");
        await page.getByRole("heading", { name: "Proposed resolution", exact: true }).waitFor();
        assert.deepEqual(await page.locator("main .actions button").allTextContents(), [
          "Dismiss finding",
          "Approve resolution",
        ]);
        await page.getByText("Permit the host scheduler to wrap project build commands.", { exact: true }).waitFor();
        assert.equal(await page.locator('a[href*="/records/hostrules:ADR-0"]').count(), 1);
        await page.screenshot({ path: join(directory, "compatibility-proposal.png"), fullPage: true });
        const before = readFileSync(adr, "utf8");
        await page.getByRole("button", { name: "Approve resolution", exact: true }).click();
        await page.waitForURL((url) => !url.searchParams.has("compatibility"));
        assert.equal(readFileSync(adr, "utf8"), before);
        await page.goto(base + "/reviews");
        assert.equal(await page.locator("[data-compatibility-item]").count(), 0);
        await page.goto(base + "/collections");
        await page
          .getByText("Approved resolutions await policy changes and a fresh agent assessment.", { exact: true })
          .waitFor();
        await page.getByRole("link", { name: "Inspect compatibility", exact: true }).click();
        await page.getByText("Resolution approved", { exact: true }).waitFor();
        assert.equal(await page.getByRole("button", { name: "Approve resolution", exact: true }).count(), 0);
      },
    },
    {
      name: BrowserScenario.Metadata,
      run: async () => {
        await page.goto(base + "/records/demo:CIT-0");
        await page.getByRole("heading", { name: "Authors", exact: true }).waitFor();
        await page.getByText("Ada Lovelace", { exact: true }).waitFor();
        await page.getByText("2026-11-08", { exact: true }).waitFor();
        assert.equal(await page.getByText("Date parts", { exact: true }).count(), 0);
        await page.screenshot({ path: join(directory, "citation-desktop.png"), fullPage: true });
        const citationPath = join(root, "workbench/citations/CIT-00.json");
        const bibliography = JSON.parse(readFileSync(citationPath, "utf8")) as { issued: unknown }[];
        const citation = bibliography[0];
        assert(citation);
        citation.issued = { literal: "n.d." };
        writeFileSync(citationPath, JSON.stringify(bibliography));
        await refreshChangedDocument();
        await page.waitForFunction(
          () => ![...document.querySelectorAll("h2")].some((heading) => heading.textContent === "Year"),
        );
        assert.equal(await page.getByText("n.d.", { exact: true }).count(), 0);
        await page.screenshot({ path: join(directory, "citation-undated.png"), fullPage: true });
        await page.goto(base + "/records/demo:ADR-0");
        await page.getByRole("heading", { name: "Summary", exact: true }).waitFor();
        await page.getByRole("heading", { name: "Agent instructions", exact: true }).waitFor();
        await page.screenshot({ path: join(directory, "decision-metadata-desktop.png"), fullPage: true });
        const supporting = join(root, "workbench/tasks/TSK-00");
        mkdirSync(join(supporting, "notes"), { recursive: true });
        writeFileSync(
          join(supporting, "review.md"),
          "# Source review\n\n## Findings\n\n**Verified** behavior follows ADR-0.\n",
        );
        writeFileSync(join(supporting, "notes/ordering.json"), '{"order": [1, 2]}\n');
        await page.goto(base + "/records/demo:TSK-0/files?path=workbench/tasks/TSK-00/review.md");
        await page.getByRole("heading", { name: "Source review", exact: true }).waitFor();
        await page.locator(".document strong").getByText("Verified", { exact: true }).waitFor();
        await page
          .getByRole("navigation", { name: "Breadcrumb", exact: true })
          .getByRole("link", { name: "Supporting files", exact: true })
          .click();
        await page.getByRole("link", { name: "notes/", exact: true }).click();
        await page.getByRole("link", { name: /ordering.json/ }).click();
        assert.equal(await page.locator("pre.source").innerText(), '{"order": [1, 2]}\n');
        await page
          .getByRole("navigation", { name: "Breadcrumb", exact: true })
          .getByRole("link", { name: "notes", exact: true })
          .click();
        await page.screenshot({ path: join(directory, "supporting-folder.png"), fullPage: true });
      },
    },
    {
      name: BrowserScenario.Citations,
      run: async () => {
        const pdf = citationPdf();
        mkdirSync(join(root, "workbench/citations/CIT-00"), { recursive: true });
        mkdirSync(join(root, "library/citations"), { recursive: true });
        writeFileSync(
          join(root, "workbench/citations/CIT-00/acquisition.yaml"),
          `sources:\n  - kind: published\n    status: acquired\n    landing-url: https://example.invalid/paper\n    sha256: ${createHash("sha256").update(pdf).digest("hex")}\n  - kind: arxiv\n    status: pending\n    landing-url: https://example.invalid/preprint\n`,
        );
        const path = join(root, "library/citations/CIT-00-published.pdf");
        writeFileSync(path, pdf);
        await page.goto(base + "/records/demo:CIT-0");
        await page.getByText("File present locally", { exact: true }).waitFor();
        await page.getByText("File missing locally", { exact: true }).waitFor();
        await page.screenshot({ path: join(directory, "citation-documents-desktop.png"), fullPage: true });
        const viewLink = page.locator(".citation-source .actions").getByRole("link", { name: "Read", exact: true });
        const downloadLink = page.getByRole("link", { name: "Download", exact: true });
        const href = await viewLink.getAttribute("href"),
          download = await downloadLink.getAttribute("href");
        assert(href && download);
        const view = await page.request.get(new URL(href, base).href);
        assert.equal(view.status(), 200);
        assert.equal(view.headers()["content-type"], "application/pdf");
        assert.match(view.headers()["content-disposition"] ?? "", /^inline/);
        assert.deepEqual(await view.body(), pdf);
        const range = await page.request.get(new URL(href, base).href, { headers: { Range: "bytes=0-4" } });
        assert.equal(range.status(), 206);
        assert.equal(range.headers()["content-range"], `bytes 0-4/${String(pdf.length)}`);
        assert.equal(await range.text(), "%PDF-");
        const attachment = await page.request.get(new URL(download, base).href);
        assert.match(attachment.headers()["content-disposition"] ?? "", /^attachment/);
        assert.deepEqual(await attachment.body(), pdf);
        writeFileSync(path, "%PDF-1.7\nChanged PDF bytes.\n");
        assert.equal((await page.request.get(new URL(href, base).href)).status(), 409);
        rmSync(path);
        const citationRead = base + "/records/demo:CIT-0?view=read";
        await waitForFixturePage(citationRead, (probe) =>
          probe.getByText("Acquisition is recorded, but this checkout has no local copy.", { exact: true }),
        );
        await page.goto(citationRead);
        await page
          .getByText("Acquisition is recorded, but this checkout has no local copy.", { exact: true })
          .waitFor();
        assert.equal(
          await page.locator(".citation-source .actions").getByRole("link", { name: "Read", exact: true }).count(),
          0,
        );
        const article = `<html><head><title>Retained web source</title></head><body><h1>Retained web source</h1><p>Readable article content.</p><figure><img alt="Retained figure" src="data:image/png;base64,${citationImage.toString("base64")}"><figcaption>Figure caption</figcaption></figure></body></html>`;
        const original = article
          .replace(
            "</head>",
            '<script src="https://example.invalid/script.js"></script><link rel="stylesheet" href="https://example.invalid/source.css"></head>',
          )
          .replace(
            "</body>",
            '<aside>Original source context</aside><a href="#source-details">Jump to source details</a><h2 id="source-details">Source details</h2><img alt="Remote source figure" src="https://example.invalid/remote.png"><a href="https://example.invalid/details">Online details</a><iframe src="https://example.invalid/frame"></iframe></body>',
          );
        const compressed = brotliCompressSync(article);
        writeFileSync(join(root, "library/citations/CIT-00-web.original.html.br"), brotliCompressSync(original));
        writeFileSync(join(root, "library/citations/CIT-00-web.html.br"), compressed);
        const metadata = join(root, "workbench/citations/CIT-00/acquisition.yaml");
        writeFileSync(
          metadata,
          readFileSync(metadata, "utf8") +
            `  - kind: web\n    format: html\n    status: acquired\n    landing-url: https://example.invalid/article\n    sha256: ${createHash("sha256").update(original).digest("hex")}\n    extracted-sha256: ${createHash("sha256").update(compressed).digest("hex")}\n`,
        );
        await refreshChangedDocument();
        const local = page.locator(".citation-source .actions").getByRole("link", { name: "Read", exact: true });
        await local.waitFor();
        await local.evaluate((anchor) => {
          if (!(anchor instanceof HTMLAnchorElement)) throw new Error("Read must remain a native link");
          const save = document.createElement("a");
          save.id = "save-read-link";
          save.href = anchor.href;
          save.download = "";
          save.textContent = "Save read link";
          anchor.after(save);
        });
        const [saved] = await Promise.all([page.waitForEvent("download"), page.locator("#save-read-link").click()]);
        assert.equal(saved.suggestedFilename(), "CIT-00-web.html");
        const savedPath = await saved.path();
        assert(savedPath);
        assert.equal(readFileSync(savedPath, "utf8"), article);
        await page.locator("#save-read-link").evaluate((link) => {
          link.remove();
        });
        await local.click();
        await page.getByRole("heading", { name: "Retained web source" }).waitFor();
        await page.getByAltText("Retained figure").waitFor();
        assert.equal(
          await page
            .getByAltText("Retained figure")
            .evaluate((image) => image instanceof HTMLImageElement && image.complete && image.naturalWidth === 1),
          true,
        );
        await page.screenshot({ path: join(directory, "citation-html.png"), fullPage: true });
        const external: string[] = [];
        await page.route("https://example.invalid/**", async (route) => {
          external.push(route.request().url());
          assert.equal(route.request().headers().referer, undefined);
          await route.fulfill({ contentType: "image/png", body: citationImage });
        });
        await page.goto(base + "/records/demo:CIT-0");
        await page.getByRole("link", { name: "Original", exact: true }).click();
        const frame = page.frameLocator('iframe[title="Original source document"]');
        await frame.getByText("Original source context", { exact: true }).waitFor();
        assert.deepEqual(external, []);
        await frame.getByRole("link", { name: "Jump to source details" }).click();
        assert.equal(await frame.locator("#source-details").evaluate((element) => element.matches(":target")), true);
        assert.equal(await frame.locator("script,iframe,link[rel=stylesheet]").count(), 0);
        assert.equal(
          await frame.getByRole("link", { name: "Online details" }).getAttribute("href"),
          "https://example.invalid/details",
        );
        await Promise.all([
          page.waitForRequest("https://example.invalid/remote.png"),
          page.getByRole("link", { name: "Enable images", exact: true }).click(),
        ]);
        await frame.getByAltText("Remote source figure").evaluate(
          (image) =>
            new Promise<void>((resolve, reject) => {
              if (!(image instanceof HTMLImageElement)) {
                reject(new Error("Expected source image"));
                return;
              }
              if (image.complete && image.naturalWidth) resolve();
              else {
                image.addEventListener(
                  "load",
                  () => {
                    resolve();
                  },
                  { once: true },
                );
                image.addEventListener(
                  "error",
                  () => {
                    reject(new Error("Image did not load"));
                  },
                  { once: true },
                );
              }
            }),
        );
        assert.deepEqual(external, ["https://example.invalid/remote.png"]);
        await page.screenshot({ path: join(directory, "citation-original.png"), fullPage: true });
        await page.setViewportSize({ width: 390, height: 844 });
        const sourceBounds = await page.locator('iframe[title="Original source document"]').boundingBox();
        assert(
          sourceBounds &&
            sourceBounds.x >= 0 &&
            sourceBounds.width <= 390 &&
            sourceBounds.y + sourceBounds.height <= 845,
        );
        await page.screenshot({ path: join(directory, "citation-original-narrow.png"), fullPage: true });
        await page.setViewportSize({ width: 1440, height: 1000 });
        await page.unroute("https://example.invalid/**");
      },
    },
  ];
}
