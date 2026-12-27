import { qualifyInstalledZig } from "./zig-offline.js";
import { mixedConsumerLanguages } from "../../../src/core/execution/ci/support/ci-operations.mjs";
import { verificationCharterPath } from "../../../src/core/distribution/verification-resources.js";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "smol-toml";
import {
  ConsumerCommands,
  consumerCommandDiagnostics,
  type ConsumerCommandResult,
} from "./consumer-integration-runner.js";
import {
  consumerFault,
  consumerStarters,
  installedStarter,
  consumerSnapshot,
  configureConsumerCompiler,
  enableAdoptedApplicationChecks,
} from "./consumer-integration-fixtures.js";
import { CheckCancellation } from "../../../src/core/execution/checks/check-cancellation.js";
import { editToml } from "../../../src/core/configuration/toml-edit.js";
import type { VerifiedWorkbenchPackage } from "../../../src/core/artifacts/package-verify.js";
import type { CheckRunResult } from "../../../src/core/execution/checks/check-report.js";
import type { ProcessLock } from "../../../src/core/storage/process-lock.js";
import type { CompilerFamily } from "../../../src/core/toolchains/compiler-catalog.mjs";
import type { ConsumerProfileReport, ConsumerReportRecorder } from "./consumer-integration-report.js";
import { consumerEnvironment, offlineNodeOptions, type ConsumerCache } from "./consumer-environment.js";
import { runConsumerSuite } from "./consumer-integration-scenarios.js";

export async function exerciseConsumerProfile(
  installed: VerifiedWorkbenchPackage,
  templates: string,
  options: {
    languages: string[];
    compiler?: CompilerFamily;
    scenarios?: "language" | "shared";
    standalone?: string[];
    case?: string;
    phase?: "prepare" | "check";
  },
  sharedCache: ConsumerCache,
  output: string,
  cancellation: CheckCancellation,
  owner: ProcessLock,
  report: ConsumerProfileReport,
  recorder: ConsumerReportRecorder,
): Promise<void> {
  await runConsumerSuite(
    { report, recorder, output, cancellation, owner, label: report.id },
    async (commands, scenarios) => {
      const logs = join(output, "commands");
      const scenario = (name: string, action: () => Promise<void>) =>
        options.case && options.case !== name ? Promise.resolve(undefined) : scenarios.run(name, action);
      const languages = options.languages;
      assert.ok(
        languages.length > 0 && new Set(languages).size === languages.length,
        "Select unique integration languages",
      );
      for (const language of languages)
        assert.ok(
          installed.languages.includes(language) && consumerStarters[language],
          `Unsupported integration language: ${language}`,
        );
      // Shared journeys also enumerate starters exercised in other jobs. Only
      // the projects executed here need their platform SDKs on PATH.
      const hostLanguages =
        options.scenarios === "shared"
          ? [...new Set([...(options.standalone ?? []), ...mixedConsumerLanguages.flat()])]
          : languages;
      const env = consumerEnvironment(installed, sharedCache, hostLanguages);
      const cli = (name: string, project: string, args: string[], failure = false, environment = env) =>
        commands.run(
          name,
          [process.execPath, installed.launcher, ...args, ...(args[0] === "init" ? ["--no-workbench-collection"] : [])],
          project,
          environment,
          failure,
        );
      const git = (name: string, project: string, args: string[], environment = env) =>
        commands.capture(name, ["git", ...args], project, environment);
      const charter = verificationCharterPath(installed.directory);
      const finishRecords = async (name: string, project: string) => {
        if (options.compiler) configureConsumerCompiler(project, installed.directory, options.compiler);
        cpSync(charter, join(project, "workbench/CHARTER.md"));
        writeFileSync(join(project, ".workbench-consumer-fixture"), "disposable integration fixture\n");
        await cli(`${name}-sync`, project, ["sync"]);
        await cli(`${name}-validate`, project, ["validate"]);
      };
      const installTools = async (
        name: string,
        project: string,
        selection: { path?: string; language?: string; environment?: NodeJS.ProcessEnv } = {},
      ) => {
        const excluded = selection.language && consumerStarters[selection.language]?.excludedTool;
        const path = selection.path === undefined ? [] : ["--path", selection.path];
        commands.progress(name, "Installing toolchains");
        await cli(
          `${name}-tools`,
          project,
          ["tools", "install", ...path, ...(excluded ? ["--exclude-tool", excluded] : [])],
          false,
          selection.environment,
        );
        return path;
      };
      const prepare = async (name: string, project: string, selection: Parameters<typeof installTools>[2] = {}) => {
        const path = await installTools(name, project, selection);
        commands.progress(name, "Preparing inputs");
        await cli(`${name}-prepare`, project, ["prepare", ...path], false, selection.environment);
      };
      const check = async (name: string, project: string, args: string[], fail = false, environment = env) => {
        const path = join(output, `${name}.json`);
        await cli(
          name,
          project,
          ["check", ...args, "--environment", "native", "--no-cache", "--report", path],
          fail,
          environment,
        );
        const result = JSON.parse(readFileSync(path, "utf8")) as { success: boolean; runs: CheckRunResult[] };
        assert.equal(result.success, !fail, `${name}: check outcome`);
        const checks = result.runs.flatMap((run) => run.checks);
        assert.ok(
          checks.some((entry) => entry.role === "test" || entry.role === "coverage"),
          `${name}: application tests must run`,
        );
        if (fail)
          assert.ok(
            checks.some((entry) => entry.status === "failed" && ["test", "coverage"].includes(entry.role)),
            `${name}: the application test must reject the behavioral fault`,
          );
        else
          assert.ok(
            checks.length > 0 && checks.every((entry) => entry.status === "passed"),
            `${name}: incomplete check gate`,
          );
      };
      for (const language of languages) {
        if (options.scenarios === "shared" && !options.standalone?.includes(language)) continue;
        const starter = installedStarter(installed.directory, language);
        const project = join(installed.temporary, `journey-${language} space 雪`),
          application = "application";
        await scenario(`${language}-new-project`, async () => {
          if (options.phase !== "check") {
            const cold: NodeJS.ProcessEnv = {
              ...env,
              WORKBENCH_CACHE_HOME: join(installed.temporary, `${language}-empty-cache`),
            };
            cold.NODE_OPTIONS = offlineNodeOptions;
            await cli(
              `${language}-plan`,
              installed.temporary,
              ["init", project, "--language", language, "--root", application, "--plan"],
              false,
              cold,
            );
            assert.equal(existsSync(project), false, "Preview must not create the destination");
            await cli(
              `${language}-init`,
              installed.temporary,
              ["init", project, "--language", language, "--root", application],
              false,
              cold,
            );
            assert.equal(
              existsSync(join(installed.temporary, `${language}-empty-cache`, "toolchains")),
              false,
              "Initialization must not install toolchains",
            );
            await finishRecords(language, project);
            await prepare(language, project, { path: application, language });
          }
          if (options.phase === "prepare") return;
          if (starter.fixture.standaloneGate) {
            await cli("go-native-build", project, [
              "shell",
              "--path",
              application,
              "--environment",
              "native",
              "--",
              "sh",
              "-ec",
              [
                "go_executable=$(command -v go)",
                'export PATH="${go_executable%/*}" CGO_ENABLED=0 GOPROXY=off GOTOOLCHAIN=local GOWORK=off',
                "if command -v workbench >/dev/null 2>&1; then exit 1; fi",
                "go build -mod=readonly -o ./build/native-count.exe ./cmd/count",
                'test "$(./build/native-count.exe a banana)" = 3',
              ].join("\n"),
            ]);
          }
          // The Go journey covers the standalone entry point. The staged commit exercises each language's full gate.
          if (starter.fixture.standaloneGate) {
            commands.progress(language, "Running standalone gate");
            await check(`${language}-gate`, project, ["--stage", "commit"]);
          }
          await cli(`${language}-hooks`, project, ["init", "--adopt", "--hooks"]);
          await git(`${language}-stage`, project, ["add", "--all"]);
          await commands.run(
            `${language}-approve-fixture`,
            [
              process.execPath,
              "-e",
              "require(process.argv[1]).approveConsumerFixture(process.argv[2],process.argv[3]);",
              join(installed.directory, "bundle/consumer.cjs"),
              project,
              charter,
            ],
            project,
            env,
          );
          commands.progress(language, "Committing");
          // Ruby's language-server transport must accept the Unicode project path even on a C-locale host.
          const cLocale = { ...env, LANG: "C", LC_ALL: "C" };
          if (starter.fixture.cLocale && process.platform === "win32") {
            // Git Bash strips non-ASCII path characters in the C locale. Exercise Ruby directly in that locale.
            await cli("ruby-c-locale", project, ["check", "--role", "type", "--no-cache"], false, cLocale);
          }
          await git(
            `${language}-commit`,
            project,
            ["commit", "--quiet", "-m", "Create integration fixture"],
            starter.fixture.cLocale && process.platform !== "win32" ? cLocale : env,
          );
          assert.match(await git(`${language}-head`, project, ["rev-parse", "HEAD"]), /^[a-f0-9]{40,64}\s*$/);
          const fault = consumerFault(language, join(project, application));
          writeFileSync(fault.path, fault.broken);
          try {
            await check(`${language}-broken`, project, ["--role", "test"], true);
          } finally {
            writeFileSync(fault.path, fault.original);
          }
          await check(`${language}-recovered`, project, ["--role", "test"]);
          // Exercise the installed release runner and the starter's copied verifier as a pair.
          if (starter.fixture.verifyRelocation)
            await cli(
              `${language}-relocation`,
              project,
              ["check", "--path", application, "--role", "release", "--role", "release-verify", "--no-cache"],
              false,
              env,
            );
          if (language === "zig")
            await qualifyInstalledZig(installed, project, application, sharedCache, commands, env);
          const tracked = (await git(`${language}-tracked`, project, ["ls-files", "-z"])).split("\0").filter(Boolean);
          const before = consumerSnapshot(project, tracked);
          const rejected = await cli(
            `${language}-repeat-starter`,
            project,
            ["language", "init", language, application],
            true,
          );
          assert.match(consumerCommandDiagnostics(rejected).stderr, /already registered/);
          assert.deepEqual(
            consumerSnapshot(project, tracked),
            before,
            "Repeated starter setup must preserve user files",
          );
          const offline = {
            ...env,
            WORKBENCH_OFFLINE: "1",
            UV_OFFLINE: "1",
            CARGO_NET_OFFLINE: "true",
            GOPROXY: "off",
            GOSUMDB: "off",
            COMPOSER_DISABLE_NETWORK: "1",
            MAVEN_ARGS: "--offline",
            NODE_OPTIONS: offlineNodeOptions,
          };
          const configPath = join(project, "workbench/config.toml");
          const configText = readFileSync(configPath, "utf8");
          const config = parse(configText);
          (config.checks as Record<string, unknown>).pass_environment = [
            "NODE_OPTIONS",
            "UV_OFFLINE",
            "CARGO_NET_OFFLINE",
            "GOPROXY",
            "GOSUMDB",
            "COMPOSER_DISABLE_NETWORK",
            "MAVEN_ARGS",
          ];
          writeFileSync(configPath, editToml(configText, config));
          if (process.platform === "win32") {
            const result = await cli(`${language}-offline`, project, ["check", "--role", "test"], true, offline);
            assert.match(
              consumerCommandDiagnostics(result).stderr,
              /Offline check execution is unavailable on Windows/,
            );
          } else {
            await check(`${language}-offline`, project, ["--role", "test"], false, offline);
          }
        });
        if (language === "java" && options.phase !== "check") {
          await scenarios.run(
            "java-runtime-distribution",
            async () => {
              await cli("java-runtime-distribution", project, [
                "shell",
                "--path",
                application,
                "--",
                process.execPath,
                "-e",
                "require(process.argv[1]).verifyJavaConsumerDistribution(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });",
                join(installed.directory, "bundle/consumer.cjs"),
                installed.directory,
              ]);
            },
            ["java-new-project"],
          );
        }
        await scenario(`${language}-adoption`, async () => {
          const adopted = join(installed.temporary, `adopt-${language}`);
          if (options.phase !== "check") {
            mkdirSync(adopted);
            await git(`${language}-existing-git`, adopted, ["init", "--quiet"]);
            const { assets } = starter;
            for (const path of assets) {
              const target = join(adopted, path);
              mkdirSync(dirname(target), { recursive: true });
              cpSync(join(templates, `consumer-${language}`, path), target);
            }
            writeFileSync(
              join(adopted, "AGENTS.md"),
              "# Existing project guidance\n\nPreserve this exact human-authored fixture guidance.\n",
            );
            writeFileSync(
              join(adopted, "existing-check.cjs"),
              "require('node:fs').writeFileSync('existing-check-ran', 'passed');\n",
            );
            await git(`${language}-existing-hook`, adopted, ["config", "core.hooksPath", ".existing-hooks"]);
            const before = consumerSnapshot(adopted, assets);
            await cli(`${language}-adopt`, adopted, [
              "init",
              "--adopt",
              "--language",
              language,
              "--check",
              "node existing-check.cjs",
            ]);
            assert.deepEqual(
              consumerSnapshot(adopted, assets),
              before,
              "Adoption must preserve application files and locks",
            );
            assert.ok(
              readFileSync(join(adopted, "AGENTS.md"), "utf8").startsWith(
                "# Existing project guidance\n\nPreserve this exact human-authored fixture guidance.\n",
              ),
            );
            assert.equal(
              (await git(`${language}-preserved-hook`, adopted, ["config", "core.hooksPath"])).trim(),
              ".existing-hooks",
            );
            await finishRecords(`${language}-adopt`, adopted);
            // Split CI runs reserve execution for the offline check phase.
            if (!options.phase) {
              // The adopted project can select different compiler inputs from the starter.
              await installTools(`${language}-original`, adopted, { path: ".", language });
              await check(`${language}-original-check`, adopted, ["--role", "test"]);
              const marker = join(adopted, "existing-check-ran");
              assert.equal(readFileSync(marker, "utf8"), "passed");
              unlinkSync(marker);
            }
            enableAdoptedApplicationChecks(adopted, installed.directory, starter);
            await prepare(`${language}-adopt`, adopted, { path: ".", language });
          }
          if (options.phase === "prepare") return;
          // Exercise the original custom command in the first offline gate as well as after recovery.
          const marker = join(adopted, "existing-check-ran");
          assert.equal(existsSync(marker), false, "The check must not run during dependency preparation");
          await check(`${language}-adopt-check`, adopted, ["--role", "test"]);
          assert.equal(readFileSync(marker, "utf8"), "passed");
          unlinkSync(marker);
          const fault = consumerFault(language, adopted);
          writeFileSync(fault.path, fault.broken);
          try {
            await check(`${language}-adopt-broken`, adopted, ["--role", "test"], true);
          } finally {
            writeFileSync(fault.path, fault.original);
          }
          await check(`${language}-adopt-recovered`, adopted, ["--role", "test"]);
          assert.equal(readFileSync(join(adopted, "existing-check-ran"), "utf8"), "passed");
        });
        if (language === "kotlin") {
          await scenario("kotlin-gradle-starter", async () => {
            const project = join(installed.temporary, "journey-kotlin-gradle space 雪");
            if (options.phase !== "check") {
              await cli("kotlin-gradle-init", installed.temporary, [
                "init",
                project,
                "--language",
                "kotlin",
                "--build-system",
                "gradle",
                "--root",
                application,
              ]);
              await finishRecords("kotlin-gradle", project);
              await prepare("kotlin-gradle", project, { path: application, language });
            }
            if (options.phase === "prepare") return;
            await check("kotlin-gradle-gate", project, ["--path", application]);
            await cli("kotlin-gradle-release", project, ["check", "--path", application, "--role", "release"]);
          });
        }
      }
      if (options.scenarios === "language") return;
      for (const pair of mixedConsumerLanguages) {
        if (!pair.every((language) => languages.includes(language))) continue;
        const name = pair.join("-"),
          project = join(installed.temporary, `mixed-${name}`);
        await scenario(`mixed-${name}`, async () => {
          await cli(`${name}-records`, installed.temporary, ["init", project, "--records-only"]);
          for (const language of pair)
            await cli(`${name}-${language}-init`, project, [
              "init",
              "--language",
              language,
              "--root",
              `components/${language}`,
            ]);
          await finishRecords(name, project);
          const inputs =
            name === "javascript-typescript"
              ? { ...env, XDG_CACHE_HOME: join(installed.temporary, "mixed-pnpm-metadata") }
              : env;
          await prepare(name, project, { environment: inputs });
          await check(`${name}-mixed-check`, project, ["--role", "test"], false, inputs);
        });
      }
      if (options.scenarios === "shared" && options.compiler) return;
      await scenario("concurrent-gates-and-cancellation", async () => {
        const project = join(installed.temporary, "concurrent-consumer");
        await cli("concurrent-init", installed.temporary, ["init", project, "--records-only"]);
        await finishRecords("concurrent", project);
        writeFileSync(
          join(project, "wait.cjs"),
          `const fs = require('node:fs');
if (!fs.existsSync('release')) { fs.writeFileSync('ready', 'ready'); setInterval(() => {}, 1000); }
else fs.writeFileSync('retried', 'passed');\n`,
        );
        writeFileSync(
          join(project, "workbench/automation.toml"),
          `[[check]]\nname = "Fixture waiting command"\nrole = "test"\nrequires_setup = false\ncommand = ["node", "wait.cjs"]\n`,
        );
        // Windows Job Object termination is a crash. Ask the CLI to handle Ctrl-C before giving up on drainage.
        const interrupt = join(project, "interrupt.cjs");
        writeFileSync(
          interrupt,
          'process.stdin.once("data", () => { process.stdin.pause(); process.emit("SIGINT", "SIGINT"); });\n',
        );
        const input = new PassThrough();
        const stopFirst = new AbortController();
        let watchdog: ReturnType<typeof setTimeout> | undefined;
        const firstCommands = new ConsumerCommands(logs, AbortSignal.any([cancellation.signal, stopFirst.signal]), {
          owner,
          observe: (entry) => {
            if (!commands.results.includes(entry)) commands.results.push(entry);
            recorder.save();
          },
        });
        const invocation = [process.execPath, installed.launcher, "check", "--no-cache"];
        commands.progress("cancelled", "Running gate");
        const first = firstCommands
          .run(
            "cancelled-gate",
            {
              command: [
                process.execPath,
                "--require",
                interrupt,
                join(installed.directory, "bundle/main.cjs"),
                ...invocation.slice(2),
              ],
              input,
            },
            project,
            { ...env, WORKBENCH_DISTRIBUTION_ROOT: installed.directory },
          )
          .catch((error: unknown) => error);
        let second: Promise<ConsumerCommandResult> | undefined;
        const waitUntil = async (condition: () => boolean) => {
          const deadline = Date.now() + 30000;
          while (!condition()) {
            cancellation.checkpoint();
            assert.ok(Date.now() < deadline, "Consumer synchronization watchdog expired");
            await delay(10);
          }
        };
        try {
          await waitUntil(() => existsSync(join(project, "ready")));
          commands.progress("waiting-second", "Running gate");
          second = commands.run(
            "waiting-second-gate",
            { command: invocation, signal: AbortSignal.timeout(90_000) },
            project,
            env,
          );
          // Attach rejection immediately while the first gate still owns the checkout.
          void second.catch(() => undefined);
          await waitUntil(() =>
            readdirSync(logs)
              .filter((name) => name.endsWith("waiting-second-gate.stderr.log"))
              .some((name) => readFileSync(join(logs, name), "utf8").includes("Waiting for another check gate")),
          );
          watchdog = setTimeout(() => {
            stopFirst.abort();
          }, 30_000);
          input.end("cancel\n");
          await first;
          assert.equal(firstCommands.results[0]?.status, 130, "The cancelled gate must drain and report cancellation");
          writeFileSync(join(project, "release"), "release");
          await second;
          assert.equal(readFileSync(join(project, "retried"), "utf8"), "passed");
          await cli("concurrent-retry", project, ["check", "--no-cache"]);
        } finally {
          clearTimeout(watchdog);
          input.end();
          writeFileSync(join(project, "release"), "release");
          await Promise.allSettled([first, ...(second ? [second] : [])]);
        }
      });
    },
  );
}
