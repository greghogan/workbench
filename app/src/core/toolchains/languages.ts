import { starterMarkdown } from "../records/markdown-links.js";
import { projectPaths } from "../projects/project-paths.js";
import { ProjectHierarchy } from "../projects/project-hierarchy.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { kotlinBuildSystems, kotlinGradleEvidence, type JvmBuildSystem } from "./jvm-build-system.js";
import { luaRockspecs, selectLuaRockspec } from "./lua-lock.mjs";
import { opamProjectManifests, readOpamProject } from "./ocaml-opam-metadata.js";
import { readHackageLock, verifyCabalProject } from "./hackage-metadata.js";
import { frozenNimbleInputs, nimbleManifest } from "../../../../examples/languages/nim/scripts/nimble-inputs.mts";
import { required } from "../runtime/invariants.js";
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse, type TomlTable } from "smol-toml";
import { editToml } from "../configuration/toml-edit.js";
import { ProjectEdits } from "../projects/project-edits.js";
import {
  hasApplicationChecks,
  readConfig,
  readLanguageRoots,
  readProjects,
} from "../projects/project-configuration.js";
import { readText } from "../runtime/files.js";
import { ownedPath, registeredRootPath } from "../runtime/paths.js";
import { defaultId } from "../projects/project-identity.js";
import { quote } from "./toolchains.js";
import { catalog, languageBuildDefinition } from "../configuration/language-config.js";
import { mavenDeclaresKotlin, readMavenPom } from "./maven/maven-pom.js";
export { catalog } from "../configuration/language-config.js";
export type { Language } from "../configuration/language-config.js";

type LanguageEvidence = [id: string, reason: string, buildSystems?: readonly JvmBuildSystem[]];

export function discoverLanguages(root: string, path: string): LanguageEvidence[] {
  const directory = path === "." ? root : join(root, path);
  const languages = catalog(root);
  const pom = join(directory, "pom.xml");
  let kotlinMaven = false;
  let invalidPom = false;
  if (languages.some(({ id }) => id === "kotlin") && existsSync(pom)) {
    try {
      kotlinMaven = mavenDeclaresKotlin(readMavenPom(pom));
    } catch {
      // Discovery is advisory. A malformed or unfamiliar descriptor cannot select a language.
      invalidPom = true;
    }
  }
  // Extension manifests select existing top-level project files, with no recursive traversal.
  const files = languages.some(({ manifests }) => manifests.some((item) => item.startsWith("*.")))
    ? lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()
      ? readdirSync(directory, { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map(({ name }) => name)
          .sort()
      : []
    : [];
  return languages.flatMap<LanguageEvidence>((language) => {
    const manifest = language.manifests
      .map((name) =>
        name.startsWith("*.")
          ? files.find((file) => file.endsWith(name.slice(1)))
          : existsSync(join(directory, name))
            ? name
            : undefined,
      )
      .find((name) => name !== undefined);
    if (language.id === "lua" && lstatSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
      const rockspecs = luaRockspecs(directory);
      if (rockspecs.length > 1)
        return [["lua", "Multiple rockspecs are present. Choose a file with --adopt --rockspec."]];
      if (rockspecs[0]) return [["lua", `${rockspecs[0]} is present`]];
    }
    if (language.id === "ocaml") {
      const manifests = opamProjectManifests(directory);
      if (manifests.length > 1)
        return [
          ["ocaml", "Dune has multiple opam manifests. Select the package in opam-repository.json when adopting."],
        ];
      return manifests[0] ? [["ocaml", `dune-project and ${manifests[0]} are present`]] : [];
    }
    if (language.id === "kotlin") {
      const gradle = kotlinGradleEvidence(directory);
      const systems: JvmBuildSystem[] = [];
      if (kotlinMaven) systems.push("maven");
      if (gradle) systems.push("gradle");
      const evidence = [
        ...(kotlinMaven ? ["pom.xml declares the Kotlin Maven plugin"] : []),
        ...(gradle ? [gradle] : []),
      ];
      return evidence.length ? [["kotlin", evidence.join(". "), systems]] : [];
    }
    if (manifest === "pom.xml" && (invalidPom || kotlinMaven)) return [];
    if (manifest && ["c", "cpp"].includes(language.id)) {
      const cmake = readText(join(directory, manifest));
      const cleaned = cmake.replace(/#\[(=*)\[[\s\S]*?\]\1\]/g, "").replace(/#[^\n]*/g, "");
      const project = /\bproject\s*\(([^)]*)\)/i.exec(cleaned)?.[1];
      const tokens = project?.match(/"[^"]*"|[^\s]+/g) ?? [];
      const languages = tokens.findIndex((token) => token.toUpperCase() === "LANGUAGES");
      const implicit =
        tokens.length === 1 ||
        ["VERSION", "COMPAT_VERSION", "DESCRIPTION", "HOMEPAGE_URL", "SPDX_LICENSE"].includes(
          tokens[1]?.toUpperCase() ?? "",
        );
      const declarations =
        languages >= 0
          ? tokens.slice(languages + 1)
          : implicit
            ? ["C", "CXX"]
            : tokens.slice(1).flatMap((token) => token.replace(/^"|"$/g, "").split(";"));
      // Dynamic CMake is not evaluated during discovery; explicit registration remains available.
      if (!declarations.includes(language.id === "c" ? "C" : "CXX")) return [];
    }
    return manifest ? [[language.id, `${manifest} is present`]] : [];
  });
}

export function detected(root: string, path: string): [string, string][] {
  return discoverLanguages(root, path).map(([id, reason]) => [id, reason]);
}

export function languageReport(root: string, selected?: string) {
  const languages = catalog(root),
    allProjects = readProjects(root),
    roots = readLanguageRoots(root);
  const hierarchy = new ProjectHierarchy(allProjects);
  const projects = allProjects.filter((project) => !selected || project.id.toLowerCase() === selected.toLowerCase());
  if (!projects.length) throw new Error(`unknown project: ${String(selected)}`);
  return projects.map((project) => ({
    project,
    name: hierarchy.breadcrumb(project),
    configured: roots.filter(
      (entry) => project.path === "." || entry.path === project.path || entry.path.startsWith(`${project.path}/`),
    ),
    evidence: detected(root, project.path),
    cmake: existsSync(join(root, project.path, "CMakeLists.txt")),
    languages,
  }));
}

export function starterCommands(path: string, launcher = "workbench") {
  return ["tools install", "prepare", "check"].map((command) => `${launcher} ${command} --path ${quote(path)}`);
}

export interface LanguageSelection {
  adopt?: boolean;
  id?: string;
  check?: string[];
  rockspec?: string;
  buildSystem?: string;
}

export function planLanguage(
  edits: ProjectEdits,
  languageId: string,
  path = ".",
  options: LanguageSelection = {},
): void {
  const root = edits.root;
  let language = catalog(root).find((entry) => entry.id === languageId);
  if (!language)
    throw new Error(`unsupported language: ${languageId}; run 'workbench language' to inspect supported definitions`);
  if (!language.starter && !options.adopt)
    throw new Error(`no starter for ${languageId}; use --adopt with project-owned checks`);
  const normalized = path.replace(/\/$/, "") || ".";
  registeredRootPath(normalized, "unsafe language root");
  const directory = ownedPath(root, normalized);
  if (existsSync(directory) && !lstatSync(directory).isDirectory())
    throw new Error(`${normalized}: language root must be a real directory`);
  if (options.adopt && !existsSync(directory)) throw new Error(`${normalized}: existing language root is missing`);
  if (options.adopt && languageId === "haskell" && existsSync(join(directory, "hackage-lock.json")))
    verifyCabalProject(directory, readHackageLock(directory));
  if (options.adopt && languageId === "nim") {
    nimbleManifest(directory);
    if (existsSync(join(directory, "nimble.lock")) && existsSync(join(directory, "managed-extra-inputs.json")))
      frozenNimbleInputs(directory);
  }
  if (options.adopt && languageId === "ocaml") {
    const manifests = opamProjectManifests(directory);
    if (!manifests.length) throw new Error(`${normalized}: select a Dune root containing an opam manifest`);
    if (manifests.length > 1 && !existsSync(join(directory, "opam-repository.json")))
      throw new Error(`${normalized}: select one opam manifest in opam-repository.json before adopting`);
    if (existsSync(join(directory, "opam-repository.json"))) readOpamProject(directory, true);
  }
  const registryPath = projectPaths.projects;
  const registryText = required(edits.read(registryPath), "initialize the project before selecting a language");
  const registry = parse(registryText);
  const roots = (registry.language_root ?? []) as TomlTable[];
  const registered = roots.find((entry) => entry.language === languageId && entry.path === normalized);
  if (registered && !options.adopt)
    throw new Error(
      `language root already registered: ${languageId}@${normalized}; use --adopt to configure existing checks`,
    );
  if (options.rockspec && (languageId !== "lua" || !options.adopt))
    throw new Error("--rockspec requires an adopted Lua root");
  if (options.buildSystem && languageId !== "kotlin") throw new Error("--build-system applies to Kotlin roots");
  let system: JvmBuildSystem | undefined;
  if (languageId === "kotlin") {
    const available = options.adopt ? kotlinBuildSystems(directory) : ["maven", "gradle"];
    const selected =
      options.buildSystem ??
      registered?.build_system ??
      (options.adopt && available.length !== 1 ? undefined : available[0]);
    if (selected !== "maven" && selected !== "gradle")
      throw new Error("Select a Kotlin build with --build-system maven or --build-system gradle");
    if (!available.includes(selected)) throw new Error(`Kotlin ${selected} is unavailable for this selection`);
    system = selected;
    if (!options.adopt) language = languageBuildDefinition(language, system);
  }
  const rockspec =
    languageId === "lua" && options.adopt
      ? selectLuaRockspec(
          directory,
          options.rockspec ?? (typeof registered?.rockspec === "string" ? registered.rockspec : undefined),
        )
      : undefined;
  if (!registered)
    roots.push({
      language: languageId,
      path: normalized,
      ...(!options.adopt || (["lua", "nim"].includes(languageId) && existsSync(join(directory, ".llvm-version")))
        ? language.starter_root
        : {}),
      ...(system ? { build_system: system } : {}),
      ...(rockspec ? { rockspec } : {}),
    });
  else {
    if (system) registered.build_system = system;
    if (rockspec) registered.rockspec = rockspec;
  }
  registry.language_root = roots;
  edits.write(registryPath, editToml(registryText, registry));
  const configText = required(edits.read(projectPaths.config), "project configuration");
  const configPath = parse(configText).check !== undefined ? projectPaths.config : projectPaths.automation;
  const automationText = edits.read(configPath) ?? "";
  const automation = parse(automationText);
  if (options.check?.length) {
    const checks = (automation.check ?? []) as TomlTable[];
    const prefix = `${languageId}@${normalized}: project check `;
    const names = new Set(checks.map((check) => check.name));
    let next = 1;
    for (const command of options.check) {
      if (!command.trim()) throw new Error("--check requires a nonempty shell command");
      const argv = ["sh", "-c", command];
      if (
        checks.some(
          (check) =>
            typeof check.name === "string" &&
            check.name.startsWith(prefix) &&
            check.role === "test" &&
            check.path === normalized &&
            JSON.stringify(check.command) === JSON.stringify(argv),
        )
      )
        continue;
      while (names.has(prefix + String(next))) next++;
      const name = prefix + String(next++);
      names.add(name);
      checks.push({ name, role: "test", path: normalized, command: argv });
    }
    automation.check = checks;
  } else if (!options.adopt) {
    const suites = (automation.check_suite ?? []) as TomlTable[];
    if (!suites.some((suite) => suite.language === languageId && suite.path === normalized)) {
      const suite: TomlTable = { language: languageId, path: normalized };
      // A complete subdirectory includes new source files, manifests and lockfiles.
      // Top-level starters need the whole checkout, including files added later.
      if (normalized !== "." && configPath === projectPaths.automation) {
        const groups = (automation.input_groups ?? {}) as TomlTable;
        const stem = `starter-${languageId}-${normalized.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
        let name = stem;
        for (let i = 2; Object.hasOwn(groups, name); i++) name = stem + "-" + String(i);
        groups[name] = { paths: [normalized] };
        suite.input_groups = [name];
        automation.input_groups = groups;
      }
      suites.push(suite);
    }
    automation.check_suite = suites;
  }
  if (Object.keys(automation).length) edits.write(configPath, editToml(automationText, automation));
  if (options.check?.length || !options.adopt) {
    // Once application checks exist, accidentally removing the last check must fail the gate.
    const text = required(edits.read(projectPaths.config), "project configuration");
    const config = parse(text);
    const checks = config.checks as TomlTable | undefined;
    if (
      checks?.allow_empty === true &&
      (!existsSync(join(root, projectPaths.config)) || !hasApplicationChecks(readConfig(root)))
    ) {
      delete checks.allow_empty;
      edits.write(projectPaths.config, editToml(text, config));
    }
  }
  if (options.adopt) return;
  const reference = join(language.referenceRoot, language.reference);
  const prefix = normalized === "." ? "" : `${normalized}/`;
  for (const file of language.starter ?? []) {
    if (file === "README.md" && edits.read(`${prefix}${file}`) !== undefined) continue;
    const destination =
      file === "LICENSE" && edits.read(`${prefix}LICENSE`) !== undefined ? "LICENSE.workbench-example" : file;
    const asset = language.starter_assets?.find((asset) => asset.path === file);
    const source = asset ? ownedPath(language.directory, asset.source) : ownedPath(reference, file);
    const metadata = lstatSync(source);
    if (!metadata.isFile()) throw new Error(`${source}: starter must be a regular file`);
    let body: string | Buffer = readBoundedFile(source, metadata.size, "language starter");
    if (file === "package.json") {
      const package_ = JSON.parse(body.toString()) as Record<string, unknown>;
      package_.name =
        normalized === "." ? (options.id ?? required(readProjects(root)[0], "root project").id) : defaultId(normalized);
      body = `${JSON.stringify(package_, null, 2)}\n`;
    }
    if (file === "README.md") {
      const sections = starterMarkdown(body.toString(), [
        "Native build and run",
        "Native use",
        "Starter checks",
        "Starter examples",
      ]);
      body = [
        `# ${options.id ?? language.name}\n\nProject-owned ${language.name} starter. Adapt the source, manifests, and checks to your application.`,
        `## Workbench workflow\n\nFrom the project root, run:\n\n\`\`\`sh\n${starterCommands(normalized).join("\n")}\n\`\`\``,
        ...sections,
      ].join("\n\n");
      body = body.trimEnd() + "\n";
    }
    const target = `${prefix}${destination}`;
    if (file === ".gitignore" && edits.read(target) !== undefined) {
      const original = required(edits.read(target), "ignore file");
      const present = new Set(original.split(/\r?\n/));
      const added = body
        .toString("utf8")
        .split(/\r?\n/)
        .filter((line) => line && !present.has(line));
      if (added.length)
        edits.write(target, `${original.trimEnd()}\n\n# ${language.name} starter outputs\n${added.join("\n")}\n`);
    } else edits.create(target, body, metadata.mode & 0o777);
  }
}

/** Apply discovery through the same validator used by explicit language adoption. */
export function planDetectedLanguages(edits: ProjectEdits, path: string, except?: string): void {
  const registered = parse(required(edits.read(projectPaths.projects), "missing project registry")).language_root as
    { language: string; path: string }[] | undefined;
  for (const [language, , systems] of discoverLanguages(edits.root, path)) {
    if (language === except || registered?.some((entry) => entry.language === language && entry.path === path))
      continue;
    const buildSystem = systems?.length === 1 ? systems[0] : undefined;
    if (systems && !buildSystem)
      throw new Error("Select a Kotlin build with --language kotlin --build-system maven or gradle");
    planLanguage(edits, language, path, { adopt: true, ...(buildSystem ? { buildSystem } : {}) });
  }
}

export function initLanguage(root: string, languageId: string, path = ".", options: LanguageSelection = {}): void {
  const edits = new ProjectEdits(root);
  planLanguage(edits, languageId, path, options);
  edits.apply();
}
