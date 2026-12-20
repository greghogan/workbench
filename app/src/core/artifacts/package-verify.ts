import { bundledLanguageVariants, bundledStarterFiles } from "../configuration/bundled-language-layout.mts";
import { ownedPath } from "../runtime/paths.js";
import { projectPaths } from "../projects/project-paths.js";
import { verificationCharterPath } from "../distribution/verification-resources.js";
import { createOwnedScratch, removeOwnedTreeAsync, type OwnedScratch } from "../runtime/owned-scratch.mjs";
import { captureOwnedChild, processCancellation } from "../runtime/owned-child.mjs";
import { settleCleanup } from "../diagnostics/diagnostics.mjs";
import { redact } from "../diagnostics/diagnostic-text.mjs";
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { cacheScratchRoot } from "../storage/storage.js";
import { dirname, join, resolve } from "node:path";
import { npmCommand } from "../toolchains/npm-command.js";
import { readDistributionManifest } from "../distribution/distribution-source-manifest.js";
import { readReleaseChecksum, stageReleaseArchive } from "../distribution/release-archive.js";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { workQueue } from "../execution/checks/work-admission.mjs";

export interface VerifiedWorkbenchPackage {
  temporary: string;
  directory: string;
  launcher: string;
  prefix: string;
  environment: NodeJS.ProcessEnv;
  languages: string[];
}

/** Execute the checksummed release archive outside the source checkout. */
export async function verifyWorkbenchPackage(
  artifacts?: string,
  source = process.cwd(),
  exercise?: (installed: VerifiedWorkbenchPackage) => Promise<void>,
  options: {
    packageDirectory?: string;
    qualification?: "full" | "installation";
    starterLanguages?: readonly string[];
    signal?: AbortSignal;
    scope?: OwnedScratch;
    environment?: NodeJS.ProcessEnv;
    onCleanupIssue?: (error: unknown) => void;
    onTiming?: (phase: string, elapsedMs: number) => void;
  } = {},
): Promise<void> {
  const root = resolve(source);
  const packaged = options.packageDirectory
    ? resolve(options.packageDirectory)
    : join(resolve(artifacts ?? process.env.WORKBENCH_DIST_DIR ?? join(root, "dist")), "workbench-artifacts");
  const scratch = options.scope ?? createOwnedScratch(cacheScratchRoot(), "workbench-release-check");
  const temporary = options.scope ? mkdtempSync(join(scratch.directory, "verification-")) : scratch.directory;
  const owner = scratch.owner;
  // The archived executable must discover its consumer, independently of the invoking project's runner context.
  const env: NodeJS.ProcessEnv = {
    ...(options.environment ?? process.env),
    ...Object.fromEntries(
      [
        "WORKBENCH_PROJECT_ROOT",
        "WORKBENCH_CI_CANDIDATE",
        "WORKBENCH_DISTRIBUTION_ROOT",
        "WORKBENCH_LOCAL_CONFIG_ROOT",
        "WORKBENCH_POLICY_REVIEW",
        "WORKBENCH_PROFILE_CONTEXT",
        "WORKBENCH_SHELL_ROOT",
        "WORKBENCH_SHELL_ENVIRONMENT",
        "WORKBENCH_EPHEMERAL_CHECKOUT",
        "WORKBENCH_COLLECTIONS_MATERIALIZED",
        "WORKBENCH_BUILD_DIR",
        "WORKBENCH_DIST_DIR",
        "WORKBENCH_DEPENDENCIES_DIR",
        "WORKBENCH_RELEASE_ARTIFACT",
        "WORKBENCH_RELEASE_OUTPUT",
        "WORKBENCH_STORAGE_PROJECT",
        "WORKBENCH_EXECUTING_SPEC",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_PREFIX",
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
      ].map((name) => [name, undefined]),
    ),
    WORKBENCH_CONFIG_HOME: join(temporary, "config"),
    WORKBENCH_DATA_HOME: join(temporary, "data"),
    WORKBENCH_CACHE_HOME: join(temporary, "cache"),
    WORKBENCH_STATE_HOME: join(temporary, "state"),
    WORKBENCH_STORAGE_EXTERNAL: "false",
    WORKBENCH_STORAGE_ROOT: join(temporary, "cache"),
    npm_config_cache: join(temporary, "npm-cache"),
    npm_config_update_notifier: "false",
    GIT_CONFIG_GLOBAL: join(temporary, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
  const cancellation = processCancellation();
  const signal = options.signal ? AbortSignal.any([options.signal, cancellation.signal]) : cancellation.signal;
  const reportTime = (phase: string, started: number) => {
    options.onTiming?.(phase, performance.now() - started);
  };
  async function run(command: string, args: string[], cwd = temporary, phase?: string): Promise<string> {
    const started = performance.now();
    const result = await captureOwnedChild(command, args, {
      cwd,
      env,
      signal,
      owner,
    }).finally(() => {
      if (phase) reportTime(phase, started);
    });
    if (result.error || result.status !== 0)
      throw new Error(
        `Release artifact check failed: ${phase ?? command} (${String(result.signal ?? result.status)}): ${redact(result.error?.message ?? (result.stderr.trim() || result.stdout)).slice(-4096)}`,
        {
          cause: result.error,
        },
      );
    return result.stdout;
  }
  let failure: unknown;
  try {
    writeFileSync(join(temporary, "gitconfig"), "");
    const staging = join(temporary, "runtime with spaces 雪");
    mkdirSync(staging, { mode: 0o700 });
    const extractionStarted = performance.now();
    const { archive, directory, manifest } = await stageReleaseArchive(
      join(packaged, "workbench.tar.gz"),
      readReleaseChecksum(packaged),
      staging,
      signal,
    );
    reportTime("extract and verify archive", extractionStarted);

    const fixtureCharter = verificationCharterPath(directory);
    const full = options.qualification !== "installation";
    if (full) {
      const consumer = join(temporary, "consumer");
      const extracted = join(directory, "bin/workbench.mjs");
      const probe = (...args: string[]) =>
        run(process.execPath, [extracted, ...args], consumer, "consumer: " + args.join(" "));
      mkdirSync(consumer);
      await run(process.execPath, [extracted, "--help"], directory, "bootstrap extracted package");
      await run("git", ["init", "--quiet"], consumer, "consumer: git init");
      await probe("init", "--id", "consumer", "--no-workbench-collection");
      copyFileSync(fixtureCharter, join(consumer, projectPaths.charter));
      writeFileSync(
        join(consumer, projectPaths.automation),
        `[[check]]
  name = "Consumer command"
  role = "test"
  command = ${JSON.stringify(["node", "-e", "require('node:fs').writeFileSync('checked', process.cwd())"])}
  `,
      );
      await probe("sync");
      const references = await probe("language");
      if (!references.includes(join(directory, "examples/languages/javascript")))
        throw new Error("Release artifact does not discover its own reference examples");
      const rejectionStarted = performance.now();
      const removedCommand = await captureOwnedChild(process.execPath, [extracted, "language", "check"], {
        cwd: consumer,
        env,
        signal,
        owner,
      });
      reportTime("consumer: reject removed command", rejectionStarted);
      if (
        removedCommand.error ||
        removedCommand.status === 0 ||
        !/too many arguments for ['"]language['"]/.test(removedCommand.stderr)
      )
        throw new Error(
          `Release artifact did not reject the removed reference-check command: ${removedCommand.error?.message ?? removedCommand.stderr}`,
        );
      await probe("pre-commit");
      if (realpathSync(readFileSync(join(consumer, "checked"), "utf8")) !== realpathSync(consumer))
        throw new Error("Release artifact did not run the consumer's configured check in its project root");
      mkdirSync(join(consumer, "application"));
      await probe("language", "init", "javascript", "application");
      await probe("sync");
      await probe("validate");
    }

    // Extraction alone misses npm's transformations of template files such as .gitignore.
    const npm = npmCommand({ sdkOnly: true });
    const prefix = join(temporary, "npm installation with spaces 雪");
    await run(
      npm.command,
      [
        ...npm.prefix,
        "install",
        "--global",
        "--offline",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        "--prefix",
        prefix,
        archive,
      ],
      temporary,
      "npm install",
    );
    const installed = join(prefix, ...(process.platform === "win32" ? [] : ["lib"]), "node_modules/@workbench/cli");
    const variants = bundledLanguageVariants(installed);
    for (const { directory } of variants)
      for (const { file, reference, asset } of bundledStarterFiles(installed, directory))
        if (!lstatSync(ownedPath(installed, asset ?? reference), { throwIfNoEntry: false })?.isFile())
          throw new Error(`Installed starter ${directory} is missing ${file}`);
    const launcher = join(installed, "bin/workbench.mjs");
    if (readDistributionManifest(installed).sha256 !== manifest.sha256)
      throw new Error("npm installation changed the candidate's original source manifest");
    const languages = [...new Set(variants.map(({ language }) => language))];
    const starters = options.starterLanguages ?? (full ? languages : []);
    for (const language of starters)
      if (!languages.includes(language)) throw new Error(`The installed package does not provide '${language}'`);
    if (starters.length) {
      const charterContents = readFileSync(fixtureCharter);
      await workQueue(
        variants.filter(({ language }) => starters.includes(language)),
        { capacity: cpuBudget(env), signal },
        async ({ language, buildSystem: build }) => {
          const project = join(temporary, `consumer-${language}${build ? "-" + build : ""}`);
          // Init synchronizes agent context. Give it the actual charter on its first pass.
          const charter = join(project, projectPaths.charter);
          mkdirSync(dirname(charter), { recursive: true });
          writeFileSync(charter, charterContents);
          await run(
            process.execPath,
            [
              launcher,
              "init",
              project,
              "--language",
              language,
              "--no-workbench-collection",
              ...(build ? ["--build-system", build] : []),
            ],
            temporary,
            `${language}: init`,
          );
          if (!readFileSync(charter).equals(charterContents))
            throw new Error(`${language}: starter replaced the existing charter`);
          await run(process.execPath, [launcher, "validate"], project, `${language}: validate`);
          const plan = await run(
            process.execPath,
            [launcher, "check", "--list", "--stage", "commit"],
            project,
            `${language}: check --list`,
          );
          if (!plan.includes(`${language}@.`))
            throw new Error(`${language}: installed starter has no configured checks`);
          if (language === "ruby" && !existsSync(join(project, "test/coverage_helper.rb")))
            throw new Error("Ruby starter omits its coverage helper");
        },
      );
    }

    await exercise?.({
      temporary,
      directory: installed,
      launcher,
      prefix,
      environment: env,
      languages,
    });
    console.log(
      `Verified release artifacts from ${root} outside the source checkout${full ? ", including npm-installed starters for every bundled language." : "."}`,
    );
  } catch (error) {
    failure = error;
  } finally {
    await settleCleanup(
      [
        () => {
          cancellation.close();
        },
        async () => {
          try {
            const started = performance.now();
            owner.assertIdle();
            if (options.scope) await removeOwnedTreeAsync(temporary);
            else scratch.release();
            reportTime("remove verification workspace", started);
          } catch (error) {
            options.onCleanupIssue?.(error);
            throw error;
          }
        },
      ],
      failure,
    );
  }
}
