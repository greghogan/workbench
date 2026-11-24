import { projectPaths } from "../core/projects/project-paths.js";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "smol-toml";
import { reconcileCollection } from "../core/collections/collection-reconcile.js";
import { acceptCollectionAdoption, initialCollectionSource } from "../core/collections/initial-collection.js";
import type { CommitStyle } from "../core/configuration/config-schema.js";
import { terminalTable } from "../core/diagnostics/terminal-table.js";
import { validateCommitPolicy } from "../core/git/commit.js";
import {
  projectsFromData,
  hasApplicationChecks,
  readConfig,
  readLanguageRoots,
  readProjects,
} from "../core/projects/project-configuration.js";
import { distributionRoot } from "../core/projects/project-context.js";
import { ProjectEdits } from "../core/projects/project-edits.js";
import { projectName } from "../core/projects/project-hierarchy.js";
import { defaultId } from "../core/projects/project-identity.js";
import { registerInitializedProject } from "../core/projects/project-registration.js";
import { hookStatus, planProject, planGitHooks } from "../core/projects/projects.js";
import { synchronize } from "../core/records/sync.js";
import { detail, kinds } from "../core/records/record-identity.js";
import { readText } from "../core/runtime/files.js";
import { detected, planLanguage } from "../core/toolchains/languages.js";
import { reviewStatus, ReviewSource } from "../core/review/review-service.js";
import { quote } from "../core/toolchains/toolchains.js";

export interface InitOptions {
  workbenchCollection?: boolean;
  yes?: boolean;
  id?: string;
  name?: string;
  language?: string;
  root?: string;
  adopt?: boolean;
  recordsOnly?: boolean;
  hooks?: boolean;
  commitStyle?: CommitStyle;
  check?: string[];
  plan?: boolean;
  detectedLanguages?: string[];
}

/** The preview and application share the same validated file plan; initialization never runs project commands. */
export async function initializeProject(requested: string, options: InitOptions): Promise<void> {
  const root = resolve(requested);
  const gitAvailable = spawnSync("git", ["--version"], { encoding: "utf8" });
  if (gitAvailable.status !== 0) throw new Error("Git is required; install Git before initializing Workbench");
  if (existsSync(root) && (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()))
    throw new Error(`${root}: select a real project directory`);
  if (options.recordsOnly && (options.language || options.adopt || options.check?.length))
    throw new Error("--records-only cannot be combined with application initialization or checks");
  if (options.root && options.root !== "." && !options.language) throw new Error("--root requires --language");
  if (!options.language && !options.adopt && !options.recordsOnly)
    throw new Error(
      "select --language LANGUAGE, --adopt for existing code, or --records-only; run 'workbench language' for all supported starters",
    );
  const registryPath = join(root, projectPaths.projects);
  const adoptCollection = options.workbenchCollection ?? !existsSync(registryPath);
  const id = options.id ?? (existsSync(registryPath) ? readProjects(root)[0]?.id : undefined) ?? defaultId(root);
  const edits = new ProjectEdits(root);
  const languages =
    options.adopt && !options.language
      ? (options.detectedLanguages ?? detected(root, ".").map(([language]) => language))
      : [];
  planProject(edits, id, {
    ...(options.name === undefined ? {} : { name: options.name }),
    languages,
    ...(options.commitStyle === undefined ? {} : { commitStyle: options.commitStyle }),
    ...(options.recordsOnly ? { recordsOnly: true } : {}),
  });
  for (const path of ["AGENTS.md", ".gitignore", ".gitattributes", projectPaths.charter]) edits.read(path); // Reject filesystem conflicts before publishing any files.
  if (edits.read(projectPaths.charter) === undefined) edits.create(projectPaths.charter, "");
  const projects = projectsFromData(parse(edits.read(projectPaths.projects) ?? ""), registryPath);
  for (const project of projects) {
    const prefix = project.path === "." ? "" : `${project.path}/`;
    for (const path of [
      ...kinds.map((kind) => `workbench/${detail(kind).map}`),
      projectPaths.state,
      projectPaths.releaseIndex,
    ])
      edits.read(`${prefix}${path}`);
  }
  let language = options.language;
  if (!language && options.adopt && options.check?.length) {
    if (languages.length !== 1)
      throw new Error("select --language LANGUAGE to associate --check with an existing root");
    language = languages[0];
  }
  if (language)
    planLanguage(edits, language, options.root ?? ".", {
      adopt: options.adopt === true,
      id,
      ...(options.check === undefined ? {} : { check: options.check }),
    });
  const distribution = distributionRoot(root);
  const collectionExists =
    existsSync(join(root, projectPaths.config)) &&
    readConfig(root).collections?.sources?.some((pin) => pin.id === "workbench");
  if (adoptCollection && !collectionExists && projects.some((project) => project.id === "workbench"))
    throw new Error(
      "The initial collection uses namespace 'workbench'; choose another --id or use --no-workbench-collection.",
    );
  const collection = adoptCollection && !collectionExists ? initialCollectionSource(distribution) : undefined;
  const hasGit = existsSync(join(root, ".git"));
  if (hasGit) {
    const repository = spawnSync("git", ["-C", root, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
    if (repository.status !== 0 || realpathSync.native(repository.stdout.trim()) !== realpathSync.native(root))
      throw new Error("select the project's Git repository root; use --root for an application subdirectory");
  }
  const activate = options.hooks ? planGitHooks(edits, distribution, hasGit) : undefined;
  const name = projects[0] ? projectName(projects[0]) : id;
  if (options.plan) {
    console.log(`Initialization plan for ${name}\n${root}\n`);
    for (const file of edits.files.values())
      console.log(`  ${file.previous === undefined ? "Create" : "Update"} ${file.path}`);
    if (collection) console.log(`  Adopt Workbench ADR collection at ${collection.commit}`);
    console.log("  Refresh record maps and agent context");
    if (!hasGit) console.log("  Initialize Git");
    if (options.hooks) console.log("  Enable Workbench Git gates");
    return;
  }
  mkdirSync(root, { recursive: true });
  if (!hasGit) {
    const git = spawnSync("git", ["-C", root, "init", "--quiet"], { encoding: "utf8" });
    if (git.status !== 0) throw new Error(`cannot initialize Git: ${git.stderr.trim()}`);
  }
  edits.apply();
  if (collection) {
    let adopted;
    try {
      adopted = reconcileCollection(root, collection.source, {
        commit: collection.commit,
        ...(collection.fetchFrom ? { fetchFrom: collection.fetchFrom } : {}),
        id: "workbench",
        visibility: "public",
      });
    } catch (error) {
      throw new Error(
        "Project scaffold retained, but initial collection adoption failed. Correct the cause and rerun workbench init --workbench-collection.",
        { cause: error },
      );
    }
    if (options.yes) acceptCollectionAdoption(root, adopted);
  }
  synchronize(root, true, () => undefined);
  await registerInitializedProject(root);
  activate?.();
  console.log(`Initialized ${name}\n`);
  const roots = readLanguageRoots(root);
  const checks = readConfig(root);
  const pin = checks.collections?.sources?.find((entry) => entry.id === "workbench");
  const pending =
    pin &&
    reviewStatus(root, ReviewSource.Working).changes.some(
      (change) => change.path.startsWith("workbench/collections/workbench/") && !change.approved,
    );
  const hooks = hookStatus(root);
  const configured = hasApplicationChecks(checks);
  console.log(
    terminalTable(
      ["Setting", "Value"],
      [
        ["Directory", root],
        ["Languages", [...new Set(roots.map((entry) => entry.language))].join(", ") || "Not selected"],
        ["Workbench executable", checks.tool?.revision ?? "Self-hosted"],
        [
          "Workbench ADR collection",
          pin
            ? (pin.commit ?? pin.revision) + (pending ? " (acceptance pending)" : " (review current)")
            : "Not selected",
        ],
        [
          "Checks",
          configured
            ? "Application checks configured"
            : checks.checks?.allow_empty
              ? "Workbench documents only"
              : "Application checks not configured",
        ],
        ["Hook files", hooks.complete ? ".githooks/ installed" : "Workbench hook set incomplete or absent"],
        [
          "Git hooks",
          hooks.enabled ? "Workbench gates enabled" : hooks.path ? "Selected path: " + hooks.path : "Default Git hooks",
        ],
        ["Commit messages", validateCommitPolicy(root).style],
      ],
    ),
  );
  const next: string[] = [];
  if (!readText(join(root, projectPaths.charter)).trim())
    next.push(`Write ${projectPaths.charter}, or open workbench serve to edit it.`);
  if (options.hooks)
    next.push("Commit .githooks/ with the project. Enable it in each new clone with workbench init --hooks.");
  else if (hooks.complete && !hooks.enabled && !hooks.path)
    next.push("Enable the tracked hooks in this clone with workbench init --hooks.");
  if (collection || pending) {
    if (pending)
      next.push(
        "Accept the collection with workbench collection accept workbench --yes, or review its records individually.",
      );
    if (collection)
      next.push("Before committing, stage the collection reference: workbench collection stage workbench.");
  }
  if (language) {
    const path = quote(options.root ?? ".");
    next.push(`Install language tools: workbench tools install --path ${path}`);
    next.push(`Prepare dependencies: workbench prepare --path ${path}`);
  }
  if (options.adopt && !options.check?.length && !configured)
    next.push("Connect your application checks; see docs/adoption.md.");
  next.push(
    options.recordsOnly ? "Run workbench validate." : "Inspect workbench check --list, then run workbench check.",
  );
  console.log("\nNext steps");
  next.forEach((step, index) => {
    console.log(`  ${String(index + 1)}. ${step}`);
  });
}
