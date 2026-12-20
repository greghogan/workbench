import { mavenDeclaresKotlin, pomDocument } from "../app/src/core/toolchains/maven/maven-pom.js";
import { assertMavenAdditionalArtifacts } from "../app/src/core/toolchains/maven/maven-lock.mjs";
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, relative, resolve } from "node:path";
import { cpuBudget } from "../app/src/core/execution/checks/cpu-budget.mjs";
import { processCancellation, runOwnedChild } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { createCacheScratch } from "../app/src/core/runtime/owned-scratch.mjs";
import { combineFailures, settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import { writeJavaCoverage } from "./java-coverage.mjs";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.js";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { ownedPath } from "../app/src/core/runtime/paths.js";
import { retainJavaTestReports } from "./java-test-reports.mjs";
import { mavenTestSelectionPom } from "../app/src/core/toolchains/maven/maven-test-selection.js";
import { isMainScript } from "./script-entry.mjs";
import { canonicalJavaSources, snapshotJavaSources, publishJavaFormatting } from "./java-sources.mjs";
import { commandInvocation } from "../app/src/core/toolchains/tool-execution.js";
import {
  javaRuntime,
  javaRuntimeArguments,
  packageJavaRelease,
  type JavaRuntime,
  type JavaSourceArtifacts,
} from "../app/src/core/toolchains/java-release.js";
import { decodeMavenAcquisition } from "../app/src/core/toolchains/maven/maven-policy.js";
import { mavenChecksums } from "../app/src/core/toolchains/maven/maven-artifacts.js";
import { readMavenMetadata, assertMavenFiles } from "../app/src/core/toolchains/maven/maven-files.js";
import { isolatedMavenEnvironment } from "../app/src/core/toolchains/maven/maven-environment.js";
import {
  assertMavenWorkspaceExternalCoordinates,
  mavenInvocationPom,
  mavenReactorPom,
  mavenWorkspaceExternalChecksums,
  prepareMavenCheckRepository,
  readMavenWorkspace,
} from "../app/src/core/toolchains/maven/maven-workspace.js";
import { withCacheWriter } from "../app/src/core/storage/cache-operations.js";
import { required } from "../app/src/core/runtime/values.mjs";
import {
  diagnostic,
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
} from "../app/src/core/diagnostics/diagnostics.mjs";

export { decodeJavaRuntime, javaRuntimeArguments } from "../app/src/core/toolchains/java-release.js";

export interface JavaCheckOptions {
  distribution: string;
  role: string;
  root?: string;
  projectRoot?: string;
  artifact?: string;
  properties?: Readonly<Record<string, string>>;
  profiles?: readonly string[];
  language?: "java" | "kotlin";
  /** An explicit diagnostic selection in this root; it does not establish full-gate evidence. */
  tests?: string;
}
const goals: Readonly<Record<string, readonly string[]>> = {
  setup: ["validate"],
  "dependency-verify": ["fmt:check", "package", "jacoco:report", "jacoco:check", "spotbugs:check"],
  format: ["fmt:check"],
  "format-write": ["fmt:format"],
  type: ["compile"],
  lint: ["compile", "spotbugs:check"],
  test: ["test"],
  coverage: ["test", "jacoco:report", "jacoco:check"],
  build: ["package", "-DskipTests"],
  docs: ["compile"],
  release: ["package", "-DskipTests"],
  diagnostic: ["test"],
};
// Kotlin projects use the pinned CLI, independent of Maven plugin prefix resolution.
const kotlinGoals: Readonly<Record<string, readonly string[]>> = {
  "dependency-verify": ["package", "jacoco:report", "jacoco:check"],
  format: ["validate"],
  "format-write": ["validate"],
  lint: ["compile"],
};
const emptySettings = '<settings xmlns="http://maven.apache.org/SETTINGS/1.2.0"/>\n';

/** Command entry points report bounded diagnostics instead of an uncaught bundled-source stack. */
export async function runJavaCheckCommand(options: JavaCheckOptions): Promise<void> {
  try {
    await runJavaCheck(options);
  } catch (error) {
    diagnostic(
      LogLevel.Error,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Failed,
      { command: `Java ${options.role}` },
      error,
    );
    process.exitCode = 1;
  }
}

/** Build the selected root and its declared sources using Maven's normal reactor and isolated owned outputs. */
export async function runJavaCheck(options: JavaCheckOptions): Promise<void> {
  const source = resolve(options.root ?? process.cwd()),
    distribution = resolve(options.distribution),
    role = options.role;
  const sharedGoals = goals[role];
  if (!sharedGoals) throw new Error(`Unknown Java check: ${role}`);
  if (
    role === "diagnostic"
      ? !options.tests?.trim() || Buffer.byteLength(options.tests) > 1024 || /[\0\r\n]/.test(options.tests)
      : options.tests !== undefined
  )
    throw new Error("Supply a bounded test selector only with the diagnostic Java role");
  const runsTests = ["test", "coverage", "dependency-verify", "diagnostic"].includes(role);
  const profiles = [
    ...new Set([
      ...(role === "coverage" || role === "dependency-verify" ? ["coverage"] : []),
      ...(options.profiles ?? []),
    ]),
  ];
  const properties = options.properties ?? {};
  for (const name of Object.keys(properties))
    if (
      !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(name) ||
      /^(?:aether\.|maven\.|surefire\.|jacoco\.|junit\.|(?:test|skipTests|skipITs|failIfNoTests|groups|excludedGroups|argLine|forkCount|parallel|threadCount|testFailureIgnore)$|workbench\.(?:build|application|runtimeArgs|cpus)$)/.test(
        name,
      )
    )
      throw new Error(`Java check properties cannot replace owned verification/build settings: ${name}`);
  if (options.profiles?.some((profile) => !/^[A-Za-z0-9_+.][A-Za-z0-9_+.-]*$/.test(profile)))
    throw new Error("Java check profiles require literal profile names");
  const configuration = join(source, ".mvn/acquisition.json"),
    configurationBytes = readMavenMetadata(configuration),
    config = decodeMavenAcquisition(JSON.parse(configurationBytes.toString("utf8"))),
    pom = readMavenMetadata(join(source, "pom.xml")),
    index = readMavenMetadata(join(source, ".mvn/checksums/checksums.sha256"));
  const language = options.language ?? (mavenDeclaresKotlin(pomDocument(pom.toString("utf8"))) ? "kotlin" : "java");
  const selectedGoals = (language === "kotlin" ? kotlinGoals[role] : undefined) ?? sharedGoals;
  const extensions = language === "kotlin" ? [".kt", ".java"] : [".java"];
  const workspace = readMavenWorkspace(source, config.sources ?? [], options.projectRoot, { pom, checksums: index });
  const shared = process.env.WORKBENCH_MAVEN_REPOSITORY;
  if (!shared) throw new Error("Java checks require WORKBENCH_MAVEN_REPOSITORY; use a configured Workbench command");
  const modules = workspace ? [workspace.consumer, ...workspace.sources] : [];
  if (workspace && modules.some((module) => existsSync(join(module.root, ".mvn/extensions.xml"))))
    throw new Error("Java source workspaces do not support Maven core extensions");
  const inputs = [
    { path: configuration, bytes: configurationBytes },
    ...(workspace ? modules : [{ root: source, pom, checksums: index }]).flatMap((module) => [
      { path: join(module.root, "pom.xml"), bytes: module.pom },
      { path: join(module.root, ".mvn/checksums/checksums.sha256"), bytes: module.checksums },
    ]),
  ];
  const external = workspace ? mavenWorkspaceExternalChecksums(workspace) : mavenChecksums(index.toString("utf8"));
  assertMavenAdditionalArtifacts(config.additionalArtifacts ?? [], external);
  if (workspace) assertMavenWorkspaceExternalCoordinates(workspace, external);
  const buildRoot = resolve(process.env.WORKBENCH_BUILD_DIR ?? join(source, "build"));
  mkdirSync(buildRoot, { recursive: true });
  const scratch = createCacheScratch(buildRoot, "java-check"),
    cancellation = processCancellation();
  const consumer = join(scratch.directory, "java"),
    stable = join(buildRoot, role === "diagnostic" ? "java-diagnostic" : "java");
  let failure: unknown,
    preserve = false;
  try {
    const runtime = javaRuntime(source),
      cpus = cpuBudget();
    const providers = (workspace?.sources ?? []).map((module, index) => {
      const id = `provider-${String(index)}`;
      return { id, root: module.root, directory: join(scratch.directory, id), module };
    });
    const staged = [{ id: "java", root: source, directory: consumer, module: workspace?.consumer }, ...providers];
    const originals = role === "format-write" ? snapshotJavaSources(join(source, "src"), extensions) : undefined;
    for (const { root, directory, module } of staged) {
      mkdirSync(directory);
      // Copy each input once. Only formatter writeback needs a snapshot of original source bytes.
      for (const name of [".mvn", "src", "LICENSE", "LICENSE.workbench-example"]) {
        const input = join(root, name);
        if (!lstatSync(input, { throwIfNoEntry: false })) continue;
        cpSync(input, join(directory, name), {
          recursive: true,
          preserveTimestamps: true,
          filter: (file) => {
            if (lstatSync(file).isSymbolicLink()) throw new Error("Java inputs must not be symbolic links: " + file);
            return file !== join(root, ".mvn/checksums/checksums.sha256");
          },
        });
      }
      writeFileSync(join(directory, ".mvn/checksums/checksums.sha256"), module?.checksums ?? index);
      let invocation = module?.pom ?? pom;
      if (module) {
        const selectedRuntime: JavaRuntime = root === source ? runtime : { ...javaRuntime(root), kind: "library" };
        invocation = mavenInvocationPom(module.pom, {
          "workbench.build": "target",
          "workbench.application": String(selectedRuntime.kind === "application"),
          "workbench.runtimeArgs": javaRuntimeArguments(selectedRuntime).join(" "),
        });
      }
      if (role === "diagnostic")
        invocation = mavenTestSelectionPom(invocation, root === source ? options.tests : undefined);
      writeFileSync(join(directory, "pom.xml"), invocation);
    }
    if (workspace) {
      cpSync(join(consumer, ".mvn"), join(scratch.directory, ".mvn"), { recursive: true });
      writeFileSync(join(scratch.directory, "pom.xml"), mavenReactorPom([...providers.map(({ id }) => id), "java"]));
    }
    if (role === "format" || role === "format-write" || role === "dependency-verify")
      canonicalJavaSources(join(consumer, "src"), role === "format-write", extensions);
    const diagnosticContext =
      role === "diagnostic"
        ? {
            toolchain: {
              ...(existsSync(join(source, ".java-version"))
                ? { java: readMavenMetadata(join(source, ".java-version")).toString("utf8").trim() }
                : {}),
              ...(existsSync(join(source, ".tool-versions"))
                ? { tools: readMavenMetadata(join(source, ".tool-versions")).toString("utf8").trim() }
                : {}),
            },
            modules: staged.map((module) => {
              const digest = createHash("sha256");
              for (const entry of readdirSync(module.directory, { recursive: true, withFileTypes: true })
                .filter((entry) => entry.isFile())
                .sort((left, right) =>
                  join(left.parentPath, left.name).localeCompare(join(right.parentPath, right.name)),
                )) {
                const path = join(entry.parentPath, entry.name),
                  bytes = readFileSync(path);
                digest
                  .update(JSON.stringify([relative(module.directory, path).replaceAll("\\", "/"), bytes.length]))
                  .update(bytes);
              }
              return {
                path: relative(source, module.root).replaceAll("\\", "/") || ".",
                inputsSha256: digest.digest("hex"),
              };
            }),
          }
        : undefined;
    const cwd = workspace ? scratch.directory : consumer;
    // Maven can request descriptors for superseded plugin dependencies even in a single module.
    // Every check resolves only the verified artifacts selected during preparation.
    const repository = join(scratch.directory, "repository");
    await prepareMavenCheckRepository(shared, external, repository, cancellation.signal);
    const common = [
      "--batch-mode",
      "--strict-checksums",
      "--no-transfer-progress",
      // JUnit already has the full grant. Concurrent reactor modules would each spend it.
      "-T",
      String(workspace && runsTests ? 1 : cpus),
      `-Dmaven.repo.local=${repository}`,
      `-Dworkbench.cpus=${String(cpus)}`,
    ];
    const global = join(scratch.directory, "global-settings.xml");
    writeFileSync(global, emptySettings);
    const settings = join(cwd, ".mvn/settings.xml");
    try {
      writeFileSync(settings, emptySettings, { flag: "wx" });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    common.push(
      "--offline",
      "--settings",
      settings,
      "--global-settings",
      global,
      "-Dmaven.repo.local.head=",
      "-Dmaven.repo.local.tail=",
      "-Daether.offline.protocols=",
      "-Daether.offline.hosts=",
      "-Daether.offline.repositories=",
      "-Daether.enhancedLocalRepository.split=false",
      "-Daether.artifactResolver.postProcessor.trustedChecksums=false",
    );
    if (!workspace)
      common.push(
        `-Dworkbench.build=${join(consumer, "target")}`,
        `-Dworkbench.application=${String(runtime.kind === "application")}`,
        `-Dworkbench.runtimeArgs=${javaRuntimeArguments(runtime).join(" ")}`,
      );
    common.push(
      ...Object.entries(properties).map(([name, value]) => `-D${name}=${value}`),
      ...(profiles.length ? [`-P${profiles.join(",")}`] : []),
    );
    const env = isolatedMavenEnvironment(process.env, cwd, `-XX:ActiveProcessorCount=${String(cpus)}`);
    if (language === "kotlin" && Object.hasOwn(kotlinGoals, role)) {
      const flags = role === "format-write" ? ["--format"] : [];
      const jar = process.env.WORKBENCH_KTLINT_JAR;
      const formatter = jar
        ? ["java", "--enable-native-access=ALL-UNNAMED", "-jar", jar, ...flags, "src/**/*.kt"]
        : ["ktlint", ...flags, "src/**/*.kt"];
      const checked = await runOwnedChild(required(formatter[0], "Kotlin formatter"), formatter.slice(1), {
        cwd: consumer,
        env,
        signal: cancellation.signal,
        owner: scratch.owner,
        stopDescendantsOnExit: true,
      });
      if (checked.descendantsActive) {
        preserve = true;
        throw new Error("Kotlin formatter process tree is still active");
      }
      const failure = processFailure("Kotlin formatting", checked);
      if (failure) throw failure;
    }
    const command = commandInvocation(
      "mvn",
      [
        ...common,
        ...(workspace ? ["-pl", "java", ...(["format", "format-write"].includes(role) ? [] : ["-am"])] : []),
        ...selectedGoals,
      ],
      env,
      cwd,
    );
    const startedAt = new Date().toISOString();
    const result = await runOwnedChild(required(command[0], "Maven command"), command.slice(1), {
      cwd,
      env,
      signal: cancellation.signal,
      owner: scratch.owner,
      stopDescendantsOnExit: true,
    });
    let problem = processFailure(`Maven ${role}`, result);
    if (result.descendantsActive) {
      preserve = true;
      throw new Error(`Maven termination is unproven; preserving Java staging: ${scratch.directory}`, {
        cause: problem,
      });
    }
    let coverage: Buffer | undefined;
    if (runsTests) {
      try {
        const report = join(consumer, "target/site/jacoco/jacoco.xml");
        if (role === "coverage" && existsSync(report)) {
          coverage = readBoundedFile(report, 64 * 1024 ** 2, "JaCoCo coverage report");
          mkdirSync(ownedPath(source, "coverage"), { recursive: true });
          writeAtomic(ownedPath(source, "coverage/jacoco.xml"), coverage);
        }
        const failures = retainJavaTestReports(
          join(consumer, "target/surefire-reports"),
          source,
          {
            role,
            startedAt,
            profiles,
            status: result.status,
            signal: result.signal,
            ...(coverage ? { jacocoSha256: createHash("sha256").update(coverage).digest("hex") } : {}),
            ...(result.error ? { error: result.error.message } : {}),
            ...(options.tests ? { tests: options.tests } : {}),
            ...(diagnosticContext ? { context: diagnosticContext } : {}),
          },
          staged.map(({ id, directory, module, root }) => ({
            id,
            path: module ? module.artifact + " (" + (relative(source, root).replaceAll("\\", "/") || ".") + ")" : ".",
            reports: join(directory, "target/surefire-reports"),
          })),
        );
        if (problem && failures.length)
          problem = new Error(`${problem.message}\n${failures.join("\n")}`, { cause: problem });
      } catch (error) {
        if (problem) throw combineFailures(problem, error, "Maven execution and report retention failed");
        throw error;
      }
    }
    if (problem) throw problem;
    cancellation.signal.throwIfAborted();
    assertMavenFiles(inputs);
    if (coverage) await writeJavaCoverage(coverage.toString("utf8"), source, consumer);
    if (originals) publishJavaFormatting(join(source, "src"), join(consumer, "src"), originals, extensions);
    if (role === "release") {
      const name = options.artifact ?? workspace?.consumer.jar;
      if (!name || !/^[A-Za-z0-9_+.-]+\.jar$/.test(name))
        throw new Error("Supply the project's portable Java artifact name");
      const artifacts: JavaSourceArtifacts = new Map(
        providers.flatMap(
          ({ module, directory }) =>
            [
              [module.pomPath, join(directory, "pom.xml")],
              [module.jarPath, join(directory, "target", module.jar)],
            ] as [string, string][],
        ),
      );
      const output = resolve(
        process.env.WORKBENCH_RELEASE_OUTPUT ?? process.env.WORKBENCH_DIST_DIR ?? join(source, "dist"),
      );
      await packageJavaRelease(source, join(consumer, "target", name), repository, join(output, name.slice(0, -4)), {
        ...(workspace ? { sourceArtifacts: artifacts, externalChecksums: external } : {}),
        signal: cancellation.signal,
      });
    }
    if (role === "docs") {
      const checked = await runOwnedChild(
        process.execPath,
        [join(distribution, "bin/workbench.mjs"), "docs", "README.md"],
        {
          cwd: source,
          env: { ...process.env, WORKBENCH_BUILD_DIR: scratch.directory },
          signal: cancellation.signal,
          owner: scratch.owner,
          stopDescendantsOnExit: true,
        },
      );
      const problem = processFailure("Java documentation verification", checked);
      if (checked.descendantsActive) {
        preserve = true;
        throw new Error(`Java documentation termination is unproven; preserving ${scratch.directory}`, {
          cause: problem,
        });
      }
      if (problem) throw problem;
    }
    cancellation.signal.throwIfAborted();
    await withCacheWriter(
      stable,
      (publish) =>
        publish(undefined, {
          mode: "replace-owned",
          source: consumer,
          cache: "java-build",
          signal: cancellation.signal,
        }),
      { signal: cancellation.signal },
    );
  } catch (error) {
    failure = error;
  }
  await settleCleanup([cancellation.close, ...(preserve ? [] : [scratch.release])], failure);
}

if (isMainScript(import.meta.url)) {
  try {
    if (process.argv[2] !== "diagnostic" || !process.argv[3] || process.argv.length !== 4)
      throw new Error("Use java-check.mjs diagnostic TEST_SELECTOR in a prepared Maven root");
    await runJavaCheck({
      distribution: resolve(import.meta.dirname, ".."),
      role: "diagnostic",
      tests: process.argv[3],
    });
  } catch (error) {
    diagnostic(
      LogLevel.Error,
      DiagnosticOperation.Command,
      DiagnosticOutcome.Failed,
      { command: "Java diagnostic" },
      error,
    );
    process.exitCode = 1;
  }
}
