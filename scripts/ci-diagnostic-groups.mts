import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseToml } from "../app/src/core/configuration/runtime-parsers.mjs";
import {
  ciPlatforms,
  ciToolProfileApplies,
  defaultCIArchitectures,
  type CIPlatform,
} from "../app/src/core/execution/ci/support/ci-platforms.mts";
import { record, records, string } from "../app/src/core/runtime/values.mjs";

type DiagnosticGroup =
  | { kind: "tests"; targets?: readonly string[]; files: readonly string[] }
  | { kind: "windows-preparation"; language: "perl" | "ruby"; targets: readonly string[] }
  | { kind: "browser"; focus?: "startup"; targets?: readonly string[] }
  | { kind: "consumer"; focus?: "project-pin" | "language"; targets?: readonly string[] }
  | { kind: "project"; targets?: readonly string[] }
  | { kind: "isolation"; targets: readonly string[] }
  | { kind: "archive"; targets?: readonly string[] }
  | { kind: "setup"; targets?: readonly string[] }
  | { kind: "services"; targets?: readonly string[] }
  | { kind: "release"; targets?: readonly string[] }
  | { kind: "signed-archive"; targets?: readonly string[] }
  | { kind: "kotlin-android" | "kotlin-native-cross"; targets: readonly string[] };

export const diagnosticGroups = {
  "check-scheduling": { kind: "tests", files: ["app/test/core/execution/checks/check_scheduling.test.mts"] },
  "windows-process-ownership": {
    kind: "tests",
    targets: ["windows-x64"],
    files: ["app/test/integration/tooling/windows_process.test.mts"],
  },
  "windows-cache-recovery": {
    kind: "tests",
    targets: ["windows-x64"],
    files: [
      "app/test/core/storage/cache_operations.test.mts",
      "app/test/core/toolchains/acquisition/archive_extraction.test.mts",
      "app/test/server/cache/cache_worker.test.mts",
    ],
  },
  "windows-java-replacement": {
    kind: "tests",
    targets: ["windows-x64"],
    files: ["app/test/core/toolchains/maven/java_execution.test.mts"],
  },
  "windows-perl-preparation": { kind: "windows-preparation", language: "perl", targets: ["windows-x64"] },
  "windows-ruby-preparation": { kind: "windows-preparation", language: "ruby", targets: ["windows-x64"] },
  "rust-tooling-tests": { kind: "tests", files: ["app/test/core/toolchains/rust_release.test.mts"] },
  "browser-startup": { kind: "browser", focus: "startup" },
  "browser-integration": { kind: "browser" },
  "pinned-consumer-installation": { kind: "consumer", focus: "project-pin" },
  "consumer-installations": { kind: "consumer" },
  "signed-archive-import": { kind: "signed-archive" },
  "project-checks": { kind: "project" },
  "project-setup": { kind: "setup" },
  "project-archive": { kind: "archive" },
  "macos-check-isolation": { kind: "isolation", targets: ["macos-arm64"] },
  "consumer-language": { kind: "consumer", focus: "language" },
  "installed-services": { kind: "services" },
  "release-package": { kind: "release" },
  "kotlin-android": { kind: "kotlin-android", targets: ["linux-x64"] },
  "kotlin-native-cross": { kind: "kotlin-native-cross", targets: ["linux-x64"] },
} satisfies Record<string, DiagnosticGroup>;

const kotlinGradleRoot = "examples/languages/kotlin/gradle";

interface DiagnosticInputs {
  project?: string;
  check?: string;
  language?: string;
  releasePackage?: string;
}

function diagnosticInputs(operation: DiagnosticGroup, inputs: DiagnosticInputs) {
  const project = inputs.project === "" ? "." : (inputs.project ?? ".");
  const kotlin = operation.kind === "kotlin-android" || operation.kind === "kotlin-native-cross";
  if (kotlin && project !== "." && project !== kotlinGradleRoot)
    throw new Error(`This diagnostic uses the configured Kotlin Gradle reference at ${kotlinGradleRoot}`);
  if (
    !kotlin &&
    project !== "." &&
    ((operation.kind !== "project" &&
      operation.kind !== "setup" &&
      operation.kind !== "archive" &&
      operation.kind !== "release" &&
      operation.kind !== "windows-preparation") ||
      project.startsWith("-") ||
      !project.split("/").every((part) => part && part !== "." && part !== ".." && !part.includes("\\")))
  )
    throw new Error("Select a registered project root for project checks, setup or release packaging");
  const check = inputs.check === "" ? undefined : inputs.check;
  if (check && operation.kind !== "project") throw new Error("A check name requires the project-checks group");
  const releasePackage = inputs.releasePackage === "" ? undefined : inputs.releasePackage;
  if (operation.kind === "archive" && (!releasePackage || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(releasePackage)))
    throw new Error("Select one configured archive profile for project-archive");
  if (releasePackage && operation.kind !== "archive" && operation.kind !== "release")
    throw new Error("A package ID requires the release-package group");
  const language = inputs.language === "" ? undefined : inputs.language;
  if (operation.kind === "consumer" && operation.focus === "language") {
    if (!language || !/^[a-z]+$/.test(language)) throw new Error("Select one consumer language");
  } else if (language) throw new Error("A language requires the consumer-language group");
  return { project: kotlin ? kotlinGradleRoot : project, check, language, releasePackage };
}

function requiresHost(operation: DiagnosticGroup): boolean {
  return [
    "archive",
    "consumer",
    "services",
    "release",
    "windows-preparation",
    "kotlin-android",
    "kotlin-native-cross",
  ].includes(operation.kind);
}

function needsCandidate(operation: DiagnosticGroup, project: string): boolean {
  return (
    operation.kind === "consumer" || operation.kind === "services" || (operation.kind === "release" && project === ".")
  );
}

export function diagnosticGroup(group: string, target: string): DiagnosticGroup {
  if (!Object.hasOwn(diagnosticGroups, group)) throw new Error(`Unknown diagnostic test group: ${group}`);
  const selection: DiagnosticGroup = diagnosticGroups[group as keyof typeof diagnosticGroups];
  if (selection.targets && !selection.targets.includes(target))
    throw new Error(`${group} requires ${selection.targets.join(" or ")}`);
  return selection;
}

export function diagnosticFiles(group: string, target: string): readonly string[] {
  const selection = diagnosticGroup(group, target);
  if (selection.kind !== "tests") throw new Error(`${group} is not a Vitest group`);
  return selection.files;
}

/** Select a runner from tracked pins without installing dependencies or building the application. */
export function diagnosticDispatch(
  root: string,
  target: string,
  profile: string,
  group: string,
  repository?: string,
  inputs: DiagnosticInputs = {},
) {
  if (!Object.hasOwn(ciPlatforms, target)) throw new Error(`Unsupported diagnostic platform: ${target}`);
  const platform = ciPlatforms[target as CIPlatform];
  const operation = diagnosticGroup(group, target);
  const { project: requestedProject, check, language, releasePackage } = diagnosticInputs(operation, inputs);
  if (profile !== "development") {
    if (operation.kind === "release" || operation.kind === "archive")
      throw new Error("CI release packages use their configured recipe and require the development selection");
  }
  if (language) {
    const index = parseToml(readFileSync(join(root, "languages/index.toml"), "utf8"));
    if (!Array.isArray(index.languages) || !index.languages.includes(language))
      throw new Error(`No consumer integration is configured for '${language}'`);
  }
  const config = parseToml(readFileSync(join(root, "workbench/config.toml"), "utf8"));
  const ci = record(config.ci ?? {}, "Invalid CI configuration");
  const architectures =
    record(ci.architectures ?? {}, "Invalid CI architectures")[platform.os] ?? defaultCIArchitectures[platform.os];
  if (
    !Array.isArray(ci.operating_systems) ||
    !ci.operating_systems.includes(platform.os) ||
    !Array.isArray(architectures) ||
    !architectures.includes(platform.architecture)
  )
    throw new Error(`Diagnostic target '${target}' is not configured for CI`);
  const toolchains = record(config.toolchains ?? {}, "Invalid toolchain configuration");
  const declared = records(toolchains.profiles ?? [], "Invalid toolchain profiles").find(
    (entry) => entry.name === profile,
  );
  const toolchain = profile === "development" ? undefined : profile;
  if (toolchain && (!Array.isArray(ci.toolchains) || !ci.toolchains.includes(toolchain) || !declared))
    throw new Error(`Diagnostic profile '${profile}' is not configured for CI`);
  const rootFile = join(root, "workbench/projects.toml");
  const roots = existsSync(rootFile)
    ? records(parseToml(readFileSync(rootFile, "utf8")).language_root ?? [], "Invalid CI roots")
    : [];
  let project = requestedProject;
  if (operation.kind === "kotlin-android" || operation.kind === "kotlin-native-cross") {
    if (profile !== "development") throw new Error(`${group} uses the configured development toolchain`);
    project = kotlinGradleRoot;
  }
  if (operation.kind === "windows-preparation") {
    const examples = roots.filter(({ path, language }) => path !== "." && language === operation.language);
    const selected =
      examples.find(({ path }) => path === requestedProject) ??
      (requestedProject === "." && examples.length === 1 ? examples[0] : undefined);
    project = string(selected?.path, `Select a registered ${operation.language} root for ${group}`);
  }
  const selectedRoot = roots.find((entry) => (entry.path ?? ".") === project);
  if (
    ((roots.length || project !== ".") &&
      (!selectedRoot || (Array.isArray(selectedRoot.ci_platforms) && !selectedRoot.ci_platforms.includes(target)))) ||
    (toolchain &&
      declared &&
      !ciToolProfileApplies(
        {
          paths: Array.isArray(declared.paths) ? declared.paths : [],
          ...(Array.isArray(declared.platforms) ? { platforms: declared.platforms } : {}),
        },
        project,
        target,
      ))
  )
    throw new Error(
      `Diagnostic target '${target}' and profile '${profile}' are unavailable for the project root '${project}'`,
    );
  const destinations = records(ci.destinations ?? [], "Invalid CI destinations");
  const hosting =
    destinations.find(({ repository: name }) => name === `https://github.com/${repository?.toLowerCase() ?? ""}`) ??
    (repository ? undefined : destinations.find(({ remote }) => remote === "origin"));
  if (repository && destinations.length && !hosting)
    throw new Error(`No configured CI destination for '${repository}'`);
  const registry = hosting && record(hosting.registries ?? {}, "Invalid CI registry configuration").native;
  const node =
    record(declared?.tools ?? {}, "Invalid toolchain tools").node ??
    readFileSync(join(root, ".node-version"), "utf8").trim();
  if (typeof node !== "string" || !/^\d+\.\d+\.\d+$/.test(node))
    throw new Error(`Diagnostic profile ${profile} needs an exact Node pin`);
  const nativeImage = platform.os === "linux" ? record(ci.images ?? {}, "Invalid CI images").native : undefined;
  if (nativeImage !== undefined && (typeof nativeImage !== "string" || !/^[a-zA-Z0-9_.-]+$/.test(nativeImage)))
    throw new Error("Invalid native CI image profile");
  const image = !requiresHost(operation) ? nativeImage : undefined;
  const profilesFile = join(root, "workbench/profiles.toml");
  const profiles = existsSync(profilesFile) ? parseToml(readFileSync(profilesFile, "utf8")) : config;
  const development = record(profiles.development ?? {}, "Invalid development profiles");
  const imageProfile =
    nativeImage &&
    records(development.profiles ?? [], "Invalid development profiles").find(({ name }) => name === nativeImage);
  const imageRegistry =
    registry ?? (imageProfile && record(imageProfile.offline ?? {}, "Invalid image profile").registry);
  const registryHost = typeof imageRegistry === "string" ? imageRegistry.split("/")[0] : undefined;
  const destination = typeof hosting?.remote === "string" ? hosting.remote : undefined;
  const selection = { path: project, ...(toolchain ? { toolchain } : {}) };
  const consumerRoot = language && roots.find((entry) => entry.path !== "." && entry.language === language)?.path;
  const msvc =
    [language, selectedRoot?.language].some(
      (value) => value === "c" || value === "cpp" || value === "rust" || value === "lua",
    ) || declared?.compiler === "msvc";
  const relatedRoots = typeof consumerRoot === "string" ? [consumerRoot] : [];
  return {
    target,
    profile,
    group,
    operation,
    selection,
    check,
    language,
    releasePackage,
    candidate: needsCandidate(operation, project),
    msvc,
    cacheSelections: [selection, ...relatedRoots.map((path) => ({ path }))],
    node,
    image,
    destination,
    registryHost,
    runner: platform.github,
    ...platform,
  };
}

/** The planning job selects host policy once. The native job only binds it to its checkout. */
export function readDiagnosticDispatch(value: unknown, revision: string) {
  const plan = record(value, "Invalid diagnostic selection");
  if (plan.revision !== revision) throw new Error("Diagnostic selection differs from the checked-out revision");
  const target = string(plan.target, "Missing diagnostic platform");
  if (!Object.hasOwn(ciPlatforms, target)) throw new Error(`Unsupported diagnostic platform: ${target}`);
  const platform = ciPlatforms[target as CIPlatform];
  const profile = string(plan.profile, "Missing diagnostic profile");
  const group = string(plan.group, "Missing diagnostic group");
  const operation = diagnosticGroup(group, target);
  const selection = record(plan.selection, "Invalid diagnostic project selection");
  const { project, check, language, releasePackage } = diagnosticInputs(operation, {
    project: string(selection.path, "Missing diagnostic project"),
    ...(plan.check === undefined ? {} : { check: string(plan.check, "Invalid diagnostic check") }),
    ...(plan.language === undefined ? {} : { language: string(plan.language, "Invalid diagnostic language") }),
    ...(plan.releasePackage === undefined
      ? {}
      : { releasePackage: string(plan.releasePackage, "Invalid diagnostic package") }),
  });
  const node = string(plan.node, "Missing diagnostic Node version");
  const image = plan.image === undefined ? undefined : string(plan.image, "Invalid diagnostic image profile");
  if (!/^\d+\.\d+\.\d+$/.test(node) || (image && !/^[a-zA-Z0-9_.-]+$/.test(image)))
    throw new Error("Invalid diagnostic Node version or image profile");
  if (image && (platform.os !== "linux" || requiresHost(operation)))
    throw new Error("This diagnostic requires the native runner");
  return {
    target,
    profile,
    group,
    operation,
    check,
    language,
    releasePackage,
    candidate: needsCandidate(operation, project),
    node,
    image,
    selection: { path: project, ...(profile === "development" ? {} : { toolchain: profile }) },
    destination:
      plan.destination === undefined ? undefined : string(plan.destination, "Invalid diagnostic destination"),
    registryHost:
      plan.registryHost === undefined ? undefined : string(plan.registryHost, "Invalid diagnostic registry"),
    runner: platform.github,
    ...platform,
  };
}
