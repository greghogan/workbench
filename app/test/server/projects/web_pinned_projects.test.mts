import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { readDistributionSource } from "../../../src/core/distribution/distribution-identity.ts";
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

function installWorker(revision: typeof pin, source = distribution) {
  const { directory } = writeManagedWorkbench(revision, "");
  for (const path of ["bundle", "languages"]) cpSync(join(source, path), join(directory, path), { recursive: true });
}

// Qualification can supply an independently verified previous package without putting it on PATH.
const priorPackage = process.env.WORKBENCH_TEST_PRIOR_PACKAGE;
test.runIf(priorPackage)("the candidate hub can switch one project back to a previous installed release", async () => {
  if (!priorPackage) throw new Error("Missing prior package");
  const prior = readDistributionSource(priorPackage);
  if (!prior) throw new Error("Expected prior package source identity");
  const candidate = { ...prior, revision: "f".repeat(40) };
  installWorker(prior, priorPackage);
  installWorker(candidate);
  const first = await project(),
    second = await project();
  for (const root of [first, second]) {
    setConfiguration(root, "tool.repository", prior.repository);
    setConfiguration(root, "tool.revision", prior.revision);
  }
  const hub = await start();
  const open = async (root: string, revision: typeof pin) => {
    const page = await browse(hub.url + "/projects/" + projectIdentity(root) + "/");
    const mount = pinnedProjectBase(projectIdentity(root), workbenchInstallation(revision).identity);
    expect(new URL(page.url).pathname).toMatch(new RegExp("^" + mount + "/"));
    expect(page.status).toBe(200);
    const style = parseDOM(await page.text())
      .window.document.querySelector("link[rel=stylesheet]")
      ?.getAttribute("href");
    if (!style) throw new Error("Pinned project did not return a stylesheet");
    expect(style.startsWith(mount + "/")).toBe(true);
    expect((await browse(hub.url + style)).status).toBe(200);
    return hub.url + mount;
  };
  const old = await open(first, prior);
  await open(second, prior);
  setConfiguration(first, "tool.revision", candidate.revision);
  await open(first, candidate);
  const rejected = await browse(old + "/actions/task-state", {
    method: "POST",
    body: new URLSearchParams({ comment: "retain this draft" }),
  });
  expect(rejected.status).toBe(409);
  await open(second, prior);
  setConfiguration(first, "tool.revision", prior.revision);
  await open(first, prior);
});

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
  expect(guidance).toContain("No separate worker running");
  expect(guidance).toContain("workbench install --pin --archive FILE");
  expect((await browse(hub.url + "/projects")).status).toBe(200);

  installWorker(pin);
  const mounted = pinnedProjectBase(projectIdentity(root), workbenchInstallation(pin).identity);
  const page = await browse(hub.url + base + "/");
  expect(page.status).toBe(200);
  expect(new URL(page.url).pathname.startsWith(mounted + "/")).toBe(true);
  const status = await browse(hub.url + base + "/status");
  expect(status.status).toBe(200);
  const report = parseDOM(await status.text()).window.document;
  expect(report.querySelector("main")?.textContent).toContain("Project worker: " + pin.revision);
  expect(report.querySelector("main")?.textContent).toContain("Running Workbench");
  expect(report.querySelector("main")?.textContent).toContain("Workbench executable");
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

  const second = await project();
  setConfiguration(second, "tool.repository", pin.repository);
  setConfiguration(second, "tool.revision", pin.revision);
  const other = hub.url + "/projects/" + projectIdentity(second) + "/";
  expect((await browse(other)).status).toBe(200);
  const reviews = hub.url + mounted + "/reviews?scope=demo";
  const oldTab = await browse(reviews);
  expect(oldTab.status).toBe(200);
  const csrf = parseDOM(await oldTab.clone().text()).window.document.querySelector<HTMLInputElement>(
    'input[name="csrf"]',
  )?.value;
  if (!csrf) throw new Error("Missing review session token");
  const choice = await browse(hub.url + mounted + "/actions/comparison-choice", {
    method: "POST",
    body: new URLSearchParams({ csrf, mode: "split", destination: "/reviews?scope=demo" }),
    redirect: "manual",
  });
  expect(choice.status).toBe(303);
  expect(choice.headers.get("location")).toBe(mounted + "/reviews?scope=demo");
  expect(choice.headers.get("set-cookie")).toContain("workbench-layout=split;");
  const changed = { ...pin, revision: "d".repeat(40) };
  setConfiguration(root, "tool.revision", changed.revision);
  expect((await browse(hub.url + style)).status).toBe(409);
  // Neither an asset nor a draft can be replayed into the new executable.
  const oldDraft = await browse(hub.url + mounted + "/actions/document-review", {
    method: "POST",
    body: new URLSearchParams({ operation: "submit", comment: "keep my comment" }),
    redirect: "manual",
  });
  expect(oldDraft.status).toBe(409);
  const stale = await browse(hub.url + mounted + "/actions/task-state", { method: "POST" });
  expect(stale.status).toBe(409);
  expect(await stale.text()).toContain("pin changed");
  installWorker(changed);
  const nextPage = await browse(hub.url + base + "/");
  const nextMount = pinnedProjectBase(projectIdentity(root), workbenchInstallation(changed).identity);
  expect(nextPage.status).toBe(200);
  const followed = await browse(reviews);
  expect(followed.status).toBe(200);
  expect(new URL(followed.url).pathname).toBe(nextMount + "/reviews");
  expect(new URL(followed.url).searchParams.get("scope")).toBe("demo");
  expect(await oldTab.text()).toContain(mounted);
  expect(new URL(nextPage.url).pathname.startsWith(nextMount + "/")).toBe(true);

  expect((await browse(other)).status).toBe(200);
  setConfiguration(root, "tool.revision", pin.revision);
  expect(new URL((await browse(hub.url + base + "/")).url).pathname.startsWith(mounted + "/")).toBe(true);
  expect((await browse(other)).status).toBe(200);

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
