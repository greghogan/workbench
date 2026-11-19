import { pushUpdatesByteLimit, writePushPlan } from "../git/push-plan.js";
import {
  checkProvisionalUpdates,
  classifyPushUpdates,
  retainTemporaryPushObservations,
} from "../git/push-preflight.js";
import { formatPushUpdate, pushUpdates } from "../git/push-updates.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";

// The published variants predate the explicit Workbench push protocol marker.
const legacyProjectHooks = new Set([
  "06f399e3bdeef797af363849e4f79704bd0cc48dc7dde939eb43c5eb3b07ae26",
  "39dd2fac7cba2a0e30d7ec881eb273a7ad25596132ee9c0bb1460ac4505367e1",
  "a4851c9e6e4181ea9e8f007fa20e73bebc5546a45d3118a0fe8d2aa8c6175b90",
]);

function projectHookProtocol(hook: string): "batch" | "legacy" | "custom" {
  const limit = 64 * 1024;
  const file = statSync(hook, { throwIfNoEntry: false });
  if (!file?.isFile() || file.size > limit) return "custom";
  const bytes = readBoundedFile(hook, limit, "pre-push hook");
  if (bytes.toString().split(/\r?\n/, 2)[1] === "# Workbench project push gate") return "batch";
  return legacyProjectHooks.has(createHash("sha256").update(bytes).digest("hex")) ? "legacy" : "custom";
}

// This copied guard also runs in planning-only and archive-only checkouts.
try {
  const [root, remoteName, remote, input, output, hookOutput, prior, protocolOutput, planOutput] =
    process.argv.slice(2);
  if (!root || !remoteName || !remote || !input || !output) throw new Error("Invalid push guard invocation");
  const updates = pushUpdates(readBoundedFile(input, pushUpdatesByteLimit, "push updates").toString());
  const managedChecked = !hookOutput && process.env.WORKBENCH_PUSH_ARCHIVE_CHECKED === "1";
  const { projectUpdates, hookUpdates, temporaryUpdates } = classifyPushUpdates(
    root,
    updates,
    remoteName,
    remote,
    managedChecked,
  );
  checkProvisionalUpdates(root, projectUpdates);
  retainTemporaryPushObservations(root, remote, temporaryUpdates);
  writeAtomic(output, projectUpdates.map(formatPushUpdate).join(""), 0o600);
  if (planOutput)
    writePushPlan(planOutput, {
      repository: root,
      remote: remoteName,
      endpoint: remote,
      projectUpdates,
      publicationChecked: false,
    });
  if (hookOutput) writeAtomic(hookOutput, hookUpdates.map(formatPushUpdate).join(""), 0o600);
  if (prior && protocolOutput) writeAtomic(protocolOutput, projectHookProtocol(prior), 0o600);
} catch (error) {
  diagnostic(LogLevel.Error, DiagnosticOperation.Command, DiagnosticOutcome.Failed, { command: "push" }, error);
  process.exitCode = 1;
}
