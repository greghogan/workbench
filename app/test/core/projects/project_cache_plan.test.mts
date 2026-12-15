import { ciCheckoutRetirement } from "../../../src/core/projects/ci-checkout-retirement.ts";
import { git } from "../../fixtures/adoption.mjs";
import { afterEach, expect, test, vi } from "vitest";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cacheProjectFixture } from "../../fixtures/cache-project.mjs";
import {
  projectCachePlan,
  applyProjectCachePlan,
  projectRetirement,
  retireProject,
  retiredCIRegistrations,
} from "../../../src/core/projects/project-cache.ts";
import { projectRegistration, registerProject, Registration } from "../../../src/core/projects/project-registry.ts";
const builderIssues = vi.hoisted(() => [] as string[]);
vi.mock("../../../src/core/storage/builder-cache.ts", async (original) => ({
  ...(await original<typeof import("../../../src/core/storage/builder-cache.ts")>()),
  inspectBuilderCache: () => ({ entries: [], issues: [...builderIssues] }),
}));
const fixtures: ReturnType<typeof cacheProjectFixture>[] = [];
afterEach(() => {
  builderIssues.splice(0);
  for (const fixture of fixtures.splice(0)) fixture.close();
});
test("retiring a checkout preserves its build evidence even when cache inventory is unavailable", async () => {
  const f = cacheProjectFixture();
  fixtures.push(f);
  const root = f.project("retired");
  const result = f.result(root, f.install("4.0.1"));
  builderIssues.push("Fixture builder inspection unavailable");
  const { digest } = projectRetirement(root);
  await expect(retireProject(root, "stale")).rejects.toThrow("registration changed");
  await retireProject(root, digest);
  expect(projectRegistration(root)).toBe(Registration.Declined);
  expect(existsSync(result.directory)).toBe(true);
});
test("only a recovered CI checkout with matching ownership is offered for temporary retirement", async () => {
  const f = cacheProjectFixture();
  fixtures.push(f);
  const temporary = f.project("temporary");
  const missing = f.project("missing");
  git(temporary, "init", "-q");
  registerProject(temporary, "temporary");
  const retain = ciCheckoutRetirement(temporary);
  expect(retain).toBeTypeOf("function");
  rmSync(temporary, { recursive: true });
  rmSync(missing, { recursive: true });
  retain?.();
  expect(retiredCIRegistrations().map(({ project }) => project)).toEqual([temporary]);
  expect(() => projectRetirement(missing, true)).toThrow("No completed local CI recovery");
  await retireProject(temporary, projectRetirement(temporary, true).digest, true);
  expect(retiredCIRegistrations()).toEqual([]);
});

test.each(["builders", "references"])(
  "unavailable %s inventory preserves registration and owned caches during removal",
  async (component) => {
    const f = cacheProjectFixture();
    fixtures.push(f);
    const root = f.project("preserved"),
      tool = f.install("4.0.1"),
      result = f.result(root, tool);
    if (component === "builders") builderIssues.push("Fixture builder inspection unavailable");
    else writeFileSync(join(f.base, "state/cache-tool-references.json"), "not json");
    const plan = await projectCachePlan(root);
    expect(plan.blocked.length).toBeGreaterThan(0);
    await expect(applyProjectCachePlan(plan, true)).rejects.toThrow("removal is blocked");
    expect(existsSync(result.directory)).toBe(true);
    expect(projectRegistration(root)).toBe(Registration.Registered);
  },
);

test("size refreshes preserve cleanup approval but replacement and protection changes invalidate it", async () => {
  const { invalidateCacheSize, measureCacheSize } = await import("../../../src/core/storage/cache-size.ts");
  const { mkdirSync, rmSync } = await import("node:fs");
  const f = cacheProjectFixture();
  fixtures.push(f);
  const root = f.project("measurement"),
    tool = f.install("4.0.1"),
    result = f.result(root, tool);
  invalidateCacheSize(result.directory);
  const before = await projectCachePlan(root);
  const measurement = await measureCacheSize({ directory: result.directory, state: "pending" });
  expect(measurement.state).toBe("ready");
  expect((await projectCachePlan(root)).digest).toBe(before.digest);
  invalidateCacheSize(result.directory);
  expect((await projectCachePlan(root)).digest).not.toBe(before.digest);
  const current = await projectCachePlan(root);
  const lock = result.directory + ".lock";
  mkdirSync(lock);
  try {
    await expect(applyProjectCachePlan(current)).rejects.toThrow("changed");
  } finally {
    rmSync(lock, { recursive: true });
  }
});

test("deletion revalidates writer generations after acquiring admission and preserves the complete selection", async () => {
  const { inspectBuildCache, pruneBuildCache } = await import("../../../src/core/storage/build-cache.ts");
  const { withCacheSizeChanges } = await import("../../../src/core/storage/cache-size.ts");
  const f = cacheProjectFixture();
  fixtures.push(f);
  const root = f.project("writer"),
    tool = f.install("4.0.1"),
    result = f.result(root, tool),
    report = inspectBuildCache(root);
  withCacheSizeChanges([result.directory], () => {
    writeFileSync(join(result.directory, "output"), "new output");
  });
  await expect(pruneBuildCache({ report, dependencies: true, apply: true })).rejects.toThrow("generation changed");
  expect(existsSync(result.directory)).toBe(true);
  expect(existsSync(result.dependencies)).toBe(true);
});
