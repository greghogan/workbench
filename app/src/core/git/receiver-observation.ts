import { captureOwnedChild, processCancellation } from "../runtime/owned-child.mjs";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";

const observationLimit = 8 * 1024 * 1024;

export type ReceiverObservation =
  | { state: "available"; refs: string }
  | { state: "unavailable"; reason: "timeout" | "size-limit" | "authentication" | "transport" };

const receiverArgs = (root: string, endpoint: string) => ["-C", root, "ls-remote", "--refs", "--", endpoint];
const receiverEnv = () => ({ ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_NO_LAZY_FETCH: "1" });
const authenticationFailed = (stderr: string) =>
  /authentication failed|permission denied|could not read username/i.test(stderr);

function observe(root: string, endpoint: string): ReceiverObservation {
  if (!endpoint) return { state: "unavailable", reason: "transport" };
  const remote = spawnSync("git", receiverArgs(root, endpoint), {
    encoding: "utf8",
    timeout: 10_000,
    maxBuffer: observationLimit,
    env: receiverEnv(),
  });
  if (!remote.error && remote.status === 0) return { state: "available", refs: remote.stdout };
  const code = (remote.error as NodeJS.ErrnoException | undefined)?.code;
  const reason =
    code === "ETIMEDOUT"
      ? "timeout"
      : code === "ENOBUFS"
        ? "size-limit"
        : authenticationFailed(remote.stderr)
          ? "authentication"
          : "transport";
  return { state: "unavailable", reason };
}

function observationPath(endpoint: string): string | undefined {
  const scratch = process.env.WORKBENCH_PUSH_OBSERVATIONS;
  return scratch ? join(scratch, createHash("sha256").update(endpoint).digest("hex")) : undefined;
}

function readObservation(cached: string | undefined): ReceiverObservation | undefined {
  if (!cached || !existsSync(cached)) return undefined;
  const contents = readBoundedFile(cached, observationLimit + 128, "receiver refs").toString();
  const prefix = "available\n";
  if (contents.startsWith(prefix)) return { state: "available", refs: contents.slice(prefix.length) };
  const reason = contents.trim();
  if (reason === "timeout" || reason === "size-limit" || reason === "authentication" || reason === "transport")
    return { state: "unavailable", reason };
  return undefined;
}

function saveObservation(cached: string | undefined, result: ReceiverObservation): ReceiverObservation {
  if (cached)
    writeAtomic(cached, result.state === "available" ? "available\n" + result.refs : result.reason + "\n", 0o600);
  return result;
}

/** Share one bounded receiver observation within a push. */
export async function observeReceiverOwned(root: string, endpoint: string): Promise<ReceiverObservation> {
  if (!endpoint) return { state: "unavailable", reason: "transport" };
  const path = observationPath(endpoint);
  const retained = readObservation(path);
  if (retained) return retained;
  const deadline = AbortSignal.timeout(10_000);
  const cancellation = processCancellation();
  try {
    const remote = await captureOwnedChild(
      "git",
      receiverArgs(root, endpoint),
      {
        cwd: root,
        env: receiverEnv(),
        signal: AbortSignal.any([deadline, cancellation.signal]),
        stopDescendantsOnExit: true,
      },
      observationLimit,
    );
    cancellation.signal.throwIfAborted();
    if (deadline.aborted) return saveObservation(path, { state: "unavailable", reason: "timeout" });
    if (!remote.error && remote.status === 0) return saveObservation(path, { state: "available", refs: remote.stdout });
    return saveObservation(path, {
      state: "unavailable",
      reason: remote.error?.message.startsWith("Captured command output exceeds ")
        ? "size-limit"
        : authenticationFailed(remote.stderr)
          ? "authentication"
          : "transport",
    });
  } finally {
    cancellation.close();
  }
}

export function advertisedReceiverRefs(root: string, endpoint: string): string {
  const path = observationPath(endpoint);
  const result = readObservation(path) ?? saveObservation(path, observe(root, endpoint));
  return result.state === "available" ? result.refs : "";
}
