import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { projectIdentity } from "../../../src/core/projects/project-registry.ts";
import { workbenchInstallation } from "../../../src/core/distribution/managed-workbench.ts";
import { setConfiguration } from "../../../src/core/configuration/config-command.ts";
import { pinnedProjectBase } from "../../../src/server/projects/project-mounts.ts";
import { parseDOM } from "../../fixtures/dom.mjs";
import { distribution, projectHubFixtures } from "../../fixtures/project-hub.mjs";
import { writeManagedWorkbench } from "../../fixtures/managed-workbench.mjs";

const { start, project, browse } = projectHubFixtures();
const pin = { repository: "https://github.com/example/workbench.git", revision: "c".repeat(40) };

function installWorker(revision: typeof pin) {
  const { directory } = writeManagedWorkbench(revision, "");
  for (const path of ["bundle", "languages"])
    cpSync(join(distribution, path), join(directory, path), { recursive: true });
}

test("a project routes through its verified revision with matching assets and rejects an older form after a pin change", async () => {
  const root = await project();
  setConfiguration(root, "tool.repository", pin.repository);
  setConfiguration(root, "tool.revision", pin.revision);
  const hub = await start();
  const base = `/projects/${projectIdentity(root)}`;
  const missing = await browse(hub.url + base + "/");
  expect(missing.status).toBe(200);
  const guidance = await missing.text();
  expect(parseDOM(guidance).window.document.querySelector("h1")?.textContent).toBe("Project status");
  expect(guidance).toContain(pin.revision);
  expect(guidance).toContain("workbench install --pin --archive FILE");
  expect((await browse(hub.url + "/projects")).status).toBe(200);

  installWorker(pin);
  const mounted = pinnedProjectBase(projectIdentity(root), workbenchInstallation(pin).identity);
  const page = await browse(hub.url + base + "/");
  expect(page.status).toBe(200);
  expect(new URL(page.url).pathname.startsWith(mounted + "/")).toBe(true);
  const dom = parseDOM(await page.text()).window.document;
  expect(dom.querySelector(`a[href="${base}/status"]`)).toBeNull();
  const style = dom.querySelector("link[rel=stylesheet]")?.getAttribute("href");
  const client = dom.querySelector("script[src]")?.getAttribute("src");
  expect(style).toMatch(new RegExp(`^${mounted}/assets/style\\.css`));
  expect(client).toMatch(new RegExp(`^${mounted}/assets/client\\.js`));
  if (!style) throw new Error("Missing pinned stylesheet");
  const stylesheet = await browse(hub.url + style);
  expect(stylesheet.status).toBe(200);
  expect(stylesheet.headers.get("content-type")).toContain("text/css");

  const changed = { ...pin, revision: "d".repeat(40) };
  setConfiguration(root, "tool.revision", changed.revision);
  expect((await browse(hub.url + style)).status).toBe(409);
  const stale = await browse(hub.url + mounted + "/actions/task-state", { method: "POST" });
  expect(stale.status).toBe(409);
  expect(await stale.text()).toContain("pin changed");
  installWorker(changed);
  const nextPage = await browse(hub.url + base + "/");
  const nextMount = pinnedProjectBase(projectIdentity(root), workbenchInstallation(changed).identity);
  expect(nextPage.status).toBe(200);
  expect(new URL(nextPage.url).pathname.startsWith(nextMount + "/")).toBe(true);

  const unsupportedPin = { ...pin, revision: "e".repeat(40) };
  setConfiguration(root, "tool.revision", unsupportedPin.revision);
  const incompatible = writeManagedWorkbench(unsupportedPin, "");
  mkdirSync(join(incompatible.directory, "bundle"));
  // The service terminates this synthetic worker as soon as it sees the incompatible handshake.
  writeFileSync(
    join(incompatible.directory, "bundle/main.cjs"),
    ['require("node:v8").stopCoverage();', 'process.on("message", () => {});', "process.send({ protocol: 0 });"].join(
      "\n",
    ) + "\n",
  );
  const unsupported = await browse(hub.url + base + "/");
  expect(unsupported.status).toBe(200);
  const unsupportedPage = parseDOM(await unsupported.text()).window.document;
  expect(unsupportedPage.querySelector("h1")?.textContent).toBe("Project status");
  expect(unsupportedPage.body.textContent).toContain("project worker protocol");
  expect(readFileSync(join(root, "workbench/config.toml"), "utf8")).toContain(unsupportedPin.revision);
});
