import { readPushPlan } from "../../git/push-plan.js";
import { verifyCIImages } from "../ci/ci-images.js";
import { checkStagedPolicies } from "../../review/commit-policies.js";
import { resolve } from "node:path";
import {
  withCheckReport,
  writeCheckReport,
  measureCheckPhase,
  type CheckPhase,
  type CheckPhaseObserver,
  type CheckRunResult,
} from "./check-report.js";
import { readChecks } from "./check-configuration.js";
import { inspectChecks, listChecks, runChecks, type CheckInspectionOptions } from "./checks.js";
import { validate } from "../../records/validation.js";
import { releaseAfterFailure } from "../../storage/cache-lock.js";
import { safeOutput } from "../../diagnostics/terminal-output.js";
import { CheckNetwork } from "./check-network.mjs";
import { commitGateResultEnvironment, provisionalCommitRequested } from "../../git/commit-history.js";
import { classifyPushUpdates } from "../../git/push-preflight.js";
import { checkPushPublication } from "../../git/push-publication.js";
import { pushUpdates } from "../../git/push-updates.js";
import { currentExecutionEnvironment } from "../environments/execution-context.js";
import { writeNew } from "../../runtime/file-publication.mjs";

export interface GateOptions extends CheckInspectionOptions {
  list?: boolean;
  connectivityUrl?: string;
  remote?: string;
}

interface GateEvidence {
  report?: (result: CheckRunResult) => void;
  fingerprint?: (key: string) => void;
}

const gateHeadings = {
  check: undefined,
  "pre-commit": "Pre-commit checks",
  "pre-push": "Online pre-push checks",
};

const connectivityUrl = "https://api.osv.dev/";
const connectedOperations = new Set([
  "setup",
  "acquire",
  "dependency-lock",
  "advisory",
  "clean",
  "distclean",
  "release",
  "release-verify",
  "compatibility-setup",
  "compatibility-test",
  "integration",
]);
const unavailableCodes = new Set([
  "ENETDOWN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function probeUrl(url: string): URL {
  const parsed = new URL(url);
  if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password)
    throw new Error("connectivity URL must use HTTP or HTTPS without credentials");
  return parsed;
}

/** A response establishes connectivity, including HTTP errors; it does not establish check success. */
export async function onlineReachable(url: string = connectivityUrl): Promise<boolean> {
  const parsed = probeUrl(url);
  try {
    const response = await fetch(parsed, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(5000) });
    await response.body?.cancel();
    return true;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const cause: unknown = error.cause;
    const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
    if (error.name !== "TimeoutError" && !unavailableCodes.has(code)) throw error;
    console.log(
      `Online checks skipped: connectivity to ${parsed.origin} could not be established (${code || error.name}).`,
    );
    return false;
  }
}

async function executeGate(
  root: string,
  mode: "check" | "pre-commit" | "pre-push",
  options: GateOptions,
  recordReport?: (report: CheckRunResult) => void,
  observe?: CheckPhaseObserver,
  fingerprint?: GateEvidence["fingerprint"],
): Promise<void> {
  if (mode !== "check" && options.extended) throw new Error("--extended applies only to check");
  if (mode !== "check" && (options.role?.length || options.excludeRole?.length))
    throw new Error(
      "role selection applies only to check; commit and push gates require their complete configured checks",
    );
  if (options.maxWorkers !== undefined && options.checkName === undefined)
    throw new Error("--max-workers requires --check");
  if (options.measure && options.list) throw new Error("--measure requires execution");
  const named =
    options.checkName === undefined ? undefined : readChecks(root).find(({ name }) => name === options.checkName);
  const focused =
    (options.role?.length ?? 0) > 0 || (options.excludeRole?.length ?? 0) > 0 || options.checkName !== undefined;
  const prepared = options.offline ?? currentExecutionEnvironment().WORKBENCH_OFFLINE === "1";
  const combined = mode === "check" && !focused && !prepared && options.stage === undefined;
  const publicationStage = mode === "pre-push" || options.stage === "pre-push";
  const linuxOffline =
    process.platform === "linux" &&
    !publicationStage &&
    options.network !== CheckNetwork.Online &&
    !options.extended &&
    !named?.online &&
    !(named && connectedOperations.has(named.role)) &&
    !options.role?.some((role) => connectedOperations.has(role));
  const offline = prepared || linuxOffline;
  if (offline) {
    if (publicationStage || options.network === CheckNetwork.Online)
      throw new Error("Required online checks need a connected environment");
    if (process.platform === "win32") throw new Error("Offline check execution is unavailable on Windows");
    if (
      mode === "pre-commit" &&
      inspectChecks(root, { ...options, network: CheckNetwork.All }).selected.some((check) => check.online)
    )
      throw new Error("The configured commit gate requires online checks. Run it in a connected environment");
    options = { ...options, offline: true, network: CheckNetwork.Offline };
  }
  const online = {
    ...options,
    offline: false,
    network: CheckNetwork.Online,
    stage: "pre-push",
    cache: false,
    afterCommit: combined,
  };
  if (options.connectivityUrl !== undefined) {
    if (!combined) throw new Error("--connectivity-url applies only to the combined check gate");
    probeUrl(options.connectivityUrl);
  }
  const stagedCommit = !options.list && mode === "pre-commit" ? process.env.WORKBENCH_REVIEW_TREE : undefined;
  if (stagedCommit) {
    const owner = process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? root;
    checkStagedPolicies(owner, stagedCommit, provisionalCommitRequested(stagedCommit));
  }
  if (!options.list && mode === "pre-push" && process.env.WORKBENCH_PUSH_TIP) {
    const tip = process.env.WORKBENCH_PUSH_TIP;
    const previous = process.env.WORKBENCH_PUSH_REMOTE;
    if (!previous) throw new Error("Push review requires the remote revision");
    const repository = process.env.WORKBENCH_LOCAL_CONFIG_ROOT ?? root;
    const remote = process.env.WORKBENCH_PUSH_REMOTE_NAME ?? options.remote ?? "";
    const endpoint = process.env.WORKBENCH_PUSH_REMOTE_URL ?? remote;
    const ref = process.env.WORKBENCH_PUSH_REMOTE_REF ?? "HEAD";
    const localRef = process.env.WORKBENCH_PUSH_LOCAL_REF ?? "HEAD";
    const object = process.env.WORKBENCH_PUSH_LOCAL_OBJECT ?? tip;
    const planPath = process.env.WORKBENCH_PUSH_PLAN;
    if (planPath) {
      const plan = readPushPlan(planPath, repository, endpoint, remote);
      if (
        !plan.publicationChecked ||
        !plan.projectUpdates.some(
          (update) =>
            update.localRef === localRef &&
            update.tip === object &&
            update.remoteRef === ref &&
            update.previous === previous,
        )
      )
        throw new Error("The outgoing ref has no matching completed push preflight");
    } else if (process.env.WORKBENCH_PUSH_POLICY_CHECKED !== "1") {
      const update = pushUpdates(`${localRef} ${tip} ${ref} ${previous}`);
      const ordinary =
        process.env.WORKBENCH_PUSH_PREFLIGHT === "1"
          ? update
          : classifyPushUpdates(
              repository,
              update,
              remote,
              endpoint,
              process.env.WORKBENCH_PUSH_ARCHIVE_CHECKED === "1",
            ).projectUpdates;
      if (!ordinary.length) return;
      await checkPushPublication(repository, ordinary, endpoint, process.env.WORKBENCH_PUSH_PREFLIGHT === "1");
    }
  }
  const selected = publicationStage ? online : options;
  if (options.list) {
    if (combined && options.json) {
      console.log(
        JSON.stringify({ preCommit: inspectChecks(root, options), prePush: inspectChecks(root, online) }, null, 2),
      );
    } else if (combined) {
      listChecks(root, selected, gateHeadings["pre-commit"]);
      console.log();
      listChecks(root, online, gateHeadings["pre-push"]);
    } else {
      listChecks(root, selected, gateHeadings[mode]);
    }
    return;
  }
  const validateGate = focused ? undefined : () => validate(root, observe);
  if (mode !== "pre-push") {
    const receipt = stagedCommit && process.env[commitGateResultEnvironment];
    let fresh = 0,
      reused = 0;
    const observeRun = receipt
      ? (report: CheckRunResult) => {
          if (report.reused) reused += report.checks.length;
          else fresh += report.checks.length;
          recordReport?.(report);
        }
      : recordReport;
    await runChecks(root, selected, validateGate, observeRun, observe, stagedCommit !== undefined, fingerprint);
    if (receipt) writeNew(receipt, `${stagedCommit}\n${String(fresh)}\n${String(reused)}\n`, 0o600);
  }
  if (mode !== "pre-push" && !combined) return;
  const validatePush = async () => {
    await validateGate?.();
    await verifyCIImages(
      root,
      options.remote ?? process.env.WORKBENCH_PUSH_REMOTE_NAME,
      process.env.WORKBENCH_PUSH_REMOTE_URL,
    );
  };
  if (!inspectChecks(root, online).selected.length) {
    if (mode === "pre-push")
      await measureCheckPhase("Validation and prepared image availability", validatePush, observe);
    console.log(
      combined && options.extended ? "No additional online checks." : "No online pre-push checks are configured.",
    );
    return;
  }
  if (combined && !(await onlineReachable(options.connectivityUrl))) return;
  await runChecks(root, online, mode === "pre-push" ? validatePush : validateGate, recordReport, observe);
}

export async function runGate(
  root: string,
  mode: "check" | "pre-commit" | "pre-push",
  options: GateOptions,
  evidence?: GateEvidence,
): Promise<void> {
  if (!options.report) return executeGate(root, mode, options, evidence?.report, undefined, evidence?.fingerprint);
  if (options.list) throw new Error("--report requires execution; --json describes the plan");
  return withCheckReport(resolve(root, options.report), async (path) => {
    const runs: CheckRunResult[] = [];
    const phases: CheckPhase[] = [];
    const startTime = performance.now();
    const started = new Date().toISOString();
    let success = false;
    let error: string | undefined;
    const save = () => {
      // Reused results carry timestamps from an earlier invocation.
      let first = Infinity,
        last = -Infinity;
      for (const run of runs)
        if (!run.reused)
          for (const check of run.checks) {
            if (check.started && check.finished) {
              first = Math.min(first, Date.parse(check.started));
              last = Math.max(last, Date.parse(check.finished));
            }
          }
      writeCheckReport(path, {
        version: 1,
        kind: "workbench-check-report",
        success,
        started,
        finished: new Date().toISOString(),
        durationMs: performance.now() - startTime,
        checksElapsedMs: Math.max(0, last - first),
        phases,
        ...(error === undefined ? {} : { error }),
        runs,
      });
    };
    try {
      await executeGate(
        root,
        mode,
        options,
        (run) => {
          // Walk actual dependency releases, including setup overlaps, from the final group.
          if (!run.reused && run.lastFinishedGroup !== undefined) {
            const chain = new Set<number>();
            let group: number | undefined = run.lastFinishedGroup;
            while (group !== undefined && !chain.has(group)) {
              chain.add(group);
              group = run.groups[group]?.admission?.predecessor?.group;
            }
            run.completionChain = [...chain].reverse();
          }
          runs.push(run);
          evidence?.report?.(run);
        },
        (phase) => {
          phases.push(phase);
        },
        evidence?.fingerprint,
      );
      success = true;
    } catch (failure) {
      error = safeOutput(failure instanceof Error ? failure.message : String(failure)).slice(0, 8192);
      releaseAfterFailure(save, failure, "Check gate and report publication both failed");
    }
    save();
  });
}
