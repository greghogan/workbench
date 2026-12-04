import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cacheScratchRoot } from "../storage/storage.js";
import { join } from "node:path";
import { policyExecutionEnvironment } from "../collections/policy-compatibility.js";
import { setConfiguration } from "../configuration/config-command.js";
import { gitHookFiles, matchesReleasedHook } from "../projects/projects.js";
import { distributionRoot } from "../projects/project-context.js";
import { parseSkillIdentities, skillCatalog, skillChanges } from "../skills/skill-catalog.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { sameToolPin, toolSpecification } from "../toolchains/tool-pin.js";
import { managedWorkbench } from "./managed-workbench.js";
import { dispatchWorkbench } from "./launcher-acquisition.js";
import { executingToolPin, readToolPin } from "./launcher-identity.js";
import { clean, cloneTree, git, prepareManagedPatch } from "./update-git.js";

/** Executable updates are independent of collection reconciliation and never stage or commit changes. */
export async function updateWorkbench(root: string, revision?: string, plan = false): Promise<void> {
  const previous = readToolPin(root);
  if (!previous || !revision)
    throw new Error(
      "configure tool.repository and tool.revision, then supply a full commit to workbench update COMMIT",
    );
  const next = { ...previous, revision };
  toolSpecification(next);
  const lock = git(root, ["rev-parse", "--path-format=absolute", "--git-path", "workbench/update"]).trim();
  mkdirSync(join(lock, ".."), { recursive: true });
  await withCacheLock(lock, async () => {
    clean(root);
    const distribution = distributionRoot(root);
    const executing = executingToolPin(distribution);
    const previousDistribution =
      executing && sameToolPin(executing, previous) ? distribution : managedWorkbench(previous)?.directory;
    const beforeSkills = previousDistribution ? skillCatalog(previousDistribution) : undefined;
    if (!previousDistribution)
      console.log(
        "Previous Workbench installation unavailable. Existing hooks are preserved and skill changes cannot be compared.",
      );
    if (plan && !managedWorkbench(next) && !(executing && sameToolPin(executing, next)))
      throw new Error("Install the target revision before previewing an update. No checkout files changed.");
    const original = git(root, ["rev-parse", "HEAD"]).trim();
    const temporary = mkdtempSync(join(cacheScratchRoot(), "workbench-update-"));
    try {
      const prepared = join(temporary, "project");
      cloneTree(root, prepared, original);
      setConfiguration(prepared, "tool.revision", revision, "project");
      const environment = {
        ...process.env,
        ...policyExecutionEnvironment(root),
        WORKBENCH_EPHEMERAL_CHECKOUT: "1",
        WORKBENCH_LOCAL_CONFIG_ROOT: root,
        WORKBENCH_UPDATE_PREPARATION: prepared,
        WORKBENCH_UPDATE_PREVIOUS_DISTRIBUTION: previousDistribution,
        WORKBENCH_PROJECT_ROOT: prepared,
      };
      await dispatchWorkbench(
        toolSpecification(next),
        ["update-prepare"],
        prepared,
        environment,
        distributionRoot(root),
      );
      if (process.exitCode) throw new Error("target executable preparation failed; checkout unchanged");
      const afterSkills = parseSkillIdentities(
        JSON.parse(readFileSync(join(prepared, "workbench/.skill-catalog.json"), "utf8")),
        "prepared skill catalog",
      );
      const updatableHooks = new Set(
        gitHookFiles
          .map((name) => `.githooks/${name}`)
          .filter((path) => previousDistribution && matchesReleasedHook(root, previousDistribution, path)),
      );
      const { patch, changes } = prepareManagedPatch(root, prepared, original, temporary, updatableHooks);
      clean(root);
      if (git(root, ["rev-parse", "HEAD"]).trim() !== original) throw new Error("checkout changed during preparation");
      if (beforeSkills)
        for (const [kind, names] of Object.entries(skillChanges(beforeSkills, afterSkills)))
          if (names.length) console.log(`Skills ${kind}: ${names.join(", ")}.`);
      if (plan) {
        console.log(`Proposed executable update ${previous.revision} -> ${revision}`);
        for (let index = 0; index < changes.length; index += 2) console.log(changes[index], changes[index + 1]);
        console.log("Collections and checkout unchanged.");
        return;
      }
      if (patch) {
        git(root, ["apply", "--check", "--whitespace=nowarn", "-"], patch);
        git(root, ["apply", "--whitespace=nowarn", "-"], patch);
      }
      console.log(
        `Prepared executable update ${previous.revision} -> ${revision}. Validated project records, configuration and local review state. Application checks were not run. Use workbench check to verify the project. Collections were not updated. Review before committing; nothing was staged.`,
      );
      // The target executable resolves its own installation path before rebuilding local discovery.
      await dispatchWorkbench(toolSpecification(next), ["sync"], root, process.env, distributionRoot(root));
      if (process.exitCode)
        throw new Error("executable update applied; local synchronization failed; run workbench sync");
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}
