import { writeDiagnosticText } from "../diagnostics/diagnostics.mjs";
import { workspaceSchemaVersion } from "./project-model.js";
import { projectPaths } from "./project-paths.js";
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, chmodSync, constants, existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { parse } from "smol-toml";
import { citationLibrarySetting } from "../citations/citations.js";
import { projectNameField, projectOptionDefaults, type CommitStyle } from "../configuration/config-schema.js";
import { editToml } from "../configuration/toml-edit.js";
import { initialToolPin } from "../distribution/project-tool-pin.js";
import { writeAtomic, writeNew } from "../runtime/file-publication.mjs";
import { readText } from "../runtime/files.js";
import { required } from "../runtime/invariants.js";
import { ownedPath } from "../runtime/paths.js";

import { hasApplicationChecks, readConfig, readProjects } from "./project-configuration.js";
import { distributionRoot } from "./project-context.js";
import { ProjectEdits } from "./project-edits.js";
import { projectIdPattern as validId } from "./project-identity.js";

export function planProject(
  edits: ProjectEdits,
  id: string,
  options: { name?: string; commitStyle?: CommitStyle; languages?: readonly string[]; recordsOnly?: boolean } = {},
): void {
  const root = edits.root;
  if (!validId.test(id)) throw new Error(`invalid root project ID: ${id}`);
  if (options.name !== undefined) projectNameField(options.name, "project.name");
  const projectsPath = projectPaths.projects;
  const registry = edits.read(projectsPath);
  if (registry !== undefined) {
    const existing = required(readProjects(root)[0], "root project").id;
    if (existing !== id) throw new Error(`root project is already registered as '${existing}'; --id cannot rename it`);
    if (options.name !== undefined) {
      const value = parse(registry);
      const entries = value.project as { name?: string }[];
      required(entries[0], "root project").name = options.name;
      edits.write(projectsPath, editToml(registry, value));
    }
  } else {
    const languages = options.languages ?? [];
    edits.create(
      projectsPath,
      `[[project]]\nid = ${JSON.stringify(id)}\n${options.name === undefined ? "" : `name = ${JSON.stringify(options.name)}\n`}path = "."\n` +
        languages.map((language) => `\n[[language_root]]\nlanguage = "${language}"\npath = "."\n`).join(""),
    );
  }
  const configPath = projectPaths.config;
  const configText = edits.read(configPath);
  if (configText === undefined) {
    const tool = initialToolPin(distributionRoot(root));
    edits.create(
      configPath,
      `schema_version = ${String(workspaceSchemaVersion)}\n\n[tool]\nrepository = ${JSON.stringify(tool.repository)}\nrevision = ${JSON.stringify(tool.revision)}\n` +
        '\n[markdown]\nwrap_width = 120\n\n[checks]\nenvironment = "native"\n' +
        (options.recordsOnly ? "allow_empty = true\n" : "") +
        '\n[compatibility]\nrequired = false\ndata = "ask"\n\n[commit]\n' +
        `style = "${options.commitStyle ?? projectOptionDefaults["commit.style"].value}"\nsubject_width = 50\nbody_width = 72\n\n[citations]\nlibrary_dir = "library/citations"\n`,
    );
  } else {
    const config = readConfig(root);
    const value = parse(configText);
    if (options.recordsOnly) {
      if (hasApplicationChecks(config)) throw new Error("--records-only cannot replace configured application checks");
      const checks = (value.checks ?? {}) as Record<string, boolean | string>;
      checks.allow_empty = true;
      value.checks = checks;
    }
    if (options.commitStyle !== undefined) {
      const commit = (value.commit ?? {}) as Record<string, string>;
      commit.style = options.commitStyle;
      value.commit = commit;
    }
    edits.write(configPath, editToml(configText, value));
  }
  if (!options.recordsOnly && edits.read("Makefile") === undefined)
    edits.create("Makefile", readText(join(distributionRoot(root), "Makefile")));
  const ignore = edits.read(".gitignore") ?? "";
  if (!ignore.split(/\r?\n/).includes(".workbench-cache-operations/"))
    edits.write(
      ".gitignore",
      ignore + (ignore && !ignore.endsWith("\n") ? "\n" : "") + ".workbench-cache-operations/\n",
    );
}

function git(root: string, args: string[]): string {
  return execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
}

export const gitHookNames = ["pre-commit", "pre-push", "commit-msg", "post-commit"] as const;
const pushDestinationHelper = ".githooks/push-destination.mjs";
export const gitHookFiles = [...gitHookNames, "verify-staged.mjs", "push-destination.mjs"] as const;

function regularHook(root: string, path: string): string | undefined {
  if (!lstatSync(join(root, ".githooks"), { throwIfNoEntry: false })?.isDirectory()) return;
  const file = join(root, path);
  return lstatSync(file, { throwIfNoEntry: false })?.isFile() ? file : undefined;
}

// Keep the development map for coverage without committing it to every consumer.
export function suppliedHook(path: string, source: string): Buffer {
  const bytes = readFileSync(source);
  if (path !== pushDestinationHelper) return bytes;
  const marker = bytes.lastIndexOf("\n//# sourceMappingURL=data:application/json");
  return marker < 0 ? bytes : bytes.subarray(0, marker + 1);
}

/** Only byte-identical, previously supplied files can be changed by a release update. */
export function matchesReleasedHook(root: string, distribution: string, path: string): boolean {
  const local = regularHook(root, path);
  const supplied = regularHook(distribution, path);
  return local !== undefined && supplied !== undefined && readFileSync(local).equals(suppliedHook(path, supplied));
}

/** Install the companion after a released pre-push hook has been refreshed. */
export function syncPushDestinationHelper(root: string, distribution: string): string[] {
  const output = join(root, pushDestinationHelper);
  if (lstatSync(output, { throwIfNoEntry: false }) || !matchesReleasedHook(root, distribution, ".githooks/pre-push"))
    return [];
  const supplied = regularHook(distribution, pushDestinationHelper);
  if (!supplied) return [];
  try {
    writeNew(output, suppliedHook(pushDestinationHelper, supplied), 0o644);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return [];
    throw error;
  }
  return [pushDestinationHelper];
}

function hookDifference(local: string, replacement: string): string {
  const left = lstatSync(local).size,
    right = lstatSync(replacement).size;
  if (replacement.endsWith(".mjs") || left + right > 64 * 1024)
    return `Local: ${local} (${String(left)} bytes)\nSupplied: ${replacement} (${String(right)} bytes)\nCompare these files with git diff --no-index.`;
  const result = spawnSync(
    "git",
    ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--", local, replacement],
    {
      encoding: "utf8",
    },
  );
  if (result.status !== 0 && result.status !== 1) throw result.error ?? new Error(result.stderr.trim());
  return result.stdout.length > 8192
    ? result.stdout.slice(0, 8192) + "\n… See git diff --no-index for the full comparison."
    : result.stdout.trimEnd();
}

export function refreshReleasedHooks(root: string, previous: string | undefined, next: string): void {
  for (const name of gitHookFiles) {
    const path = `.githooks/${name}`;
    const local = regularHook(root, path);
    if (local === undefined || matchesReleasedHook(root, next, path)) continue;
    const replacement = ownedPath(next, path);
    if (previous && matchesReleasedHook(root, previous, path))
      writeAtomic(local, suppliedHook(path, replacement), lstatSync(local).mode & 0o777);
    else if (!previous || !matchesReleasedHook(previous, next, path))
      writeDiagnosticText(
        `Preserved project hook ${path}. Proposed release changes:\n${hookDifference(local, replacement)}`,
      );
  }
}

function configuredHooks(root: string) {
  const configured = spawnSync("git", ["-C", root, "config", "--get", "core.hooksPath"], { encoding: "utf8" });
  if (configured.status !== 0 && configured.status !== 1) throw new Error(configured.stderr.trim());
  const current = configured.stdout.trim();
  return current;
}

function selectedHooks(root: string, distribution: string) {
  const current = configuredHooks(root);
  if (current && current !== ".githooks" && current !== join(distribution, ".githooks"))
    throw new Error(
      `core.hooksPath already points to '${current}'. Use 'workbench init' without --hooks to retain it. See docs/adoption.md for composing the Workbench hooks with an existing hook chain.`,
    );
  if (!current) {
    const hooks = git(root, ["rev-parse", "--git-path", "hooks"]);
    for (const name of gitHookNames) {
      const path = isAbsolute(hooks) ? join(hooks, name) : join(root, hooks, name);
      if (existsSync(path))
        throw new Error(
          `active Git hook ${path} already exists; omit --hooks and compose the Workbench gates explicitly`,
        );
    }
  }
  return current;
}

export function hookStatus(root: string) {
  const selected = spawnSync("git", ["-C", root, "rev-parse", "--show-prefix", "--git-path", "hooks"], {
    encoding: "utf8",
  });
  const path = selected.status === 0 ? configuredHooks(root) : "";
  // Git resolves the effective hook directory, including worktree and command-line configuration.
  const selectedPath =
    path && /^\r?\n/.test(selected.stdout) ? selected.stdout.replace(/^\r?\n|\r?\n$/g, "") : undefined;
  const managed = selectedPath !== undefined && resolve(root, selectedPath) === resolve(root, ".githooks");
  const unavailable: string[] = [];
  const nonExecutable: string[] = [];
  for (const name of gitHookFiles) {
    const path = ".githooks/" + name;
    let file: string | undefined;
    try {
      file = regularHook(root, path);
      if (file) accessSync(file, constants.R_OK);
    } catch {
      file = undefined;
    }
    if (!file) {
      unavailable.push(path);
      continue;
    }
    if (process.platform !== "win32" && !name.endsWith(".mjs")) {
      try {
        accessSync(file, constants.X_OK);
      } catch {
        nonExecutable.push(path);
      }
    }
  }
  const complete = unavailable.length === 0;
  return { path, complete, managed, unavailable, nonExecutable, enabled: managed && complete && !nonExecutable.length };
}

export function managedHookWarnings(hooks: ReturnType<typeof hookStatus>): string[] {
  if (!hooks.managed) return [];
  const warnings: string[] = [];
  if (hooks.unavailable.length)
    warnings.push(
      `Selected Workbench Git hook files are missing or unusable: ${hooks.unavailable.join(", ")}. Restore the files from Git or run 'workbench init --hooks'.`,
    );
  if (hooks.nonExecutable.length)
    warnings.push(
      `Selected Workbench Git hooks need executable permissions. Run 'chmod +x ${hooks.nonExecutable.join(" ")}'.`,
    );
  return warnings;
}

/** Preview exactly which files this checkout needs. Revalidate the selection before activating Git hooks. */
export function planGitHooks(edits: ProjectEdits, distribution: string, hasGit: boolean) {
  const root = edits.root;
  const current = hasGit ? selectedHooks(root, distribution) : undefined;
  const files = gitHookFiles.map((name) => {
    const path = ".githooks/" + name;
    const supplied = regularHook(distribution, path);
    if (!supplied) throw new Error("missing Workbench " + name + " hook");
    const contents = root === distribution ? readText(supplied) : suppliedHook(path, supplied).toString();
    const local = edits.read(path);
    const executable = !name.endsWith(".mjs");
    if (local === undefined) edits.create(path, contents, executable ? 0o755 : 0o644);
    else if (local !== contents)
      throw new Error(
        `${path}: preserve the existing hook and integrate explicitly; use initialization without --hooks\n${hookDifference(join(root, path), supplied)}`,
      );
    return { path, contents, executable };
  });
  return () => {
    const now = selectedHooks(root, distribution);
    if (hasGit && now !== current) throw new Error("Git hook selection changed during initialization");
    for (const { path, contents, executable } of files) {
      const local = regularHook(root, path);
      if (!local || readText(local) !== contents) throw new Error(path + ": hook changed during initialization");
      if (executable && process.platform !== "win32") {
        const mode = lstatSync(local).mode & 0o777;
        if (!(mode & 0o100)) chmodSync(local, mode | 0o100);
      }
    }
    if (now !== ".githooks") git(root, ["config", "--local", "core.hooksPath", ".githooks"]);
    if (!hookStatus(root).enabled) throw new Error("Git did not activate the Workbench hooks");
    syncCitationStorage(root);
  };
}

export function configureGitHooks(
  root: string,
  distribution: string,
  report: (message: string) => void = console.log,
): void {
  const repository = realpathSync.native(git(root, ["rev-parse", "--show-toplevel"]));
  if (repository !== realpathSync.native(root)) throw new Error("setup must run for the project repository root");
  const edits = new ProjectEdits(root);
  const activate = planGitHooks(edits, distribution, true);
  edits.apply();
  activate();
  report("Enabled Workbench Git change gates");
}

export function syncCitationStorage(root: string): void {
  const attributes = ownedPath(root, ".gitattributes");
  const rule = "**/workbench/citations/**/CIT-*/** -text";
  const contents = existsSync(attributes) ? readText(attributes) : "";
  if (!contents.split(/\r?\n/).includes(rule)) {
    const prefix = contents ? `${contents}${contents.endsWith("\n") ? "" : "\n"}\n` : "";
    writeAtomic(attributes, `${prefix}# Preserve citation supporting bytes and upstream digests.\n${rule}\n`);
  }
  if (readConfig(root).citations === undefined) return;
  const ignore = ownedPath(root, ".gitignore");
  const library = citationLibrarySetting(root);
  const original = existsSync(ignore) ? readText(ignore) : "";
  const lines = new Set(original.split(/\r?\n/));
  const escape = (value: string) => value.replace(/[\\*?[\]#! ]/g, "\\$&");
  const additions = readProjects(root)
    .map((project) => `/${escape([project.path === "." ? "" : project.path, library].filter(Boolean).join("/"))}/`)
    .filter((line) => !lines.has(line));
  if (additions.length) {
    const prefix = original ? `${original}${original.endsWith("\n") ? "" : "\n"}\n` : "";
    writeAtomic(
      ignore,
      `${prefix}# Local citation documents; bibliographic records remain tracked.\n${additions.join("\n")}\n`,
    );
  }
}
