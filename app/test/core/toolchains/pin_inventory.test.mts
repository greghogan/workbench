import { resolve, join } from "node:path";
import { writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import { cacheProjectFixture } from "../../fixtures/cache-project.mjs";
import { pinInventory } from "../../../src/core/toolchains/pin-inventory.ts";

const fixtures: ReturnType<typeof cacheProjectFixture>[] = [];
afterEach(() => {
  for (const fixture of fixtures.splice(0)) fixture.close();
});

test("pin inventory sorts declared versions across checkouts and keeps former installations out of pin counts", async () => {
  const fixture = cacheProjectFixture();
  fixtures.push(fixture);
  const distribution = resolve(import.meta.dirname, "../../../..");
  const first = fixture.project("alpha");
  const second = fixture.project("beta");
  const missing = fixture.project("missing");
  writeFileSync(join(missing, "workbench/projects.toml"), "not valid TOML = [\n");
  for (const [root, name, version] of [
    [first, "alpha", "24.1.0"],
    [second, "beta", "26.13.1"],
  ] as const) {
    writeFileSync(
      join(root, "workbench/projects.toml"),
      `[[project]]\nid="${name}"\npath="."\n[[language_root]]\nlanguage="typescript"\npath="."\n`,
    );
    writeFileSync(join(root, ".node-version"), version + "\n");
  }
  fixture.result(first, fixture.install("4.0.1"));
  const inventory = await pinInventory(distribution, { tool: "node" });
  expect(inventory.tools).toHaveLength(1);
  expect(inventory.tools[0]).toMatchObject({
    tool: "node",
    languages: ["typescript"],
    projects: 2,
    versions: [
      { pin: "26.13.1", consumers: [{ project: "beta", source: ".node-version" }], installations: 0 },
      { pin: "24.1.0", consumers: [{ project: "alpha", source: ".node-version" }], installations: 0 },
    ],
  });
  expect(inventory.issues.some((issue) => issue.includes(missing))).toBe(true);
  expect((await pinInventory(distribution, { checkout: first, tool: "node" })).tools[0]?.projects).toBe(1);
});

test("Workbench revisions group equivalent repository transports and sort unknown dates by commit", async () => {
  const fixture = cacheProjectFixture();
  fixtures.push(fixture);
  const distribution = resolve(import.meta.dirname, "../../../..");
  vi.stubEnv("npm_config_cache", join(fixture.base, "empty-npm"));
  vi.stubEnv("WORKBENCH_EXECUTING_SPEC", undefined);
  for (const [project, repository, revision] of [
    ["alpha", "https://github.com/example/workbench.git", "b".repeat(40)],
    ["beta", "ssh://git@github.com/example/workbench.git", "a".repeat(40)],
  ] as const) {
    writeFileSync(
      join(fixture.project(project), "workbench/config.toml"),
      `schema_version=1
[tool]
repository="${repository}"
revision="${revision}"
[markdown]
wrap_width=120
[compatibility]
required=false
`,
    );
  }
  const inventory = await pinInventory(distribution, { tool: "workbench" });
  expect(inventory.tools).toHaveLength(1);
  expect(inventory.tools[0]?.versions).toMatchObject([
    { repository: "https://github.com/example/workbench", pin: "a".repeat(40), consumers: [{ project: "beta" }] },
    { repository: "https://github.com/example/workbench", pin: "b".repeat(40), consumers: [{ project: "alpha" }] },
  ]);
});
