import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, vi } from "vitest";
import { prepare } from "../../../scripts/skill-evaluation-cases.mjs";
import { setupProject } from "../../src/cli/project-setup.ts";
import { synchronize } from "../../src/core/records/sync.ts";
import { gitNullConfiguration } from "../../src/core/runtime/windows-host.ts";

export function skillEvaluationFixtures() {
  const directories: string[] = [];
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  });
  return function fixture() {
    const temporary = mkdtempSync(join(tmpdir(), "workbench-skill-evaluation-"));
    directories.push(temporary);
    const root = join(temporary, "project");
    mkdirSync(root);
    return {
      root,
      env: {
        ...process.env,
        WORKBENCH_CONFIG_HOME: join(temporary, "user"),
        WORKBENCH_CACHE_HOME: join(temporary, "cache"),
        WORKBENCH_DATA_HOME: join(temporary, "data"),
        WORKBENCH_STATE_HOME: join(temporary, "state"),
        WORKBENCH_SYSTEM_RUNTIME_DIRECTORY: join(temporary, "unused-system-runtime"),
        GIT_CONFIG_GLOBAL: gitNullConfiguration,
        GIT_CONFIG_NOSYSTEM: "1",
      },
    };
  };
}

/** Test preparation shares application code while the public evaluator keeps its explicit child environment. */
export async function prepareSkillFixture(
  root: string,
  distribution: string,
  env: NodeJS.ProcessEnv,
  name: Parameters<typeof prepare>[3],
) {
  return prepare(root, distribution, env, name, {
    async setup() {
      for (const [name, value] of Object.entries(env)) if (process.env[name] !== value) vi.stubEnv(name, value);
      await setupProject(root, "fixture");
    },
    sync() {
      synchronize(root, true, () => undefined);
    },
  });
}
