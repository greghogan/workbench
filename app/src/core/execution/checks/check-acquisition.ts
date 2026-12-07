import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { isAbsolute, join, relative, sep } from "node:path";
import { buildStorageSettings } from "../../artifacts/builds.js";
import { finishDependencyPreparation } from "../../artifacts/devcontainer-cache.js";
import { cacheScratchRoot } from "../../storage/storage.js";
import { materializeGitTree, readGitTree, stagedReviewTree, workingReviewTree } from "../../git/git-snapshot.js";
import { distributionRoot } from "../../projects/project-context.js";
import { languageRootsFromData, readConfig, readProjects } from "../../projects/project-configuration.js";
import { projectPaths } from "../../projects/project-paths.js";
import { selfHostedCheckout, workbenchLauncherPath } from "../../distribution/launcher-identity.js";
import { readConfigurationToml } from "../../configuration/configuration-snapshot.js";
import { registeredRootPath } from "../../runtime/paths.js";
import { nativeToolVersionFiles } from "../../toolchains/native/native-assets.js";
import { createOwnedScratch } from "../../runtime/owned-scratch.mjs";
import { processCancellation, runOwnedChild } from "../../runtime/owned-child.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import { checkPolicyCompatibility } from "../../collections/policy-compatibility.js";
import { currentExecutionEnvironment, withExecutionEnvironment } from "../environments/execution-context.js";
import { executionPreference, withDevelopmentSelection } from "../environments/environments.js";
import { planChecks, type CheckSelection } from "./check-plan.js";
import { inspectChecks, runChecks } from "./checks.js";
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

const acquisitionRoles = ["setup", "acquire"];

interface ScopedAcquisition {
  fingerprint: string;
}

/** Select from an immutable Git tree, including the control files the child uses to plan and verify the acquisition. */
export function materializeAcquisitionSource(
  root: string,
  tree: string,
  source: string,
  selection: Omit<AcquisitionSelection, "staged">,
): void {
  if (typeof materializeScopedAcquisitionSource(root, tree, source, selection) === "string")
    materializeGitTree(root, tree, source);
}

/** Return an empty destination when the acquisition must use the complete tree. */
export function materializeScopedAcquisitionSource(
  root: string,
  tree: string,
  source: string,
  selection: Omit<AcquisitionSelection, "staged">,
  extraInputs: readonly string[] = [],
): ScopedAcquisition | string {
  if (process.platform !== "win32" && (!selection.environment || selection.environment === "native")) {
    const files = readGitTree(root, tree);
    const declarations = [
      projectPaths.config,
      projectPaths.projects,
      projectPaths.automation,
      projectPaths.profiles,
    ].filter((path) => files.has(path));
    if (declarations.every((path) => files.get(path)?.mode === "100644" || files.get(path)?.mode === "100755")) {
      materializeGitTree(root, tree, source, declarations);
      const result = tryMaterializeScopedAcquisition(root, tree, source, files, declarations, selection, extraInputs);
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
        // The isolated acquisition checks compatibility against the captured policy, including supporting ADR files.
        return (
          name === "CHARTER.md" ||
          name.startsWith("decisions/") ||
          /^collections\/[^/]+\/(?:CHARTER\.md$|decisions\/)/.test(name) ||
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

/** Acquisition uses the ordinary command planner and keeps setup out of the developer's source tree. */
export async function acquireCheckInputs(root: string, { staged, ...selection }: AcquisitionSelection): Promise<void> {
  const environment = currentExecutionEnvironment();
  if (environment.WORKBENCH_OFFLINE === "1") throw new Error("Prepare check inputs from a connected environment");
  if (environment.WORKBENCH_EPHEMERAL_CHECKOUT !== "1" && existsSync(join(root, ".git"))) {
    const distribution = distributionRoot(root);
    const cancellation = processCancellation();
    const storage = buildStorageSettings(root);
    const location = relative(root, storage.root);
    const outside = isAbsolute(location) || location === ".." || location.startsWith(`..${sep}`);
    const snapshot = createOwnedScratch(
      storage.external && outside ? join(storage.root, "scratch") : cacheScratchRoot(),
      "workbench-prepare",
    );
    try {
      const tree = staged ? stagedReviewTree(root) : workingReviewTree(root);
      const source = join(snapshot.directory, "source");
      mkdirSync(source);
      materializeAcquisitionSource(root, tree, source, selection);
      checkPolicyCompatibility(source, root);
      const arguments_ = [
        join(distribution, workbenchLauncherPath),
        "prepare",
        ...(
          [
            "path",
            "project",
            "environment",
            "profile",
            "workspace",
            "toolchain",
            "compiler",
            "compilerVersion",
          ] as const
        ).flatMap((key) => {
          const value = selection[key];
          return typeof value === "string"
            ? [key === "compilerVersion" ? "--compiler-version" : "--" + key, value]
            : Array.isArray(value)
              ? value.flatMap((path) => ["--path", path])
              : [];
        }),
        ...(selection.verbose ? ["--verbose"] : []),
      ];
      const outcome = await runOwnedChild(process.execPath, arguments_, {
        cwd: source,
        env: {
          ...environment,
          WORKBENCH_DISTRIBUTION_ROOT: distribution,
          WORKBENCH_PROJECT_ROOT: source,
          WORKBENCH_LOCAL_CONFIG_ROOT: root,
          WORKBENCH_EPHEMERAL_CHECKOUT: "1",
          WORKBENCH_SELF_HOSTED_SOURCE: selfHostedCheckout(root, distribution) ? source : undefined,
          ...(staged ? { WORKBENCH_REVIEW_TREE: tree } : {}),
        },
        signal: cancellation.signal,
        owner: snapshot.owner,
        inheritOutput: true,
        inheritInput: true,
      });
      const failure = processFailure("Prepare check inputs", outcome);
      if (failure) throw failure;
    } finally {
      try {
        snapshot.release();
      } finally {
        cancellation.close();
      }
    }
    return;
  }
  if (staged) throw new Error("Staged preparation needs a Git checkout");
  const configuredRoles = new Set(readChecks(root).map(({ role }) => role));
  const role = acquisitionRoles.filter((name) => configuredRoles.has(name));
  const options = { ...selection, role, cache: false };
  if (!role.length || !inspectChecks(root, options).selected.length) {
    console.log("No dependency preparation is configured for the selected roots.");
    return;
  }
  const preparation = createOwnedScratch(cacheScratchRoot(), "devcontainer-preparation");
  try {
    await withExecutionEnvironment({ ...environment, WORKBENCH_PREPARE_HOST_CACHE: preparation.directory }, () =>
      runChecks(root, options),
    );
    await finishDependencyPreparation(buildStorageSettings(root).root, preparation.directory);
  } finally {
    preparation.release();
  }
}
