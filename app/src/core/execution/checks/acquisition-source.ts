import { mkdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { materializeGitTree, readGitTree } from "../../git/git-snapshot.js";
import { acquisitionPolicyDirectory } from "../../collections/policy-compatibility.js";
import { languageRootsFromData, readConfig, readProjects } from "../../projects/project-configuration.js";
import { projectPaths } from "../../projects/project-paths.js";
import { readConfigurationToml } from "../../configuration/configuration-snapshot.js";
import { registeredRootPath } from "../../runtime/paths.js";
import { nativeToolVersionFiles } from "../../toolchains/native/native-assets.js";
import { currentExecutionEnvironment, withExecutionEnvironment } from "../environments/execution-context.js";
import { executionPreference, withDevelopmentSelection } from "../environments/environments.js";
import { planChecks, type CheckSelection } from "./check-plan.js";
import { readChecks } from "./check-configuration.js";
import { checkInputPaths, checkScopes } from "./check-input-scope.js";

export type AcquisitionSelection = Pick<
  CheckSelection,
  | "compiler"
  | "compilerVersion"
  | "environment"
  | "path"
  | "profile"
  | "project"
  | "toolchain"
  | "verbose"
  | "workspace"
> & { staged?: boolean };

export const acquisitionRoles = ["setup", "acquire"];

interface ScopedAcquisition {
  fingerprint: string;
}

/** Give local preparation separate policy and input views of the same Git tree when scoping is possible. */
export function materializeAcquisitionSource(
  root: string,
  tree: string,
  source: string,
  selection: Omit<AcquisitionSelection, "staged">,
): string {
  const scoped = materializeScopedAcquisitionSource(root, tree, source, selection, [], "separate");
  if (typeof scoped === "string") {
    materializeGitTree(root, tree, source);
    return source;
  }
  const policy = acquisitionPolicyDirectory(source);
  mkdirSync(policy);
  const entries = readGitTree(root, tree);
  const projects = readProjects(source);
  const collections = readConfig(source).collections?.sources ?? [];
  const projectRecords = projects.flatMap(({ path }) => {
    const prefix = path === "." ? "" : `${path}/`;
    const directory = `${prefix}workbench`;
    return [prefix + projectPaths.charter, `${directory}/decisions`, ...(entries.has(directory) ? [directory] : [])];
  });
  const policyPaths = new Set(
    checkInputPaths(entries.keys())([
      ...projectDeclarations,
      ...projectRecords,
      ...collections.map(({ id }) => `workbench/collections/${id}`),
    ]),
  );
  materializeGitTree(root, tree, policy, [...policyPaths]);
  return policy;
}

const projectDeclarations = [
  projectPaths.config,
  projectPaths.projects,
  projectPaths.automation,
  projectPaths.profiles,
];

/** Return an empty destination when the acquisition must use the complete tree. */
export function materializeScopedAcquisitionSource(
  root: string,
  tree: string,
  source: string,
  selection: Omit<AcquisitionSelection, "staged">,
  extraInputs: readonly string[] = [],
  projectPolicy: "source" | "separate" = "source",
): ScopedAcquisition | string {
  if (process.platform !== "win32" && (!selection.environment || selection.environment === "native")) {
    const files = readGitTree(root, tree);
    const declarations = projectDeclarations.filter((path) => files.has(path));
    if (declarations.every((path) => files.get(path)?.mode === "100644" || files.get(path)?.mode === "100755")) {
      materializeGitTree(root, tree, source, declarations);
      const result = tryMaterializeScopedAcquisition(
        root,
        tree,
        source,
        files,
        declarations,
        selection,
        extraInputs,
        projectPolicy,
      );
      if (typeof result !== "string") return result;
      rmSync(source, { recursive: true });
      mkdirSync(source);
      return result;
    }
    return "the captured configuration contains a non-file entry";
  }
  return "the selected platform or environment uses the whole tree";
}

function tryMaterializeScopedAcquisition(
  root: string,
  tree: string,
  source: string,
  files: ReturnType<typeof readGitTree>,
  declarations: string[],
  selection: Omit<AcquisitionSelection, "staged">,
  extraInputs: readonly string[],
  projectPolicy: "source" | "separate",
): ScopedAcquisition | string {
  const selectPaths = checkInputPaths(files.keys());
  try {
    const config = readConfig(source);
    if (!Object.keys(config.input_groups ?? {}).length) return "no input groups are declared";
    const projects = readProjects(source);
    const registry = join(source, projectPaths.projects);
    const roots = new Set([
      ...projects.map(({ path }) => path),
      ...languageRootsFromData(readConfigurationToml(registry), registry).map(({ path }) => path),
      ...(config.check ?? []).map(({ path }) => path ?? "."),
    ]);
    for (const path of roots) {
      registeredRootPath(path, "acquisition root");
      if (path === ".") continue;
      if (files.has(path) || selectPaths([path])[Symbol.iterator]().next().done)
        return `the registered root '${path}' is unavailable in the captured tree`;
      mkdirSync(join(source, path), { recursive: true });
    }
    const checks = readChecks(source);
    const role = acquisitionRoles.filter((candidate) => checks.some((check) => check.role === candidate));
    if (!role.length) return "no setup or acquisition is configured";
    const plan = withExecutionEnvironment(
      { ...currentExecutionEnvironment(), WORKBENCH_LOCAL_CONFIG_ROOT: root, WORKBENCH_PROJECT_ROOT: source },
      () =>
        withDevelopmentSelection(
          source,
          selection.environment,
          selection.profile,
          () => {
            const environment = executionPreference(source, selection.environment, selection.profile);
            return planChecks(source, checks, { ...selection, role, ...(environment ? { environment } : {}) });
          },
          selection.workspace,
        ),
    );
    if (plan.sessions.some((session) => session.environment !== "native"))
      return "managed setup requires the whole tree";
    const scope = checkScopes(
      plan.sessions.flatMap(({ checks }) => checks),
      config.checks?.inputs,
    );
    if (scope.mode !== "scoped") return scope.reason;
    if (scope.paths.includes(".")) return "the acquisition selects the whole tree";
    const controls = projects.flatMap(({ path }) => {
      const directory = path === "." ? "workbench" : `${path}/workbench`;
      return [...selectPaths([directory])].filter((entry) => {
        const name = entry.slice(directory.length + 1);
        return (
          (projectPolicy === "source" &&
            (name === "CHARTER.md" ||
              name.startsWith("decisions/") ||
              /^collections\/[^/]+\/(?:CHARTER\.md$|decisions\/)/.test(name))) ||
          (!name.includes("/") && /\.(?:json|toml)$/.test(name))
        );
      });
    });
    const selected = new Set(
      selectPaths([
        ...scope.paths,
        ...extraInputs,
        ...controls,
        ...[...roots].flatMap((path) =>
          [...nativeToolVersionFiles, ".gitattributes", "package.json"].map((name) =>
            path === "." ? name : `${path}/${name}`,
          ),
        ),
      ]),
    );
    if ([...selected].some((path) => files.get(path)?.mode !== "100644" && files.get(path)?.mode !== "100755"))
      return "a selected input is a symbolic link or Git submodule";
    for (const path of declarations) selected.delete(path);
    materializeGitTree(root, tree, source, [...selected]);
    const inputs = [...declarations, ...selected].sort().map((path) => [path, files.get(path)]);
    return { fingerprint: createHash("sha256").update(JSON.stringify(inputs)).digest("hex") };
  } catch (error) {
    return `scoped planning failed: ${error instanceof Error ? error.message : String(error)}`;
  }
}
