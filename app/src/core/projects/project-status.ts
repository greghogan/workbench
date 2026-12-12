import { managedWorkflowPath, renderCIWorkflow } from "../execution/ci/ci-workflows.js";
import { skillLinkWarning } from "../skills/skills.js";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { buildPaths, readBuildGeneration } from "../artifacts/builds.js";
import { withConfigurationSnapshot } from "../configuration/configuration-snapshot.js";
import {
  workbenchCommand,
  executionDetails,
  declaredToolPin,
  executingToolPin,
  selfHostedCheckout,
} from "../distribution/launcher-identity.js";
import { managedWorkbench } from "../distribution/managed-workbench.js";
import { git } from "../distribution/update-git.js";
import { workingGitEntry } from "../git/tree-publication.js";
import { withRepositoryReads } from "../git/repository-reads.js";
import { selectedWorkingReviews } from "../review/review-service.js";
import { readText } from "../runtime/files.js";
import { ownedPath } from "../runtime/paths.js";
import { starterCommands } from "../toolchains/languages.js";

import { hasApplicationChecks, readConfig, readLanguageRoots, readProjects } from "./project-configuration.js";
import { distributionRoot } from "./project-context.js";
import { projectPaths } from "./project-paths.js";
import { projectRegistration, Registration } from "./project-registry.js";
import { declaredNativePins } from "./project-requirements.js";
import { gitHookFiles, gitHookNames, hookStatus, managedHookWarnings, matchesReleasedHook } from "./projects.js";

export interface SetupFinding {
  area: string;
  state: "current" | "action" | "unknown" | "optional";
  detail: string;
  next?: string;
  actor?: "developer" | "agent";
}
export interface ProjectStatus {
  path: string;
  findings: SetupFinding[];
}

function tracked(entries: string): Map<string, string> {
  const values = new Map<string, string>();
  for (const line of entries.split("\0")) {
    const tab = line.indexOf("\t");
    if (tab > 0) values.set(line.slice(tab + 1), line.slice(0, tab));
  }
  return values;
}

// A generation identifies the inputs it was allocated for. It is not proof that setup succeeded.
function dependencyEvidence(root: string, path: string) {
  const paths = buildPaths(root, join(root, path), "native", {}, false);
  if (!existsSync(paths.dependencies)) return false;
  readBuildGeneration(paths.storageRoot, paths.dependencies, "dependencies", paths.identity);
  return true;
}

function hookAdvice(root: string, files: string[], index: Map<string, string>, head: Map<string, string>) {
  const entries = files.map((path) => index.get(path));
  if (entries.some((entry) => entry && !entry.endsWith(" 0")))
    return "Resolve conflicts in .githooks/ before committing.";
  if (entries.includes(undefined)) return "Commit .githooks/ with the project.";
  const wrongMode = gitHookNames.filter((name) => !index.get(".githooks/" + name)?.startsWith("100755 "));
  if (wrongMode.length)
    return (
      "Stage executable hooks with git add --chmod=+x " + wrongMode.map((name) => ".githooks/" + name).join(" ") + "."
    );
  // Inspect the actual hook bytes. A Git diff could invoke the project's clean filters.
  let committed = true;
  for (const path of files) {
    const [mode, oid] = index.get(path)?.split(" ") ?? [];
    if (!oid || !mode) return "Commit .githooks/ with the project.";
    const actual = workingGitEntry(root, path, oid.length);
    if (actual?.oid !== oid || (process.platform !== "win32" && actual.mode !== mode))
      return "Review and stage the edits in .githooks/.";
    if (head.get(path) !== mode + " blob " + oid) committed = false;
  }
  return committed ? undefined : "Commit the staged hooks.";
}

export function setupFailure(area: string, error: unknown): SetupFinding {
  return {
    area,
    state: "unknown",
    detail: error instanceof Error ? error.message : String(error),
    actor: "developer",
    next: "Correct the reported problem and retry workbench project status.",
  };
}

function reportFinding(findings: SetupFinding[]) {
  return (
    area: string,
    detail: string,
    next?: string,
    actor: "developer" | "agent" = "agent",
    state: SetupFinding["state"] = next ? "action" : "current",
  ) => {
    findings.push({ area, detail, state, ...(next ? { next, actor } : {}) });
  };
}

function inspectHooks(
  root: string,
  selected: string | undefined,
  revision: string | undefined,
  add: ReturnType<typeof reportFinding>,
) {
  const prefixes = [".githooks"];
  const index = tracked(git(root, ["ls-files", "--stage", "-z", "--", ...prefixes]));

  const head = revision
    ? tracked(git(root, ["ls-tree", "-r", "-z", revision, "--", ...prefixes]))
    : new Map<string, string>();
  const hooks = hookStatus(root);
  const files = gitHookFiles.map((name) => ".githooks/" + name);
  const custom =
    hooks.complete && selected && root !== selected && files.some((file) => !matchesReleasedHook(root, selected, file));
  const own = hooks.managed;
  if (hooks.complete || own || files.some((file) => index.has(file))) {
    const advice = !hooks.complete
      ? "Inspect .githooks/ and restore missing files."
      : hookAdvice(root, files, index, head);
    add(
      "Hook files",
      !hooks.complete ? "Incomplete" : custom ? "Customized" : !selected ? "Version unknown" : "Supplied",
      advice,
      "developer",
      !selected && !advice ? "unknown" : undefined,
    );
  }
  add(
    "Git hooks",
    hooks.enabled
      ? custom
        ? "Customized hooks enabled"
        : !selected
          ? "Enabled, version unknown"
          : "Workbench gates enabled"
      : hooks.path
        ? "Selected path: " + hooks.path
        : "Default Git hooks",
    hooks.complete && !hooks.enabled && !hooks.path && !custom
      ? "Enable the tracked hooks in this clone with workbench init --hooks."
      : managedHookWarnings(hooks).join(" ") || undefined,
    "developer",
    !own && !hooks.complete ? "optional" : hooks.enabled && !selected ? "unknown" : undefined,
  );
}

function inspect(root: string, distribution: string, findings: SetupFinding[]) {
  const add = reportFinding(findings);
  if (!existsSync(join(root, projectPaths.projects))) {
    add(
      "Checkout",
      existsSync(root) ? "Project configuration missing" : "Unavailable",
      "Restore the checkout, use workbench project relocate OLD NEW after a move, or preview workbench project retire PATH. Unavailable registrations can prevent automatic image cleanup.",
      "developer",
      "unknown",
    );
    return;
  }
  // Inspection failures are local to one source of evidence. Keep the rest of the report usable.
  function inspectArea<T>(area: string, read: () => T): T | undefined {
    try {
      return read();
    } catch (error) {
      findings.push(setupFailure(area, error));
      return undefined;
    }
  }
  const registration = inspectArea("Registration", () => projectRegistration(root));
  if (registration !== undefined)
    add(
      "Registration",
      registration,
      registration === Registration.Registered ? undefined : "workbench project add .",
      "developer",
    );
  const selected = inspectArea("Workbench executable", () => {
    const pin = declaredToolPin(root);
    const current = executingToolPin(distribution);
    const details = executionDetails(pin, current);
    add("Running Workbench", details.runningRevision ?? "Local source", undefined, "developer");
    const selected =
      details.selection === "current"
        ? distribution
        : pin
          ? managedWorkbench(pin)?.directory
          : selfHostedCheckout(root, distribution)
            ? distribution
            : undefined;
    add(
      "Workbench executable",
      pin
        ? pin.revision +
            (selected
              ? details.selection === "current"
                ? " (running)"
                : " (installed separately)"
              : " (not installed)")
        : selected
          ? "Self-hosted"
          : "Missing pin",
      selected
        ? undefined
        : pin
          ? "Install the selected release with workbench install --pin --archive FILE or workbench install --pin --build."
          : "Set tool.repository and tool.revision.",
      "developer",
    );
    if (selected) {
      const problem = skillLinkWarning(root, selected);
      if (problem) add("Managed skill links", problem, "workbench sync", "developer");
    }
    return selected;
  });
  const config = inspectArea("Checks", () => readConfig(root));
  if (config) {
    const configured = hasApplicationChecks(config);
    add(
      "Checks",
      configured
        ? "Application checks configured"
        : config.checks?.allow_empty
          ? "Workbench documents only"
          : "Application checks not configured",
      configured || config.checks?.allow_empty
        ? undefined
        : "Connect project checks with workbench init --adopt or select --records-only.",
      "developer",
    );
  }
  for (const destination of config?.ci?.destinations ?? []) {
    const path = managedWorkflowPath(destination.provider);
    inspectArea("CI · " + destination.remote, () => {
      const location = ownedPath(root, path);
      if (!existsSync(location)) return;
      const actual = readText(location);
      if (actual === renderCIWorkflow(root, destination)) return;
      add(
        "CI · " + destination.remote,
        "Review " + path + " against the current launcher and CI plan.",
        "Compare " +
          path +
          " with workbench ci setup --remote " +
          destination.remote +
          " --plan. Preserve project-owned changes.",
        "developer",
      );
    });
  }
  const projects = inspectArea("Projects", () => readProjects(root)) ?? [];
  const charterPath = (path: string) => (path === "." ? projectPaths.charter : path + "/" + projectPaths.charter);
  const changes = inspectArea("Record reviews", () =>
    selectedWorkingReviews(root, [
      ...projects.map(({ path }) => charterPath(path)),
      ...(config?.collections?.sources ?? []).map(({ id }) => "workbench/collections/" + id),
    ]),
  );
  const pending = (prefix: string) =>
    changes?.changes.some(
      (change) => !change.approved && (prefix.endsWith("/") ? change.path.startsWith(prefix) : change.path === prefix),
    );
  for (const project of projects) {
    inspectArea("Charter · " + project.id, () => {
      const path = charterPath(project.path);
      const file = ownedPath(root, path);
      const blank = !existsSync(file) || !readText(file).trim();
      const review = pending(path);
      add(
        "Charter · " + project.id,
        blank
          ? "Awaiting authorship"
          : review === undefined
            ? "Review unknown"
            : review
              ? "Awaiting confirmation"
              : "Current",
        blank
          ? "Write " + path + " or open workbench serve to edit it."
          : review
            ? "Confirm " + path + " in Reviews."
            : undefined,
        "developer",
        !blank && review === undefined ? "unknown" : undefined,
      );
    });
  }
  inspectArea("Git", () => {
    const revision = changes?.head ?? (!changes ? git(root, ["rev-parse", "--verify", "HEAD"]).trim() : undefined);
    inspectHooks(root, selected, revision, add);
    for (const source of config?.collections?.sources ?? []) {
      const prefix = "workbench/collections/" + source.id + "/";
      const available = existsSync(ownedPath(root, prefix.slice(0, -1)));
      const review = pending(prefix);
      add(
        source.id + " collection",
        source.revision +
          " · " +
          (!available
            ? "Missing"
            : review === undefined
              ? "Review unknown"
              : review
                ? "Awaiting review"
                : "Review current"),
        !available
          ? "Restore " + prefix + " from Git."
          : review
            ? "Review the " +
              source.id +
              " collection or accept the entire import with workbench collection accept " +
              source.id +
              " --yes."
            : undefined,
        "developer",
        available && review === undefined ? "unknown" : undefined,
      );
    }
  });
  const roots = inspectArea("Language roots", () => readLanguageRoots(root));
  if (!roots?.length) return;
  const pins = inspectArea("Native tools", () => declaredNativePins(root).filter((pin) => !pin.profile)) ?? [];
  for (const path of new Set(roots.map((entry) => entry.path))) {
    const tools = pins.filter((pin) => pin.root === path);
    const missing = tools.filter((tool) => tool.directory && !existsSync(tool.directory));
    const [install, prepare] = starterCommands(path, workbenchCommand(root));
    if (tools.length)
      add(
        "Native tools · " + path,
        tools
          .map(
            (tool) =>
              tool.tool +
              " " +
              tool.version +
              (!tool.directory ? " (external)" : missing.includes(tool) ? " (missing)" : " (cached)"),
          )
          .join(", "),
        missing.length ? install : undefined,
      );
    if (
      !config?.check_suite?.some((suite) => suite.path === path) &&
      !config?.check?.some((check) => check.role === "setup" && (check.path ?? ".") === path)
    )
      continue;
    const present = inspectArea("Dependencies · " + path, () => dependencyEvidence(root, path));
    if (present === undefined) continue;
    add(
      "Dependencies · " + path,
      present ? "Matching native cache, contents unchecked" : "No matching default native cache",
      present ? undefined : prepare,
      "agent",
      "unknown",
    );
  }
}

/** An unreadable checkout must not conceal findings for the other registered projects. */
export function projectStatus(path: string, distribution?: string): ProjectStatus {
  const findings: SetupFinding[] = [];
  try {
    withRepositoryReads(() => {
      withConfigurationSnapshot(() => {
        inspect(path, distribution ?? distributionRoot(path), findings);
      });
    });
  } catch (error) {
    findings.push(setupFailure("Inspection", error));
  }
  return { path, findings };
}
