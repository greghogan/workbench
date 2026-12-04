import { checkUpdateRecords } from "./update-records.js";
import { join } from "node:path";
import { inspectConfiguration } from "../configuration/config-command.js";
import { defaultReviewPolicy } from "../configuration/config-schema.js";
import { refreshReleasedHooks } from "../projects/projects.js";
import { ensureLocalIgnore } from "../execution/environments/environments.js";
import { distributionRoot } from "../projects/project-context.js";
import { formatFiles } from "../records/formatting.js";
import { synchronize } from "../records/sync.js";
import { validate } from "../records/validation.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { captureOwnedChild, withProcessCancellation } from "../runtime/owned-child.mjs";
import { skillCatalog, skillIdentities } from "../skills/skill-catalog.js";
import { validateAgentReviewState } from "../review/agent-review.js";
import { DocumentReviewStore } from "../review/document-reviews.js";
import { validateDocumentReviewState } from "../review/review-service.js";
import { readTaskQueue } from "../tasks/task-queue.js";
import { readTaskDecisions } from "../tasks/task-decisions.js";
import { toolSpecification } from "../toolchains/tool-pin.js";
import { archiveInstallationEnvironment } from "./distribution-identity.js";
import { readToolPin } from "./launcher-identity.js";

/** The isolated checkout supplies proposed project inputs; the real checkout supplies local state. */
export function preflightUpdateState(root: string): void {
  try {
    validateAgentReviewState(root);
    readTaskQueue(root);
    readTaskDecisions(root);
    validateDocumentReviewState(root);
    new DocumentReviewStore(root).validateStoredReviews();
  } catch (cause) {
    throw new Error(
      "The target release cannot read this checkout's local review or task state. " +
        "The executable pin is unchanged. Preserve the reported state file and resolve it before retrying the update; " +
        "do not discard human approvals or reinterpret old agent attestations.",
      { cause },
    );
  }
}

/** Ask the previous release for its actual defaults rather than assuming the invoking release shares them. */
async function showReviewPolicyChanges(root: string, checkout: string, previous: string | undefined): Promise<void> {
  const configuration = inspectConfiguration(root, "project");
  if (configuration.kind !== "table") throw new Error("Expected the project configuration overview");
  const pin = readToolPin(checkout);
  const changes: string[] = [];
  await withProcessCancellation(async (signal) => {
    for (const key of Object.keys(defaultReviewPolicy) as (keyof typeof defaultReviewPolicy)[]) {
      const option = `review.${key}`;
      const target = configuration.values.get(option);
      const next = String(typeof target?.value === "boolean" ? target.value : defaultReviewPolicy[key]);
      if (target?.scope === "project") {
        changes.push(`${option}: ${next} (project setting)`);
        continue;
      }
      let prior: string | undefined;
      if (previous && pin) {
        const result = await captureOwnedChild(
          process.execPath,
          [join(previous, "bin/workbench.mjs"), "config", "get", option, "--scope", "project"],
          {
            cwd: checkout,
            env: {
              ...process.env,
              [archiveInstallationEnvironment]: undefined,
              WORKBENCH_DISTRIBUTION_ROOT: previous,
              WORKBENCH_EXECUTING_SPEC: toolSpecification(pin),
              WORKBENCH_PROJECT_ROOT: checkout,
              WORKBENCH_EPHEMERAL_CHECKOUT: undefined,
              WORKBENCH_LOCAL_CONFIG_ROOT: undefined,
            },
            signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
          },
          4096,
        );
        signal.throwIfAborted();
        const value = result.stdout.trim();
        if (result.status === 0 && !result.error && (value === "true" || value === "false")) prior = value;
      }
      if (prior !== next)
        changes.push(`${option}: ${prior ?? "previous value unavailable"} → ${next} (release default)`);
    }
  });
  if (changes.length) console.log("Review policy\n" + changes.join("\n"));
}

/** Run only in the updater's isolated checkout, using the target revision. */
export async function prepareUpdate(root: string): Promise<void> {
  const stateRoot = process.env.WORKBENCH_LOCAL_CONFIG_ROOT;
  if (!stateRoot) throw new Error("Update preparation requires the original checkout for local-state validation");
  checkUpdateRecords(stateRoot);
  preflightUpdateState(stateRoot);
  const previous = process.env.WORKBENCH_UPDATE_PREVIOUS_DISTRIBUTION;
  await showReviewPolicyChanges(root, stateRoot, previous);
  refreshReleasedHooks(root, previous, distributionRoot(root));
  ensureLocalIgnore(root);
  await formatFiles(root, undefined, { all: true, write: true });
  synchronize(root, false);
  writeAtomic(
    join(root, "workbench/.skill-catalog.json"),
    JSON.stringify(skillIdentities(skillCatalog(distributionRoot(root)))),
  );
  await validate(root);
  console.log("Update preparation validated.");
}
