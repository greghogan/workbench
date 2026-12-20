import { showProjectStatus } from "./project-status.js";
import { projectStatus } from "../core/projects/project-status.js";
import { projectPaths } from "../core/projects/project-paths.js";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "smol-toml";
import { reconcileCollection } from "../core/collections/collection-reconcile.js";
import { acceptCollectionAdoption, initialCollectionSource } from "../core/collections/initial-collection.js";
import type { CommitStyle } from "../core/configuration/config-schema.js";
import { projectsFromData, readConfig, readProjects } from "../core/projects/project-configuration.js";
import { distributionRoot } from "../core/projects/project-context.js";
import { ProjectEdits } from "../core/projects/project-edits.js";
import { projectName } from "../core/projects/project-hierarchy.js";
import { defaultId } from "../core/projects/project-identity.js";
import { registerInitializedProject } from "../core/projects/project-registration.js";
import { hookStatus, planProject, planGitHooks } from "../core/projects/projects.js";
import { synchronize } from "../core/records/sync.js";
import { detail, kinds } from "../core/records/record-identity.js";
import { discoverLanguages, planDetectedLanguages, planLanguage } from "../core/toolchains/languages.js";

import { planDirenv } from "../core/execution/environments/direnv.js";

export interface InitOptions {
  direnv?: boolean;
  workbenchCollection?: boolean;
  yes?: boolean;
  id?: string;
  name?: string;
  language?: string;
  rockspec?: string;
  buildSystem?: string;
  root?: string;
  adopt?: boolean;
  recordsOnly?: boolean;
  hooks?: boolean;
  commitStyle?: CommitStyle;
  check?: string[];
  plan?: boolean;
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
  if (!options.language && (options.rockspec || options.buildSystem))
    throw new Error("--rockspec and --build-system require --language");
  if (!options.language && !options.adopt && !options.recordsOnly)
    throw new Error(
      "select --language LANGUAGE, --adopt for existing code, or --records-only; run 'workbench language' for all supported starters",
    );
  const registryPath = join(root, projectPaths.projects);
  const adoptCollection = options.workbenchCollection ?? !existsSync(registryPath);
  const id = options.id ?? (existsSync(registryPath) ? readProjects(root)[0]?.id : undefined) ?? defaultId(root);
  const edits = new ProjectEdits(root);
  const languages = options.adopt && !options.language ? discoverLanguages(root, ".") : [];
  planProject(edits, id, {
    ...(options.name === undefined ? {} : { name: options.name }),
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
    language = languages[0]?.[0];
  }
  if (options.adopt && !options.language) planDetectedLanguages(edits, ".", language);
  const discovered = languages.find(([id]) => id === language)?.[2];
  const buildSystem = options.buildSystem ?? (discovered?.length === 1 ? discovered[0] : undefined);
  if (language)
    planLanguage(edits, language, options.root ?? ".", {
      adopt: options.adopt === true,
      id,
      ...(options.rockspec === undefined ? {} : { rockspec: options.rockspec }),
      ...(buildSystem === undefined ? {} : { buildSystem }),
      ...(options.check === undefined ? {} : { check: options.check }),
    });
  if (options.direnv) planDirenv(edits);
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
  const packageRoot = options.root ?? ".";
  if (
    !options.language &&
    !languages.some(([id]) => id === "javascript" || id === "typescript") &&
    existsSync(join(root, packageRoot, "package.json")) &&
    !options.recordsOnly
  )
    console.log(
      "Found package.json. If it belongs to the application, select --adopt --language javascript or --language typescript.",
    );
  const plannedPin = parse(edits.read(projectPaths.config) ?? "").tool as
    { repository: string; revision: string } | undefined;
  if (plannedPin && edits.files.has(projectPaths.config))
    console.log(
      `Workbench source: ${plannedPin.repository} at ${plannedPin.revision}. Other checkouts need a signed archive or access to this exact revision (workbench install --pin --build).`,
    );
  if (options.plan) {
    console.log(`Initialization plan for ${name}\n${root}\n`);
    for (const file of edits.files.values())
      console.log(`  ${file.previous === undefined ? "Create" : "Update"} ${file.path}`);
    if (collection) console.log(`  Adopt Workbench ADR collection at ${collection.commit}`);
    console.log("  Refresh record maps and agent context");
    if (!hasGit) console.log("  Initialize Git");
    if (options.hooks && (!hasGit || !hookStatus(root).enabled)) console.log("  Enable Workbench Git gates");
    console.log("  Register this checkout if needed");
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
      adopted = await reconcileCollection(root, collection.source, {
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
  try {
    await registerInitializedProject(root);
    activate?.();
  } catch (error) {
    throw new Error(
      "Project files retained. Resolve the problem and rerun workbench init" + (options.hooks ? " --hooks" : "") + ".",
      { cause: error },
    );
  }
  if (options.direnv)
    console.log("Direnv hooks are ready. Review each .envrc and activate it with 'direnv allow' in that root.");
  console.log(`Initialized ${name}\n`);
  showProjectStatus(projectStatus(root), [
    options.recordsOnly ? "Run workbench validate." : "Inspect workbench check --list, then run workbench check.",
  ]);
}
