import {
  realpathSync,
  renameSync,
  existsSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import { collectionCache } from "../../../src/core/collections/collection-cache.ts";
import {
  collectionSnapshot,
  incomingSnapshot,
  collectionOriginals,
} from "../../../src/core/collections/collection-snapshots.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { approveLocalPolicy, reviewLocalPolicy } from "../../../src/core/collections/local-policy.ts";

import { fetchCollectionOriginals } from "../../../src/core/collections/collection-git.ts";

import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { resolveCollections } from "../../../src/core/collections/collections.ts";
import { installSelectedCollections } from "../../../src/core/collections/collection-install.ts";
import { collectionChanges, reconcileCollection } from "../../../src/core/collections/collection-reconcile.ts";
import { renderAgentContext } from "../../../src/core/records/agents.ts";
import { decisionScopes } from "../../../src/core/records/decisions.ts";
import { resolveRecordReference } from "../../../src/core/records/record-resolver.ts";
import { synchronize } from "../../../src/core/records/sync.ts";
import { readConfig } from "../../../src/core/projects/project-configuration.ts";
import { setConfiguration } from "../../../src/core/configuration/config-command.ts";
import { provider, git } from "../../fixtures/adoption.mjs";
import { collectionFixture, adopt, working, original, options } from "../../fixtures/collection-scenarios.mjs";

const { fixture } = collectionFixture();

test("the executable does not automatically adopt its own decisions or provider exports", async () => {
  const root = await fixture();
  expect(decisionScopes(root, false).map((scope) => scope.project.id)).toEqual(["consumer"]);
  expect(renderAgentContext(root)).toContain("workbench collection context");
  expect(renderAgentContext(root)).not.toContain("workbench:ADR-");
  expect(resolveCollections(root, false)).toEqual([]);
});

test("local installation applies independently while project adoption retains originals and editable copies", async () => {
  const root = await fixture(),
    source = provider(root);
  await adopt(root, source);
  expect(readFileSync(working(root), "utf8")).toEqual(
    required(original(root), "Expected fixture value: original(root)").toString("utf8"),
  );
  expect(
    required(
      required(
        required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
        "Expected fixture value: readConfig(root).collections.sources",
      )[0],
      "Expected fixture value: readConfig(root).collections.sources[0]",
    ).sha256,
  ).toBe(source.pin.sha256);
  expect(renderAgentContext(root)).toContain("workbench/collections/company/decision-map.md");
  expect(renderAgentContext(root)).not.toContain(".workbench/collections/");
  expect(collectionChanges(root, "company")).toEqual([]);
  expect(git(root, "ls-files", "--stage")).toBe("");
  expect(existsSync(join(root, ".gitmodules"))).toBe(false);
  expect(existsSync(join(root, ".workbench/collections"))).toBe(false);
  git(root, "add", "workbench");
  expect(git(root, "ls-files", "--stage")).not.toContain("160000 ");
  expect(git(root, "ls-files", "--stage")).toContain("workbench/collections/company/decisions/ADR-00.md");
});

test("acquisition keeps independent verified snapshots without a Git checkout", async () => {
  const root = await fixture(),
    source = provider(root);
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, ".git", "snapshot-state"));
  await adopt(root, source);
  const pin = required(readConfig(root).collections?.sources?.[0], "Expected a project pin");
  const snapshot = collectionSnapshot(source.pin.sha256);
  expect(collectionCache(root, true).some((row) => row.path === snapshot)).toBe(false);
  const listing = collectionCache(root).find((row) => row.path === snapshot);
  expect(listing?.owners).toContain(root);
  expect(listing?.bytes).toBeGreaterThan(0);
  const sibling = join(root, ".git", "linked-project");
  git(root, "commit", "--allow-empty", "-m", "Baseline");
  git(root, "worktree", "add", "--detach", sibling, "HEAD");
  mkdirSync(join(sibling, "workbench"), { recursive: true });
  for (const file of ["config.toml", "projects.toml"])
    writeFileSync(join(sibling, "workbench", file), readFileSync(join(root, "workbench", file)));
  expect(readdirSync(snapshot)).toEqual(["workbench"]);
  const next = provider(root, "company", "2", ["A new policy."]);
  await reconcileCollection(root, next.directory, options(next), "company");
  expect(collectionSnapshot(next.pin.sha256)).not.toBe(snapshot);
  expect(collectionCache(root).find((row) => row.path === snapshot)?.owners).toContain(realpathSync(sibling));
  expect(collectionCache(root, true, true).some((row) => row.path === snapshot)).toBe(false);
  git(root, "worktree", "remove", "--force", sibling);
  expect(collectionCache(root, true).some((row) => row.path === snapshot)).toBe(true);
  expect(readFileSync(working(root), "utf8")).toContain("A new policy.");
  expect(collectionOriginals(pin).pin.sha256).toBe(source.pin.sha256);
  const record = join(snapshot, "workbench/decisions/ADR-00.md");
  writeFileSync(record, "damaged");
  expect(() => collectionOriginals(pin)).toThrow(/verification/);
  expect(collectionCache(root, false, false, true).find((row) => row.path === snapshot)?.error).toMatch(/verification/);
  expect(collectionCache(root).find((row) => row.path === snapshot)?.error).toBeUndefined();
  await expect(fetchCollectionOriginals({ ...pin, revision: "other" })).rejects.toThrow(/revision/);
  expect(readFileSync(record, "utf8")).toBe("damaged");
  await fetchCollectionOriginals(pin);
  expect(collectionOriginals(pin).pin.sha256).toBe(source.pin.sha256);
  // Simulate damaged configuration. The cleaner cannot classify any original as unused.
  const config = join(root, "workbench/config.toml");
  const configBytes = readFileSync(config);
  writeFileSync(config, "[collections");
  expect(collectionCache(root).every((entry) => entry.state === "unknown")).toBe(true);
  expect(() => collectionCache(root, true, true)).toThrow();
  expect(existsSync(snapshot)).toBe(true);
  writeFileSync(config, configBytes);
  const pending = incomingSnapshot(next.pin.sha256);
  renameSync(collectionSnapshot(next.pin.sha256), pending);
  expect(collectionCache(root, true).some((row) => row.state === "interrupted")).toBe(true);
  const removed = collectionCache(root, true, true);
  expect(existsSync(pending)).toBe(false);
  expect(removed.some((row) => row.path === snapshot)).toBe(true);
  expect(existsSync(snapshot)).toBe(false);
  expect(existsSync(collectionSnapshot(next.pin.sha256))).toBe(true);
});

test("cleanup preserves unexpected contents and skips incomplete downloads while pruning verified snapshots", async () => {
  const root = await fixture();
  const first = provider(root);
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, ".git", "snapshot-state"));
  await adopt(root, first);
  const pin = required(readConfig(root).collections?.sources?.[0], "Expected a project pin");
  const previous = collectionSnapshot(first.pin.sha256);
  const extra = join(previous, "workbench/decisions/notes.txt");
  const next = provider(root, "company", "2", ["Updated policy."]);
  await reconcileCollection(root, next.directory, options(next), "company");
  writeFileSync(extra, "keep these notes");
  const partial = incomingSnapshot(next.pin.sha256);
  mkdirSync(partial);
  const preview = collectionCache(root, true);
  expect(preview.find((row) => row.path === previous)?.error).toMatch(/unexpected snapshot entry/);
  expect(preview.find((row) => row.path === partial)?.state).toBe("unavailable");
  expect(collectionCache(root, true, true).find((row) => row.path === previous)?.state).toBe("unavailable");
  expect(readFileSync(extra, "utf8")).toBe("keep these notes");
  const record = join(previous, "workbench/decisions/ADR-00.md");
  writeFileSync(record, "damaged");
  await expect(fetchCollectionOriginals(pin)).rejects.toThrow(/unexpected snapshot entry/);
  expect(readFileSync(extra, "utf8")).toBe("keep these notes");
  rmSync(extra);
  await fetchCollectionOriginals(pin);
  const result = collectionCache(root, true, true);
  expect(result.find((row) => row.path === partial)?.state).toBe("unavailable");
  expect(existsSync(partial)).toBe(true);
  expect(existsSync(previous)).toBe(false);
  expect(existsSync(collectionSnapshot(next.pin.sha256))).toBe(true);
});

test("project adaptations are authoritative and remain visible after their upstream source disappears", async () => {
  const root = await fixture(),
    source = provider(root);
  await adopt(root, source);
  writeFileSync(working(root), readFileSync(working(root), "utf8").replaceAll("Policy 0.", "Project instructions."));
  rmSync(source.directory, { recursive: true });
  expect(renderAgentContext(root)).toContain("Project instructions.");
  expect(collectionChanges(root, "company")).toEqual([{ path: "decisions/ADR-00.md", change: "modified" }]);
  expect(resolveRecordReference(root, "company:ADR-0").contents).toContain("Project instructions.");
});

test("comparison rechecks the cached identity while project context remains available after eviction", async () => {
  const root = await fixture(),
    source = provider(root);
  await adopt(root, source);
  const pin = required(
    required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
    "Expected fixture value: readConfig(root).collections.sources",
  )[0];
  const installed = required(pin, "Missing company collection pin");
  expect(() => collectionOriginals({ ...installed, revision: "unexpected" })).toThrow(/installed identity/);
  expect(() => collectionOriginals({ ...installed, sha256: "0".repeat(64) })).toThrow(/invalid collection SHA-256/);
  expect(collectionOriginals(installed).pin.sha256).toBe(source.pin.sha256);
  rmSync(collectionSnapshot(source.pin.sha256), { recursive: true });
  expect(() => collectionOriginals(required(pin, "Fixture value pin"))).toThrow(/fetch/);
  expect(renderAgentContext(root)).toContain("company:ADR-0");
  expect(resolveCollections(root, false)).toHaveLength(1);
});

test("namespace collisions reject adoption without changing configuration or existing project files", async () => {
  const root = await fixture(),
    source = provider(root, "consumer");
  const before = readFileSync(join(root, "workbench/config.toml"));
  await expect(adopt(root, source)).rejects.toThrow(/collision/);
  expect(readFileSync(join(root, "workbench/config.toml"))).toEqual(before);
  expect(existsSync(join(root, "workbench/collections/consumer"))).toBe(false);
});

test("root-scope adoption retains the provider charter as context and omits its settings", async () => {
  const root = await fixture(),
    source = provider(root);
  rmSync(join(source.directory, "workbench/collection.toml"));
  writeFileSync(join(source.directory, "workbench/projects.toml"), '[[project]]\nid="company"\npath="."\n');
  writeFileSync(join(source.directory, "workbench/CHARTER.md"), "Provider intent.\n");
  writeFileSync(join(source.directory, "workbench/config.toml"), "provider_setting=true\n");
  const providerMap = join(source.directory, "workbench/decision-map.md");
  writeFileSync(providerMap, readFileSync(providerMap, "utf8") + "\nScope charter: [CHARTER.md](CHARTER.md).\n");
  git(source.directory, "add", ".");
  git(source.directory, "commit", "-qm", "Root provider fixture");
  const commit = git(source.directory, "rev-parse", "HEAD");
  await installSelectedCollections(root, [{ source: source.directory }], { scope: "project", commit });
  const pin = required(
    required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
    "Expected fixture value: readConfig(root).collections.sources",
  )[0];
  expect(required(pin, "Expected fixture value: pin").revision).toBe(commit);
  expect(
    required(
      collectionOriginals(required(pin, "Fixture value pin")).files.get("workbench/decision-map.md"),
      'Expected fixture value: collectionOriginals(pin).files.get("workbench/decision-map.md")',
    ).toString("utf8"),
  ).toContain("CHARTER.md");
  const active = join(root, "workbench/collections/company");
  expect(readFileSync(join(active, "decision-map.md"), "utf8")).toContain("[company:ADR-0: Policy 0]");
  expect(readFileSync(join(active, "decision-map.md"), "utf8")).toMatch(/\[[^\]]+\]\(CHARTER\.md\)/);
  expect(readFileSync(join(active, "CHARTER.md"), "utf8")).toBe("Provider intent.\n");
  expect(renderAgentContext(root)).not.toContain("Provider intent.");
  expect(existsSync(join(active, "config.toml"))).toBe(false);
  expect(collectionChanges(root, "company")).toEqual([]);
});

test("scoped project collections govern descendants and allow direct policy edits without overrides", async () => {
  const root = await fixture(),
    source = provider(root);
  await adopt(root, source);
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="consumer"\npath="."\n[[project]]\nid="service"\npath="service"\n',
  );
  mkdirSync(join(root, "service/workbench"), { recursive: true });
  const pin = required(
    required(readConfig(root).collections, "Expected fixture value: readConfig(root).collections").sources,
    "Expected fixture value: readConfig(root).collections.sources",
  )[0];
  setConfiguration(root, "collections.sources", JSON.stringify([{ ...pin, scopes: ["service"] }]), "project");
  expect(
    required(
      decisionScopes(root, false).find((scope) => scope.project.id === "company"),
      'Expected fixture value: decisionScopes(root, false).find((scope) => scope.project.id === "company")',
    ).appliesTo,
  ).toEqual(["service"]);
  expect(renderAgentContext(root)).toContain("`service/` and descendants");
});

test("local guidance remains separate from committed context and cannot satisfy project pins", async () => {
  const root = await fixture(),
    source = provider(root);
  const sharedContext = renderAgentContext(root);
  await adopt(root, source, "local");
  const base = join(root, "workbench/.local-collections");
  approveLocalPolicy(base, source.pin.id, reviewLocalPolicy(base, source.pin.id).digest, true);
  expect(renderAgentContext(root)).toBe(sharedContext);
  expect(renderAgentContext(root)).not.toContain("company");
  expect(renderAgentContext(root, true)).toContain("company:ADR-0");
  expect(renderAgentContext(root, true)).not.toContain("workbench collection context");
  const before = readFileSync(join(root, "workbench/config.toml"));
  expect(readConfig(root).collections).toBeUndefined();
  synchronize(root);
  expect(readFileSync(join(root, "workbench/config.toml"))).toEqual(before);
});

test("filtered acquisition reads only the chosen inventory and honors cancellation", async () => {
  const root = await fixture();
  const source = provider(root);
  git(source.directory, "config", "uploadpack.allowFilter", "true");
  const { acquireGitCollection } = await import("../../../src/core/collections/collection-git.ts");
  const request = options(source);
  const signal = AbortSignal.abort(new Error("cancel acquisition"));
  await expect(acquireGitCollection(source.directory, { ...request, signal })).rejects.toThrow(/cancel acquisition/);
  const candidate = await acquireGitCollection(source.directory, request);
  expect(candidate.pin.sha256).toBe(source.pin.sha256);
});
