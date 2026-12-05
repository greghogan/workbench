import { publishCoverageGap } from "../../../../scripts/coverage-evidence.mts";
import { prepareBrowserProjects, sharedBrowserFixture } from "./project-fixture.mts";
import { BrowserEvidenceRun } from "../../../src/core/storage/browser-evidence.ts";
import { ciCoverageOutput } from "../../../src/core/execution/ci/support/ci-reports.mjs";
import { recordBrowserCoverage } from "../../../../scripts/browser-coverage.mts";
import { cpuBudget, cpuEnvironment } from "../../../src/core/execution/checks/cpu-budget.mjs";
import { workQueue } from "../../../src/core/execution/checks/work-admission.mjs";

import { createOwnedScratch } from "../../../src/core/runtime/owned-scratch.mjs";
import { runOwnedChild, processCancellation } from "../../../src/core/runtime/owned-child.mjs";
import { processFailure } from "../../../src/core/runtime/process-outcome.mjs";
import { describeError, settleCleanup, combineFailures } from "../../../src/core/diagnostics/diagnostic-errors.mjs";
import { BrowserScenario, webBrowserScenarios } from "./web-browser-scenarios.mjs";
import { captureBrowserService } from "./service-output.mts";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, mkdirSync, readFileSync, writeFileSync, existsSync, realpathSync, copyFileSync } from "node:fs";
import { basename, delimiter, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import assert from "node:assert/strict";

const startupScenario = "Browser startup and project dashboard";

/** Browser evidence uses disposable projects; it never approves or edits the developer's checkout. */
export async function runBrowserIntegration(repo: string, script: string): Promise<void> {
  const node = process.execPath;
  const { values } = parseArgs({
    options: {
      browser: { type: "string" },
      output: { type: "string" },
      scenario: { type: "string" },
      fixture: { type: "string" },
      "keep-fixtures": { type: "boolean" },
    },
  });
  const executable = process.platform === "win32" ? "chrome-headless-shell.exe" : "chrome-headless-shell";
  const browserPath = values.browser
    ? resolve(values.browser)
    : (process.env.PATH ?? "")
        .split(delimiter)
        .filter(Boolean)
        .map((directory) => join(directory, executable))
        .find((path) => existsSync(path));
  if (!browserPath)
    throw new Error("Headless Shell is missing: run workbench tools install, then workbench check --role browser");
  const evidenceRun = values.output
    ? undefined
    : new BrowserEvidenceRun(process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? repo);
  const requestedDirectory = values.output ? resolve(values.output) : evidenceRun?.directory;
  if (!requestedDirectory) throw new Error("Browser evidence directory is missing");
  if (values.output) mkdirSync(requestedDirectory);
  // Windows temporary paths may use an 8.3 alias; CLI preparation and the server must share one identity.
  const directory = realpathSync.native(requestedDirectory);
  console.log(`Browser verification artifacts: ${directory}`);
  if (!values.scenario) {
    const focus = process.env.WORKBENCH_CI_BROWSER_FOCUS;
    if (focus && focus !== "startup") throw new Error("Unknown browser diagnostic focus");
    const configuredScenarios = focus ? [startupScenario] : Object.values(BrowserScenario);
    const ciEvidence = ciCoverageOutput(repo);
    const results: unknown[] = [];
    const scenarios = configuredScenarios.map((scenario, index) => ({
      name: scenario,
      index,
      script,
      args: ["--scenario", scenario],
      output: join(directory, `session-${String(index)}`),
    }));
    if (!focus)
      scenarios.push({
        name: "Screen-reader browser rehearsal",
        index: scenarios.length,
        script: join(repo, "scripts/check-screen-reader.mjs"),
        args: ["--browser-only"],
        output: join(directory, `session-${String(scenarios.length)}`),
      });
    const cancellation = processCancellation();
    const browserScenarios = scenarios.filter(({ name }) => name !== BrowserScenario.Performance);
    const performanceScenario = scenarios.find(({ name }) => name === BrowserScenario.Performance);
    const cpus = cpuBudget();
    // Each scenario runs a browser and a Workbench service in an independent fixture.
    const capacity = Math.max(
      1,
      Math.min(browserScenarios.length, Math.floor(cpus / 2), Math.floor(process.availableMemory() / (2 * 1024 ** 3))),
    );
    const env = { ...process.env, ...cpuEnvironment(Math.floor(cpus / capacity)) };
    let template: ReturnType<typeof createOwnedScratch> | undefined;
    let drained = true;
    let failure: unknown;
    const runScenario = async (
      { index, name, script, args, output }: (typeof scenarios)[number],
      environment: NodeJS.ProcessEnv,
    ) => {
      try {
        const outcome = await runOwnedChild(
          node,
          [
            script,
            "--browser",
            browserPath,
            "--output",
            output,
            ...args,
            ...(template && args.includes("--scenario") && sharedBrowserFixture(name)
              ? ["--fixture", template.directory]
              : []),
            ...(values["keep-fixtures"] ? ["--keep-fixtures"] : []),
          ],
          {
            cwd: repo,
            env: environment,
            ...(evidenceRun ? { owner: evidenceRun.owner } : {}),
            signal: cancellation.signal,
            inheritOutput: true,
            stopDescendantsOnExit: true,
          },
        ).catch((error: unknown) => {
          drained = false;
          throw error;
        });
        drained &&= !outcome.descendantsActive;
        const failure = processFailure(`Browser scenario ${name}; artifacts: ${output}`, outcome);
        if (failure) throw failure;
      } finally {
        // CI collects coverage/, not OS temporary directories. Retain compact evidence, never fixture caches.
        if (!values.output && (ciEvidence || process.env.CI || process.env.WORKBENCH_CI_TARGET) && existsSync(output)) {
          const retained = join(ciEvidence ?? join(repo, "coverage"), "browser", basename(directory), basename(output));
          mkdirSync(retained, { recursive: true });
          for (const file of readdirSync(output, { withFileTypes: true }))
            if (file.isFile() && /\.(?:png|html|txt|json|log)$/.test(file.name))
              copyFileSync(join(output, file.name), join(retained, file.name));
        }
      }
      results[index] = JSON.parse(readFileSync(join(output, "result.json"), "utf8")) as unknown;
    };
    try {
      if (configuredScenarios.filter(sharedBrowserFixture).length > 1) {
        const started = performance.now();
        template = createOwnedScratch(tmpdir(), "workbench-browser-template");
        prepareBrowserProjects(repo, template.directory);
        console.log(`Prepared shared browser fixtures in ${((performance.now() - started) / 1000).toFixed(2)}s.`);
      }
      await workQueue(browserScenarios, { capacity, signal: cancellation.signal }, (scenario) =>
        runScenario(scenario, env),
      );
      // Measure document navigation with the other browser scenarios drained.
      if (performanceScenario) await runScenario(performanceScenario, { ...process.env, NODE_V8_COVERAGE: undefined });
    } catch (error) {
      failure = error;
    } finally {
      await settleCleanup(
        [
          () => {
            cancellation.close();
          },
          () => {
            if (drained) template?.release();
          },
        ],
        failure,
        async (errors) => {
          const finalErrors = [...errors];
          let completionFailure: Error | undefined;
          try {
            if (evidenceRun && drained) await evidenceRun.finish(finalErrors);
          } catch (error) {
            completionFailure =
              error instanceof Error ? error : new Error("Browser evidence completion failed", { cause: error });
            finalErrors.push(error);
          }
          writeFileSync(
            join(directory, "result.json"),
            JSON.stringify(
              {
                passed: finalErrors.length === 0,
                results: Object.values(results),
                ...(finalErrors.length ? { error: finalErrors.map(describeError).join("\n") } : {}),
              },
              null,
              2,
            ),
          );
          if (completionFailure !== undefined) throw completionFailure;
        },
      );
    }
    console.log("Browser workflows passed. Artifacts: " + directory);
    return;
  }
  if (
    values.scenario !== startupScenario &&
    !Object.values(BrowserScenario).some((scenario) => scenario === values.scenario)
  )
    throw new Error("Unknown browser scenario");

  const scratch = createOwnedScratch(tmpdir(), "workbench-browser");
  const workspace = scratch.directory;
  let primary: unknown;
  let serviceOutput: ReturnType<typeof captureBrowserService> | undefined;
  try {
    const setupStarted = performance.now();
    const { root, provider, commit, adr, staged, env, git, workbench, fixture } = prepareBrowserProjects(
      repo,
      workspace,
      values.scenario,
      values.fixture,
    );
    if (values.scenario === BrowserScenario.Sources) {
      const request = { source: provider, commit, collection: ".", visibility: "public" };
      const invoke = (operation: string, expected?: string) => {
        const result = spawnSync(node, [join(repo, "bundle/main.cjs"), "web-collection", operation], {
          cwd: root,
          env,
          input: JSON.stringify({ request, ...(expected ? { expected } : {}) }),
          encoding: "utf8",
        });
        assert.equal(result.status, 0, result.stderr);
        return result.stdout;
      };
      const proposal: unknown = JSON.parse(invoke("preview"));
      assert(proposal && typeof proposal === "object" && "digest" in proposal && typeof proposal.digest === "string");
      invoke("apply", proposal.digest);
    }
    if (values.scenario === BrowserScenario.Compatibility) {
      const command = (where: string, args: string[]) => {
        const result = spawnSync(node, [join(repo, "bundle/main.cjs"), ...args], {
          cwd: where,
          env: { ...env, WORKBENCH_PROJECT_ROOT: where },
          encoding: "utf8",
        });
        assert.equal(result.status, 0, result.stdout + result.stderr);
        return result.stdout;
      };
      const localSource = join(workspace, "host-provider");
      fixture(localSource, "hostrules");
      writeFileSync(
        join(localSource, "workbench/decisions/ADR-00.md"),
        "---\nsummary: Host scheduler requirement.\nagent_instruction: Use the host scheduler for build commands.\n---\n\n# ADR-0: Host execution\n\nUse the host scheduler for build commands.\n",
      );
      const exported = join(workspace, "local-export");
      command(localSource, ["sync"]);
      command(localSource, [
        "collection",
        "export",
        exported,
        "--id",
        "hostrules",
        "--revision",
        "1",
        "--all",
        "--visibility",
        "public",
      ]);
      const checksum = createHash("sha256")
        .update(readFileSync(join(exported, "workbench/collection.toml")))
        .digest("hex");
      command(root, ["collection", "install", exported, "--scope", "local", "--sha256", checksum]);
      const local: unknown = JSON.parse(
        command(root, ["collection", "local", "review", "hostrules", "--scope", "local"]),
      );
      assert(local && typeof local === "object" && "digest" in local && typeof local.digest === "string");
      command(root, [
        "collection",
        "local",
        "approve",
        "hostrules",
        "--scope",
        "local",
        "--digest",
        local.digest,
        "--human-approved",
      ]);
      const status: unknown = JSON.parse(command(root, ["collection", "compatibility"]));
      assert(status && typeof status === "object" && "digest" in status && typeof status.digest === "string");
      const findings = join(directory, "findings.json");
      writeFileSync(
        findings,
        JSON.stringify([
          {
            summary: "Clarify scheduler wrapping",
            details: "The host requires scheduler admission; the project execution wording needs clarification.",
            records: ["demo:ADR-0", "hostrules:ADR-0"],
            proposed_resolution: "Permit the host scheduler to wrap project build commands.",
          },
        ]),
      );
      command(root, ["collection", "compatibility", "report", "--digest", status.digest, "--from", findings]);
    }
    const cancellation = processCancellation();
    const service = new AbortController();
    const captured = (serviceOutput = captureBrowserService(service));
    const setupMilliseconds = performance.now() - setupStarted;
    const startupStarted = performance.now();
    const closed = runOwnedChild(node, [script, "--fixture-service"], {
      cwd: root,
      env,
      owner: scratch.owner,
      signal: AbortSignal.any([cancellation.signal, service.signal]),
      stopDescendantsOnExit: true,
      output: captured.capture,
    });
    let browser: Browser | undefined, page: Page | undefined;
    const failures: unknown[] = [];
    let evidence: Record<string, unknown> | undefined;
    try {
      const { httpCredentials } = await Promise.race([
        captured.startup,
        closed.then((outcome) => {
          throw (
            processFailure("Fixture server", outcome) ?? new Error("Fixture server exited before sign-in was available")
          );
        }),
      ]);
      const origin = httpCredentials.origin;
      const opened = (browser = await chromium.launch({ executablePath: browserPath, headless: true }));
      const newContext = (options: BrowserContextOptions = {}) => opened.newContext({ ...options, httpCredentials });
      page = await (await newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
      const coverageRevision =
        values.scenario !== BrowserScenario.Performance && ciCoverageOutput(repo)
          ? (process.env.WORKBENCH_CI_COVERAGE_REVISION ??
            process.env.WORKBENCH_SOURCE_REVISION ??
            process.env.GITHUB_SHA)
          : undefined;
      if (coverageRevision) await page.coverage.startJSCoverage({ resetOnNavigation: false });
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("dialog", async (d) => {
        if (d.type() !== "beforeunload") errors.push(`Unexpected ${d.type()} dialog`);
        await d.accept();
      });
      assert.equal(
        (await page.goto(origin + "/projects"))?.status(),
        200,
        "Browser sign-in must open the projects page",
      );
      const destination = await page.getByRole("link", { name: "demo", exact: true }).getAttribute("href");
      assert(destination, "The registered project has a dashboard link");
      const base = new URL(destination, origin).href.replace(/\/$/, "");
      writeFileSync(join(directory, "url"), base);
      const startupMilliseconds = performance.now() - startupStarted;
      const interactionStarted = performance.now();
      if (values.scenario === startupScenario) await page.screenshot({ path: join(directory, "startup.png") });
      for (const scenario of webBrowserScenarios({
        distribution: repo,
        page,
        browserVersion: opened.version(),
        newContext,
        root,
        provider,
        commit,
        adr,
        staged,
        directory,
        base,
        git,
        workbench,
      }).filter((scenario) => scenario.name === values.scenario)) {
        try {
          await scenario.run();
          console.log(`Browser scenario passed: ${scenario.name}`);
        } catch (error) {
          throw new Error(`Browser scenario failed: ${scenario.name}`, { cause: error });
        }
      }
      assert.deepEqual(errors, []);
      if (coverageRevision) {
        try {
          await recordBrowserCoverage(
            repo,
            join(directory, "client-coverage.json"),
            values.scenario,
            coverageRevision,
            origin,
            page,
          );
        } catch (error) {
          publishCoverageGap(
            join(directory, "client-coverage.json"),
            values.scenario,
            coverageRevision,
            describeError(error),
          );
        }
      }
      evidence = {
        passed: true,
        base,
        root,
        browser: opened.version(),
        setupMilliseconds,
        startupMilliseconds,
        interactionMilliseconds: performance.now() - interactionStarted,
        node: process.versions.node,
        platform: process.platform,
        screenshots: readdirSync(directory).filter((name) => name.endsWith(".png")).length,
      };
    } catch (error) {
      failures.push(error);
      try {
        if (page) {
          writeFileSync(join(directory, "failure-page.html"), await page.content());
          await page.screenshot({ path: join(directory, "failure-page.png"), fullPage: true });
        }
      } catch (diagnostic) {
        failures.push(diagnostic);
      }
    } finally {
      try {
        if (browser) await browser.close();
      } catch (cleanup) {
        failures.push(cleanup);
        try {
          scratch.owner.markUncertain();
        } catch (ownership) {
          failures.push(ownership);
        }
      }
      service.abort();
      try {
        const outcome = await closed;
        if (outcome.error || outcome.descendantsActive)
          failures.push(outcome.error ?? new Error("Fixture descendants remain active"));
      } catch (cleanup) {
        failures.push(cleanup);
      }
      cancellation.close();
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, `Browser verification failed: ${String(failures[0])}`, { cause: failures[0] });
    if (!evidence) throw new Error("browser verification produced no evidence");
    writeFileSync(join(directory, "result.json"), JSON.stringify(evidence, null, 2));
    console.log("Browser workflows passed. Artifacts: " + directory);
  } catch (error) {
    primary = error;
  } finally {
    await settleCleanup(
      [
        () => {
          try {
            if (values["keep-fixtures"]) {
              scratch.owner.assertIdle();
              scratch.owner.release();
              console.log(`Retained browser fixtures: ${workspace}`);
            } else scratch.release();
          } catch (error) {
            try {
              evidenceRun?.owner.markUncertain();
            } catch (ownership) {
              throw combineFailures(error, ownership, "Fixture cleanup and evidence ownership failed");
            }
            throw error;
          }
        },
      ],
      primary,
      async (errors) => {
        const finalErrors = [...errors];
        let completionFailure: Error | undefined;
        try {
          await evidenceRun?.finish(finalErrors);
        } catch (error) {
          completionFailure =
            error instanceof Error ? error : new Error("Browser evidence completion failed", { cause: error });
          finalErrors.push(error);
        }
        if (finalErrors.length) {
          writeFileSync(
            join(directory, "failure.txt"),
            finalErrors.map(describeError).join("\n") + "\n" + (serviceOutput?.diagnostics() ?? ""),
          );
          writeFileSync(
            join(directory, "result.json"),
            JSON.stringify({ passed: false, errors: finalErrors.map(describeError) }, null, 2),
          );
        }
        if (completionFailure !== undefined) throw completionFailure;
      },
    );
  }
}
