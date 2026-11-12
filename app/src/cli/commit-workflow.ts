import { writeDiagnosticText } from "../core/diagnostics/diagnostics.mjs";
import { existsSync, mkdtempSync, readSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settleCleanup } from "../core/diagnostics/diagnostic-errors.mjs";
import { launchProcess } from "../core/distribution/launcher-runtime.js";
import {
  provisionalCommitRequested,
  provisionalEnvironment,
  commitGateResultEnvironment,
  provisionalMessage,
  provisionalTrailer,
} from "../core/git/commit-history.js";
import { checkCommit, commitMessageLimit, readCommitMessage } from "../core/git/commit.js";
import { stagedReviewTree } from "../core/git/git-snapshot.js";
import { checkAgentCommit } from "../core/review/agent-review.js";
import { checkReview } from "../core/review/review-check.js";
import { readBoundedFile } from "../core/runtime/file-reads.js";
import { InvalidInput } from "../core/runtime/input-errors.js";

function stdinMessage(): string {
  const buffer = Buffer.allocUnsafe(commitMessageLimit + 1);
  let length = 0;
  while (length < buffer.length) {
    const count = readSync(0, buffer, length, buffer.length - length, null);
    if (!count) return buffer.subarray(0, length).toString("utf8");
    length += count;
  }
  throw new InvalidInput("Commit text must be at most 1 MiB");
}

export async function createCommit(
  root: string,
  options: { message: string[]; file?: string; provisional?: boolean; amend?: boolean },
): Promise<void> {
  if ((!options.message.length && options.file === undefined) || (options.message.length && options.file !== undefined))
    throw new InvalidInput("Supply commit text using --message (repeatable) or --file; --file - reads standard input");
  const message =
    options.file === undefined
      ? options.message.join("\n\n")
      : options.file === "-"
        ? stdinMessage()
        : readBoundedFile(options.file, commitMessageLimit, "commit message").toString("utf8");
  if (!message.trim() || Buffer.byteLength(message) > commitMessageLimit)
    throw new InvalidInput("Commit text must be nonempty and at most 1 MiB");
  if (provisionalMessage(root, message))
    throw new InvalidInput(
      `Workbench manages the reserved ${provisionalTrailer} trailer; omit it from the supplied text`,
    );
  const tree = stagedReviewTree(root);
  const environment = { ...process.env };
  Reflect.deleteProperty(environment, provisionalEnvironment);
  if (options.provisional) environment[provisionalEnvironment] = tree;
  const directory = mkdtempSync(join(tmpdir(), "workbench-commit-"));
  const gateResult = join(directory, "gate-result");
  environment[commitGateResultEnvironment] = gateResult;
  let failure: unknown;
  try {
    const path = join(directory, "message");
    writeFileSync(path, message.trimEnd() + (options.provisional ? `\n\n${provisionalTrailer}: true\n` : "\n"), {
      mode: 0o600,
    });
    checkCommit(root, path);
    await launchProcess("git", ["-C", root, "commit", ...(options.amend ? ["--amend"] : []), "--file", path], {
      env: environment,
      cwd: root,
    });
    if (process.exitCode === 0) {
      const [verified, fresh, reused] = existsSync(gateResult)
        ? readBoundedFile(gateResult, 128, "commit gate result").toString("utf8").trimEnd().split("\n")
        : [];
      if (
        verified === tree &&
        fresh !== undefined &&
        reused !== undefined &&
        /^\d+$/.test(fresh) &&
        /^\d+$/.test(reused)
      )
        writeDiagnosticText(`Commit gate passed (${fresh} fresh, ${reused} reused).`);
      else
        writeDiagnosticText(
          "No Workbench commit gate result for this commit. Check that the hook is installed and run 'workbench pre-commit' to verify.",
        );
    }
  } catch (error) {
    failure = error;
  }
  await settleCleanup(
    [
      () => {
        rmSync(directory, { recursive: true, force: true });
      },
    ],
    failure,
  );
}

/** The message hook closes the gap between a provisional pre-commit and Git's final edited message. */
export function checkCommitReview(root: string, messagePath: string, tree: string, message?: string): void {
  const requested = provisionalCommitRequested(tree),
    marked = provisionalMessage(root, message ?? readCommitMessage(root, messagePath));
  if (requested !== marked)
    throw new InvalidInput(
      marked
        ? "Create provisional commits with 'workbench commit --provisional'"
        : `Provisional commit preparation requires the ${provisionalTrailer}: true trailer`,
    );
  if (!marked) checkReview(root, tree);
  checkAgentCommit(root, tree);
}
