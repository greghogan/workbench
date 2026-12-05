import { constants, cpSync, existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { join, resolve } from "node:path";
import { verifyWorkbenchPackage } from "../../../src/core/artifacts/package-verify.js";
import { runOwnedChild } from "../../../src/core/runtime/owned-child.mjs";
import { processFailure } from "../../../src/core/runtime/process-outcome.mjs";
import { describeError, writeDiagnosticText } from "../../../src/core/diagnostics/diagnostics.mjs";
import { hashFile } from "../../../src/core/runtime/file-reads.js";
import { readDistributionSource } from "../../../src/core/distribution/distribution-identity.js";
import { readDistributionManifest } from "../../../src/core/distribution/distribution-source-manifest.js";
import { CheckCancellation } from "../../../src/core/execution/checks/check-cancellation.js";
import { createOwnedScratch, type OwnedScratch } from "../../../src/core/runtime/owned-scratch.mjs";
import { createSourceSnapshot } from "../../../src/core/execution/snapshots/source-snapshot.mjs";
import { userDirectory } from "../../../src/core/storage/storage.js";
import type { CompilerFamily } from "../../../src/core/toolchains/compiler-catalog.mjs";
import { exerciseCIHosting } from "./consumer-ci.js";
import { consumerCandidate } from "./consumer-candidate.js";
import { consumerEnvironment } from "./consumer-environment.js";
import { consumerStarters } from "./consumer-integration-fixtures.js";
import { exerciseConsumerInstallations } from "./consumer-integration-installation.js";
import { executeConsumerProfiles, planConsumerProfiles } from "./consumer-integration-plan.js";
import { exerciseConsumerProfile } from "./consumer-integration-profile.js";
import { ConsumerReportRecorder, retainConsumerDiagnostics } from "./consumer-integration-report.js";
import { runConsumerSuite } from "./consumer-integration-scenarios.js";
import { exerciseSourceCheckout } from "./consumer-source.js";

export interface ConsumerIntegrationOptions {
  hostingOnly?: boolean;
  installationsOnly?: boolean;
  projectPinOnly?: boolean;
  profilesOnly?: boolean;
  artifacts?: string;
  output?: string;
  languages?: string[];
  coldCache?: boolean;
  compilers?: CompilerFamily[];
  scenarios?: "language" | "shared";
  standalone?: string[];
  case?: string;
  candidateRevision?: string;
  fixture?: { directory: string; phase: "prepare" | "check" };
}
/** One archive and package installation serve all profiles; independent profile failures do not suppress evidence. */
export async function runConsumerIntegration(options: ConsumerIntegrationOptions = {}): Promise<void> {
  const languages = options.languages ?? Object.keys(consumerStarters);
  if (languages.some((language) => !Object.hasOwn(consumerStarters, language)))
    throw new Error("Unsupported integration language");
  if (options.standalone?.some((language) => !languages.includes(language)))
    throw new Error("Standalone journey is outside the integration language selection");
  const profiles =
    options.hostingOnly || options.installationsOnly || options.projectPinOnly
      ? []
      : planConsumerProfiles(languages, options.compilers);
  const source = process.cwd(),
    parent = join(source, "build/consumer-integration");
  if (!options.output) mkdirSync(parent, { recursive: true });
  const output = options.output ? resolve(options.output) : mkdtempSync(join(parent, "run-"));
  if (options.output) mkdirSync(output);
  const recorder = new ConsumerReportRecorder(join(output, "results.json")),
    report = recorder.result;
  for (const profile of profiles) recorder.profile(profile.id, profile.languages, profile.compiler);
  const cancellation = new CheckCancellation("Consumer integration");
  let scratch: OwnedScratch | undefined;
  let primary: unknown;
  try {
    // Keep owned build storage shallow enough for Windows compiler-generated paths.
    scratch = createOwnedScratch(userDirectory("cache"), "ci");
    const scope = scratch;
    const cache = {
      tools: options.coldCache ? join(scope.directory, "cold-cache") : userDirectory("cache"),
      builds: options.fixture ? join(options.fixture.directory, "storage") : scope.directory,
      ...(options.fixture ? { preparedToolchain: true } : {}),
    };
    let artifacts = options.artifacts;
    const hostedRevision = artifacts ? process.env.GITHUB_SHA : undefined;
    const timing = (phase: string, elapsed: number) => {
      console.log(`${phase} (${(elapsed / 1000).toFixed(2)} s)`);
    };
    const needsSource =
      !options.installationsOnly &&
      !options.projectPinOnly &&
      !options.profilesOnly &&
      (Boolean(hostedRevision) || !options.hostingOnly);
    const captureStarted = performance.now();
    const snapshot =
      !artifacts || needsSource
        ? await createSourceSnapshot({
            source,
            destination: join(scope.directory, "consumer-source"),
            environment: process.env,
            signal: cancellation.signal,
            owner: scope.owner,
            ...(hostedRevision ? { revision: hostedRevision } : {}),
          })
        : undefined;
    if (snapshot) timing("Capture consumer package sources", performance.now() - captureStarted);
    // Hosted jobs must use their supplied artifact. A cold run must rebuild the local package.
    const candidate =
      !artifacts && snapshot && !options.coldCache
        ? consumerCandidate(process.env.WORKBENCH_BUILD_DIR ?? cache.tools, snapshot.tree)
        : undefined;
    const localPackage = join(scope.directory, "package");
    const reuseStarted = performance.now();
    if (candidate?.restore(localPackage)) {
      artifacts = localPackage;
      timing("Reuse local consumer package", performance.now() - reuseStarted);
    }
    const rebuilt = !artifacts;
    if (!artifacts && snapshot) {
      // Building writes bundles into the source. Keep a pristine snapshot only for suites that use it.
      const directory = needsSource ? join(scope.directory, "package-source") : snapshot.directory;
      if (needsSource) {
        const copyStarted = performance.now();
        cpSync(snapshot.directory, directory, {
          recursive: true,
          verbatimSymlinks: true,
          mode: constants.COPYFILE_FICLONE,
        });
        timing("Copy consumer package sources", performance.now() - copyStarted);
      }
      artifacts = localPackage;
      const environment = {
        ...process.env,
        WORKBENCH_CHECK_SCOPED: undefined,
        WORKBENCH_PROJECT_ROOT: directory,
        WORKBENCH_DISTRIBUTION_ROOT: directory,
        WORKBENCH_LOCAL_CONFIG_ROOT: source,
        WORKBENCH_RELEASE_OUTPUT: artifacts,
      };
      for (const [name, args] of [
        [
          "Prepare consumer package sources",
          ["scripts/setup-development.mjs", "--build-only", "--dependencies", source],
        ],
        ["Build consumer package", ["scripts/package-workbench.mjs", "--prepared-bundles"]],
      ] as const) {
        const started = performance.now();
        const result = await runOwnedChild(process.execPath, [...args], {
          cwd: directory,
          env: environment,
          signal: cancellation.signal,
          owner: scope.owner,
        });
        timing(name, performance.now() - started);
        const failure = processFailure(name, result);
        if (failure) throw failure;
      }
    }
    cancellation.checkpoint();
    if (!artifacts) throw new Error("Missing consumer package");
    report.artifactSha256 = hashFile(join(artifacts, "workbench-artifacts/workbench.tar.gz"));
    report.phase = "verifying";
    recorder.save();
    const packageStarted = performance.now();
    await verifyWorkbenchPackage(
      artifacts,
      source,
      async (installed) => {
        console.log(
          `Installed and verified the consumer package in ${((performance.now() - packageStarted) / 1000).toFixed(1)} s`,
        );
        const revision = readDistributionSource(installed.directory)?.revision;
        for (const expected of [hostedRevision, options.candidateRevision]) {
          if (expected && revision !== expected)
            throw new Error("The installed consumer package differs from the selected revision");
        }
        if (revision) report.candidateRevision = revision;
        report.mode = options.fixture?.phase ?? (options.case ? "replay" : "complete");
        const manifest = readDistributionManifest(installed.directory);
        report.sourceManifestSha256 = manifest.sha256;
        report.phase = "installations";
        recorder.save();
        await runConsumerSuite(
          {
            report: report.installations,
            recorder,
            output: join(output, "installations"),
            cancellation,
            owner: scope.owner,
            label: "installations",
          },
          async (commands, scenarios) => {
            if (options.profilesOnly || options.case) {
              await scenarios.run("Candidate installed and selected starters verified", () => Promise.resolve());
              return;
            }
            const temporary = join(installed.temporary, "installations");
            mkdirSync(temporary, { recursive: true });
            const fixture = { ...installed, temporary };
            if (!options.hostingOnly) {
              await exerciseConsumerInstallations(
                fixture,
                consumerEnvironment(fixture, cache, []),
                commands,
                scenarios,
                options.projectPinOnly,
              );
              if (options.installationsOnly || options.projectPinOnly) return;
              if (!snapshot) throw new Error("Missing consumer source snapshot");
              await exerciseSourceCheckout({
                source: snapshot.directory,
                temporary,
                environment: consumerEnvironment(fixture, cache, []),
                commands,
                scenarios,
              });
            }
            await exerciseCIHosting(
              fixture,
              snapshot?.directory ?? source,
              consumerEnvironment(fixture, cache, []),
              commands,
              scenarios,
            );
          },
        );
        report.phase = "profiles";
        recorder.save();
        await executeConsumerProfiles(
          profiles,
          cancellation.signal,
          async (profile, index) => {
            cancellation.checkpoint();
            const status = report.profiles[index];
            if (!status) throw new Error("Missing consumer profile");
            const temporary = join(options.fixture?.directory ?? installed.temporary, "profiles", profile.id);
            mkdirSync(temporary, { recursive: true });
            await exerciseConsumerProfile(
              { ...installed, temporary },
              installed.temporary,
              {
                ...profile,
                ...(options.case ? { case: options.case } : {}),
                ...(options.scenarios ? { scenarios: options.scenarios } : {}),
                ...(options.standalone ? { standalone: options.standalone } : {}),
                ...(options.fixture ? { phase: options.fixture.phase } : {}),
              },
              cache,
              join(output, profile.id),
              cancellation,
              scope.owner,
              status,
              recorder,
            );
          },
          (error, index) => {
            const status = report.profiles[index];
            if (!status) throw new Error("Missing consumer profile");
            status.status = cancellation.cancelled ? "cancelled" : "failed";
            status.error = describeError(error);
            recorder.save();
          },
        );
      },
      {
        signal: cancellation.signal,
        scope,
        onTiming: (phase, duration) => {
          if (process.env.WORKBENCH_PROFILE_PACKAGE_VERIFY === "1") timing(phase, duration);
        },
        qualification: options.projectPinOnly || options.profilesOnly ? "installation" : "full",
        ...(options.profilesOnly && options.fixture?.phase !== "check" ? { starterLanguages: languages } : {}),
        onCleanupIssue: (error) => {
          report.cleanupErrors.push(describeError(error));
          recorder.save();
        },
      },
    );
    const suites = [{ id: "installations", ...report.installations }, ...report.profiles];
    const failures = suites.filter((suite) => suite.status !== "passed");
    if (failures.length) {
      for (const suite of failures)
        if (suite.error) writeDiagnosticText(`Consumer integration (${suite.id}): ${suite.error}`);
      throw new Error(`Consumer integration failed: ${failures.map(({ id }) => id).join(", ")}`);
    }
    if (rebuilt && candidate) {
      try {
        candidate.save(artifacts, report.artifactSha256);
      } catch (error) {
        writeDiagnosticText("Could not cache the consumer package: " + describeError(error));
      }
    }
    report.success = true;
    report.status = "passed";
  } catch (error) {
    primary = error;
    report.error = describeError(error);
    report.status = cancellation.cancelled ? "cancelled" : "failed";
  } finally {
    report.phase = "cleanup";
    try {
      if (scratch) {
        scratch.owner.assertIdle();
        retainConsumerDiagnostics(scratch.directory, output);
      }
    } catch (error) {
      report.cleanupErrors.push(describeError(error));
    }
    try {
      scratch?.release();
    } catch (error) {
      report.cleanupErrors.push(describeError(error));
    }
    cancellation.close();
    if (report.cleanupErrors.length) {
      report.success = false;
      if (report.status !== "cancelled") report.status = "failed";
    }
    report.finished = new Date().toISOString();
    report.phase = "complete";
    try {
      recorder.save();
    } catch (error) {
      report.cleanupErrors.push(describeError(error));
    }
    if (!report.success && existsSync(join(output, "check-logs")))
      writeDiagnosticText(`Retained consumer check logs: ${join(output, "check-logs")}`);
    console.log(`Consumer integration results: ${join(output, "results.json")}`);
  }
  for (const message of report.cleanupErrors) writeDiagnosticText("Consumer cleanup: " + message);
  if (primary || report.cleanupErrors.length)
    throw new AggregateError(
      [...(primary ? [primary] : []), ...report.cleanupErrors.map((error) => new Error(error))],
      report.error || "Consumer integration finalization failed",
      { cause: primary },
    );
}
