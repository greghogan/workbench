import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { withCheckFixtures } from "../../../../src/core/execution/checks/fixture-storage.ts";

test("online acquisition publishes a complete pinned set for subsequent offline use", async () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-fixture-acquire-"));
  try {
    const store = join(directory, "store");
    const lock = join(directory, "fixtures.lock");
    const env: NodeJS.ProcessEnv = { WORKBENCH_FIXTURES_DIR: store };
    const output = () => join(env.WORKBENCH_FIXTURES_DIR ?? "", "example");
    const read = () => withCheckFixtures(directory, env, false, () => readFile(output(), "utf8"));
    expect(await withCheckFixtures(directory, env, false, () => Promise.resolve(env.WORKBENCH_FIXTURES_DIR))).toBe(
      store,
    );
    await writeFile(lock, "inputs-v1");
    await expect(read()).rejects.toThrow("workbench prepare");
    await expect(
      withCheckFixtures(directory, env, true, async () => {
        await writeFile(output(), "partial");
        throw new Error("interrupted");
      }),
    ).rejects.toThrow("interrupted");
    await expect(read()).rejects.toThrow("workbench prepare");
    await withCheckFixtures(directory, env, true, async () => {
      await writeFile(output(), "available");
    });
    expect(await read()).toBe("available");
    await expect(
      withCheckFixtures(directory, env, true, async () => {
        await writeFile(output(), "different");
        await writeFile(lock, "inputs-v2");
      }),
    ).rejects.toThrow("workbench prepare");
    await expect(read()).rejects.toThrow("workbench prepare");
    await writeFile(lock, "inputs-v1");
    expect(await read()).toBe("available");
    expect(existsSync(output())).toBe(false);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
