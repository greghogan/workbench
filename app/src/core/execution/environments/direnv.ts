import { projectPaths } from "../../projects/project-paths.js";
import { join } from "node:path";
import type { BuildPaths } from "../../artifacts/builds.js";
import { parse } from "smol-toml";
import { languageRootsFromData } from "../../projects/project-configuration.js";
import { ProjectEdits } from "../../projects/project-edits.js";
import { userConfigPath } from "../../configuration/user-config.js";

const start = "# >>> Workbench direnv >>>";
const end = "# <<< Workbench direnv <<<";
const block = [
  start,
  "if command -v workbench >/dev/null 2>&1; then",
  "    _workbench_exports=$(workbench paths --direnv) || exit",
  '    eval "$_workbench_exports"',
  "    unset _workbench_exports",
  "fi",
  end,
].join("\n");
const managed = /^# >>> Workbench direnv >>>\r?\n[\s\S]*?^# <<< Workbench direnv <<<\r?$/m;
const localSource =
  /^(?:source_env_if_exists|source_env|source|\.)[ \t]+(?:\.envrc\.local|'\.envrc\.local'|"\.envrc\.local")[ \t]*(?:#.*)?\r?$/m;

function integrated(contents: string | undefined, path: string): string {
  if (contents === undefined) return `${block}\n\nwatch_file .envrc.local\nsource_env_if_exists .envrc.local\n`;
  if (contents.includes(start) || contents.includes(end)) {
    if (contents.split(start).length !== 2 || contents.split(end).length !== 2 || !managed.test(contents))
      throw new Error(`${path}: repair the incomplete or duplicate Workbench direnv block before setup`);
    return contents.replace(managed, () => block);
  }
  const local = localSource.exec(contents);
  if (local) return `${contents.slice(0, local.index)}${block}\n\n${contents.slice(local.index)}`;
  if (contents.split(/\r?\n/).some((line) => !line.trimStart().startsWith("#") && line.includes(".envrc.local")))
    throw new Error(`${path}: use a separate 'source_env_if_exists .envrc.local' line before integrating direnv`);
  return `${contents}${contents && !contents.endsWith("\n") ? "\n" : ""}\n${block}\n\nwatch_file .envrc.local\nsource_env_if_exists .envrc.local\n`;
}

/** Plan every edit before writing, preserving shell code outside Workbench's marked block. */
export function planDirenv(edits: ProjectEdits): void {
  const registry = edits.read(projectPaths.projects);
  const roots = registry ? languageRootsFromData(parse(registry), projectPaths.projects) : [];
  for (const directory of new Set([".", ...roots.map((entry) => entry.path)])) {
    const prefix = directory === "." ? "" : directory + "/";
    const path = prefix + ".envrc";
    edits.write(path, integrated(edits.read(path), path));
    const local = path + ".local";
    if (edits.read(local) === undefined)
      edits.create(local, "# Optional personal environment settings for this build root.\n", 0o600);
  }
  const original = edits.read(".gitignore") ?? "";
  const missing = [".direnv/", ".envrc.local"].filter((rule) => !original.split(/\r?\n/).includes(rule));
  if (missing.length)
    edits.write(
      ".gitignore",
      original + (original && !original.endsWith("\n") ? "\n" : "") + missing.join("\n") + "\n",
    );
}

export function configureDirenv(root: string): void {
  const edits = new ProjectEdits(root);
  planDirenv(edits);
  edits.apply();
}

/** Watch the same tool inputs used for build identity, including absent files and personal configuration. */
export function direnvWatchPaths(root: string, paths: BuildPaths): string[] {
  const owner = process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? root;
  return [
    ...new Set([
      userConfigPath(),
      join(root, projectPaths.config),
      join(root, projectPaths.projects),
      join(owner, projectPaths.local),
      join(paths.projectDirectory, ".envrc.local"),
      ...paths.inputs,
    ]),
  ];
}
