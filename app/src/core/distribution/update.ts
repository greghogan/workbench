import { checkUpdateRecords } from "./update-records.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { cacheScratchRoot } from "../storage/storage.js";
import { join } from "node:path";
import { policyExecutionEnvironment } from "../collections/policy-compatibility.js";
import { setConfiguration } from "../configuration/config-command.js";
import { gitHookFiles, matchesReleasedHook } from "../projects/projects.js";
import { distributionRoot } from "../projects/project-context.js";
import { skillLinkWarning, syncSkills } from "../skills/skills.js";
import { parseSkillIdentities, skillCatalog, skillChanges } from "../skills/skill-catalog.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { sameToolPin, toolSpecification } from "../toolchains/tool-pin.js";
import { managedWorkbench } from "./managed-workbench.js";
import { dispatchWorkbench } from "./launcher-acquisition.js";
import { executingToolPin, readToolPin, launcherConfiguration } from "./launcher-identity.js";
import { clean, cloneTree, git, prepareManagedPatch } from "./update-git.js";

/** Executable updates are independent of collection reconciliation and never stage or commit changes. */
export async function updateWorkbench(
  root: string,
  revision?: string,
  {
    plan = false,
    diff = false,
    pinOnly = false,
  }: { plan?: boolean | undefined; diff?: boolean | undefined; pinOnly?: boolean | undefined } = {},
): Promise<void> {
  if (diff && !plan) throw new Error("Use --diff with --plan to inspect the proposed patch");
  const snapshot = launcherConfiguration(root);
  const previous = snapshot && readToolPin(root, snapshot);
  if (!previous || !revision)
    throw new Error(
      "configure tool.repository and tool.revision, then supply a full commit to workbench update COMMIT",
    );
  const next = { ...previous, revision };
  toolSpecification(next);
  const lock = git(root, ["rev-parse", "--path-format=absolute", "--git-path", "workbench/update"]).trim();
  mkdirSync(join(lock, ".."), { recursive: true });
  await withCacheLock(lock, async () => {
    // Resolving an installation can take time. Do not overwrite a concurrent
    // pin selection, including one made before this process acquired the lock.
    const live = launcherConfiguration(root);
    const found = live && readToolPin(root, live);
    if (!found || !sameToolPin(found, previous))
      throw new Error("The Workbench pin changed. Inspect the current revision and retry.");
    // Preserve pending project edits. Refresh only disposable personal discovery links.
    if (pinOnly) {
      if (plan || diff) throw new Error("Choose --pin-only or a managed update preview");
      const installed = managedWorkbench(next);
      if (!installed)
        throw new Error(
          "Install the target with workbench install --pin --revision " +
            revision +
            " --archive FILE before switching the executable pin",
        );
      if (revision !== previous.revision) setConfiguration(root, "tool.revision", revision, "project", snapshot.source);
      // The pin is authoritative. A failed personal link update is recoverable
      // by repeating the same command, even when the revision already matches.
      if (existsSync(join(root, "workbench/.skill-links.json"))) {
        try {
          if (skillLinkWarning(root, installed.directory)) syncSkills(root, installed.directory);
          const warning = skillLinkWarning(root, installed.directory);
          if (warning) throw new Error(warning);
        } catch (error) {
          throw new Error(
            `Workbench ${revision} is selected. Skill refresh incomplete. Retry workbench update --pin-only ${revision} or run workbench sync.`,
            { cause: error },
          );
        }
      }
      console.log(
        `Selected Workbench ${revision}. Only the project executable pin was updated. Review the unstaged configuration change.`,
      );
      return;
    }
    if (plan) checkUpdateRecords(root);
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
      const managed = prepareManagedPatch(root, prepared, original, temporary, updatableHooks);
      clean(root);
      if (git(root, ["rev-parse", "HEAD"]).trim() !== original) throw new Error("checkout changed during preparation");
      const preview: UpdatePreview = {
        previous: previous.revision,
        revision,
        ...managed,
        skills: beforeSkills ? skillChanges(beforeSkills, afterSkills) : undefined,
      };
      if (preview.skills)
        for (const [kind, names] of Object.entries(preview.skills))
          if (names.length) console.log(`Skills ${kind}: ${names.join(", ")}.`);
      if (plan) {
        printUpdatePreview(preview, diff);
        return;
      }
      const { patch } = preview;
      if (patch) {
        git(root, ["apply", "--check", "--whitespace=nowarn", "-"], patch);
        git(root, ["apply", "--whitespace=nowarn", "-"], patch);
      }
      // A failed sync leaves an unstaged patch. Never replay it over subsequent edits.
      try {
        await dispatchWorkbench(toolSpecification(next), ["sync"], root, process.env, distributionRoot(root));
        if (process.exitCode) throw new Error("sync exited with status " + String(process.exitCode));
      } catch (cause) {
        throw new Error(
          (patch ? "Executable update applied; " : "Checkout unchanged; ") +
            "local synchronization failed. Preserve edits and retry with workbench sync.",
          { cause },
        );
      }
      console.log(
        `Synchronized executable update ${previous.revision} -> ${revision}. Validated project records, configuration and local review state. Application checks were not run. Use workbench check to verify the project. Collections were not updated. Review before committing; nothing was staged.`,
      );
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  });
}

type UpdatePreview = ReturnType<typeof prepareManagedPatch> & {
  previous: string;
  revision: string;
  skills: ReturnType<typeof skillChanges> | undefined;
};

function printUpdatePreview({ previous, revision, changes, patch, privateContext }: UpdatePreview, diff: boolean) {
  console.log(`Proposed executable update ${previous} -> ${revision}`);
  console.log("Target validation passed. " + String(changes.length / 2) + " managed paths would change.");
  for (let index = 0; index < changes.length; index += 2) console.log(changes[index], changes[index + 1]);
  if (diff && patch) {
    if (privateContext) console.log("Preview includes private guidance. Keep this patch local.");
    process.stdout.write(patch);
  }
  console.log("Collections and checkout unchanged.");
}
