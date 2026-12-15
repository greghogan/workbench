import { cacheSpaceLines } from "../core/storage/cache-prune-space.js";
import type { Command } from "commander";
import { createInterface } from "node:readline/promises";
import {
  applyProjectCachePlan,
  projectCachePlan,
  projectRetirement,
  retireProject,
  retiredCIRegistrations,
} from "../core/projects/project-cache.js";
import { registerConsumingProject, registeredProjectName } from "../core/projects/project-registration.js";
import { inspectProjectRelocation, relocateConsumingProject } from "../core/projects/project-relocation.js";
import { recoverProjectRegistry, registeredProjects } from "../core/projects/project-registry.js";
import { formatBytes } from "../core/runtime/byte-size.js";
import { processCancellation } from "../core/runtime/owned-child.mjs";
import { CacheTasks } from "../server/cache/cache-worker.js";
import { projectStatus, setupFailure, type ProjectStatus } from "../core/projects/project-status.js";
import { projectRoot, distributionRoot } from "../core/projects/project-context.js";
import { showProjectStatus } from "./project-status.js";
import { registerCommand } from "./commands.js";
import { resolve } from "node:path";
import { dispatchWorkbench } from "../core/distribution/launcher-acquisition.js";
import { executingToolPin, readToolPin } from "../core/distribution/launcher-identity.js";
import { sameToolPin, toolSpecification } from "../core/toolchains/tool-pin.js";

interface ProjectMigrationOptions {
  json?: boolean;
  apply?: boolean;
  expected?: string;
}

async function confirmProjectMigration(
  plan: { digest: string },
  options: ProjectMigrationOptions,
  describe: () => void,
): Promise<boolean> {
  if (options.apply) {
    if (options.expected !== plan.digest) throw new Error("Supply --expected with the current preview's exact digest");
    return true;
  }
  if (options.expected) throw new Error("--expected requires --apply");
  if (options.json) {
    console.log(JSON.stringify(plan, null, 2));
    return false;
  }
  describe();
  console.log(`Preview SHA-256: ${plan.digest}`);
  if (!(process.stdin.isTTY && process.stdout.isTTY)) {
    console.log("Use --apply --expected DIGEST after reviewing the preview.");
    return false;
  }
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(?:es)?$/i.test((await input.question("Apply this project change? [y/N] ")).trim());
  } finally {
    input.close();
  }
}

/** Reuse the hub's bounded inspection workers while preserving registry order. */
async function inspectProjects(paths: string[]): Promise<ProjectStatus[]> {
  if (paths.length < 2) return paths.map((path) => projectStatus(path));
  const distribution = distributionRoot(process.cwd());
  const tasks = new CacheTasks(distribution);
  const results: ProjectStatus[] = [];
  const remaining = paths.entries();
  async function inspectNext() {
    for (const [index, path] of remaining) {
      try {
        results[index] = await tasks.run({ kind: "setup", path, distribution });
      } catch (error) {
        results[index] = { path, findings: [setupFailure("Inspection", error)] };
      }
    }
  }
  try {
    await Promise.all([inspectNext(), inspectNext()]);
    return results;
  } finally {
    await tasks.close();
  }
}

export function registerProjectCommands(program: Command): void {
  const project = registerCommand(program, "project")
    .description("List and manage consuming projects")
    .option("--json", "Print the project index as JSON")
    .action((options: { json?: boolean }) => {
      const projects = registeredProjects().map((project) => ({ ...project, name: registeredProjectName(project) }));
      if (options.json) console.log(JSON.stringify(projects, null, 2));
      else for (const entry of projects) console.log(`${entry.name}: ${entry.path}`);
    });
  project
    .command("status")
    .description("Inspect local setup and next steps without installing tools or executing checks")
    .option("--all", "Inspect all registered checkouts")
    .option("--json", "Print structured setup findings")
    .action(async (options: { all?: boolean; json?: boolean }) => {
      const statuses = await inspectProjects(
        options.all ? registeredProjects().map((item) => item.path) : [projectRoot()],
      );
      if (options.json || project.opts<{ json?: boolean }>().json) console.log(JSON.stringify(statuses, null, 2));
      else if (!statuses.length) console.log("No registered projects.");
      else for (const status of statuses) showProjectStatus(status);
    });
  project
    .command("add")
    .description("Register an existing Workbench checkout without changing its files")
    .argument("<path>", "Workbench project directory")
    .action(async (path: string) => {
      const cancellation = processCancellation();
      try {
        await registerConsumingProject(path, cancellation.signal);
        const directory = resolve(path),
          selected = readToolPin(directory),
          distribution = distributionRoot(directory),
          executing = executingToolPin(distribution);
        if (selected && (!executing || !sameToolPin(selected, executing))) {
          await dispatchWorkbench(
            toolSpecification(selected),
            ["registration-check"],
            directory,
            { ...process.env, WORKBENCH_PROJECT_ROOT: directory },
            distribution,
          );
          if (process.exitCode)
            throw new Error(
              "Registration was saved, but the project's selected Workbench release could not verify it. Update the executable pin or use a matching installed release before retrying; project files are unchanged.",
            );
        }
        console.log(`Registered ${path}.`);
      } finally {
        cancellation.close();
      }
    });
  project
    .command("relocate")
    .description("Update registration after moving a checkout, preserving its identity and local task queue")
    .argument("<source>", "Saved project name, previous path, or registration ID")
    .argument("<path>", "Moved Workbench checkout")
    .option("--json", "Print the relocation preview as JSON")
    .option("--apply", "Apply the reviewed relocation")
    .option("--expected <digest>", "Exact digest of the relocation preview")
    .action(async (source: string, path: string, options: ProjectMigrationOptions) => {
      const plan = inspectProjectRelocation(source, path);
      if (
        !(await confirmProjectMigration(plan, options, () => {
          console.log(
            `Move registration ${plan.registration} from ${JSON.stringify(plan.previous)} to ${JSON.stringify(plan.destination)}.`,
          );
          console.log(`Root scope: ${plan.oldScope} → ${plan.newScope}`);
        }))
      )
        return;
      const cancellation = processCancellation();
      try {
        await relocateConsumingProject(source, path, plan.digest, cancellation.signal);
        if (options.json) console.log(JSON.stringify({ ...plan, applied: true }, null, 2));
        else console.log(`Updated project location to ${JSON.stringify(plan.destination)}.`);
      } finally {
        cancellation.close();
      }
    });
  project
    .command("recover")
    .description("Release a registry metadata lock only when its local writer is provably gone")
    .action(() => {
      recoverProjectRegistry();
      console.log("Abandoned registry lock recovered.");
    });
  project
    .command("retire")
    .description("Unregister a checkout and retain its caches and evidence")
    .argument("[path]", "Project directory, including a missing checkout")
    .option("--temporary", "Require proof of completed local CI recovery")
    .option("--json", "Print the retirement plan")
    .option("--apply", "Apply the reviewed retirement")
    .option("--digest <sha256>", "Exact digest of the retirement plan")
    .action(
      async (
        path: string | undefined,
        options: { json?: boolean; apply?: boolean; digest?: string; temporary?: boolean },
      ) => {
        if (!path) {
          if (!options.temporary || options.apply)
            throw new Error("Choose a project path or list candidates with --temporary");
          const candidates = retiredCIRegistrations();
          if (options.json) console.log(JSON.stringify(candidates, null, 2));
          else if (!candidates.length) console.log("No recovered local CI registrations.");
          else for (const { project, digest } of candidates) console.log(project + "\nReview SHA-256: " + digest);
          return;
        }
        const { project, digest } = projectRetirement(path, options.temporary);
        if (options.apply) {
          if (!options.digest) throw new Error("Supply --digest with the reviewed retirement plan");
          await retireProject(project, options.digest, options.temporary);
        }
        if (options.json) console.log(JSON.stringify({ project, digest, applied: options.apply === true }, null, 2));
        else if (options.apply) console.log(`Retired ${project}. Caches and evidence retained.`);
        else
          console.log(
            `Retire ${project} and retain its caches and evidence.\n\nReview SHA-256: ${digest}\nUse --apply --digest SHA256 after review.`,
          );
      },
    );
  project
    .command("remove")
    .description("Verify and remove owned project caches, then remove registration")
    .argument("[path]", "Project directory, including a missing checkout")
    .option("--temporary", "Require proof of completed local CI recovery")
    .option("--json", "Print the reviewed removal plan")
    .option("--apply", "Apply removal after reviewing the plan")
    .option("--digest <sha256>", "Exact digest of the reviewed removal plan")
    .action(async (path: string, options: { json?: boolean; apply?: boolean; digest?: string }) => {
      const plan = await projectCachePlan(path);
      if (options.json && !options.apply) {
        console.log(JSON.stringify(plan, null, 2));
        return;
      }
      if (!options.json) {
        console.log(
          `Remove ${JSON.stringify(plan.project)} from registered projects and delete ${formatBytes(plan.bytes)} of owned caches.`,
        );
        if (plan.blocked.length)
          console.log("Project removal is blocked. The estimates below apply to clearing eligible caches separately.");
        for (const line of cacheSpaceLines(plan.space)) console.log(line);
        console.log(`Review SHA-256: ${plan.digest}`);
        for (const report of plan.reports) {
          for (const entry of report.entries)
            console.log(`Cache: ${JSON.stringify(entry.directory)} (${formatBytes(entry.bytes)})`);
          for (const entry of report.builders?.entries ?? []) console.log(`Builder: ${JSON.stringify(entry.key)}`);
          for (const entry of report.images?.entries ?? []) console.log(`Image: ${JSON.stringify(entry.reference)}`);
        }
        for (const reason of plan.blocked) console.log(`Retained: ${JSON.stringify(reason)}`);
      }
      let apply = options.apply === true;
      if (apply && options.digest !== plan.digest)
        throw new Error("Supply --digest with the reviewed plan's exact SHA-256");
      if (!apply && process.stdin.isTTY && process.stdout.isTTY) {
        const input = createInterface({ input: process.stdin, output: process.stdout });
        try {
          apply = /^y(?:es)?$/i.test(
            (await input.question("Delete these caches and remove registration? [y/N] ")).trim(),
          );
        } finally {
          input.close();
        }
      }
      if (!apply) {
        console.log("Preview only. Use --apply --digest SHA256 after review. Project files are preserved.");
        return;
      }
      await applyProjectCachePlan(plan, true);
      if (options.json)
        console.log(JSON.stringify({ applied: true, project: plan.project, digest: plan.digest }, null, 2));
      else console.log("Owned caches removed and registration declined. Project files are preserved.");
    });
}
