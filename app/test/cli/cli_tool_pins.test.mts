import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { cacheProjectFixture } from "../fixtures/cache-project.mjs";

test("tools defaults to the checkout inside a project and compares registered checkouts outside one", () => {
  const fixture = cacheProjectFixture();
  try {
    const source = resolve(import.meta.dirname, "../../..");
    const first = fixture.project("first");
    fixture.project("second");
    function tools(cwd: string, ...args: string[]): unknown {
      const env = { ...process.env, WORKBENCH_OFFLINE: "1", npm_config_cache: join(fixture.base, "empty-npm") };
      Reflect.deleteProperty(env, "WORKBENCH_PROJECT_ROOT");
      Reflect.deleteProperty(env, "WORKBENCH_EXECUTING_SPEC");
      const run = spawnSync(
        process.execPath,
        [join(source, "bundle/main.cjs"), "tools", "--tool", "workbench", ...args, "--json"],
        {
          cwd,
          env,
          encoding: "utf8",
        },
      );
      expect(run.status, run.stderr).toBe(0);
      return JSON.parse(run.stdout) as unknown;
    }
    expect(tools(first)).toMatchObject({ tools: [{ projects: 1 }] });
    const all = tools(first, "--all");
    expect(all).toMatchObject({ tools: [{ projects: 2 }] });
    expect(tools(fixture.base)).toEqual(all);
  } finally {
    fixture.close();
  }
});
