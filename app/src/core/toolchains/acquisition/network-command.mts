import { retryNetwork, NetworkUnavailable, AcquisitionRejected, AcquisitionReason } from "./network-retry.mts";
import { ChildDrainUnconfirmed, runOwnedChild, processCancellation } from "../../runtime/owned-child.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import { DiagnosticCapture, redact, retainDiagnosticStream } from "../../diagnostics/diagnostic-text.mjs";
import { UserFacingError } from "../../diagnostics/diagnostic-errors.mjs";
import type { ProcessLock } from "../../storage/process-lock.js";

/** Interpretation of external command output is confined to this acquisition boundary. */
export function classifyAcquisitionOutput(text: string): AcquisitionReason {
  if (
    /HTTP(?:\/[\d.]+)?[ :]+(?:401|403)\b|denied:|unauthorized|authentication required|authentication failed/i.test(text)
  )
    return AcquisitionReason.Authentication;
  if (
    /manifest unknown|no such manifest|manifest_unknown|HTTP(?:\/[\d.]+)?[ :]+404\b|^ERROR: [\w.:-]+\/[\w./-]+:[\w.-]+: not found\r?$/im.test(
      text,
    )
  )
    return AcquisitionReason.Missing;
  if (/checksum mismatch|signature verification failed|hash sum mismatch/i.test(text))
    return AcquisitionReason.Integrity;
  if (
    /certificate (?:has expired|is invalid|verify failed)|certificate_verify_failed|self.signed certificate|SSL certificate problem/i.test(
      text,
    )
  )
    return AcquisitionReason.Certificate;
  if (/compiler error:/i.test(text)) return AcquisitionReason.Rejected;
  return /(?:(?:unexpected status|status code|server returned|response status)[^\r\n]{0,100}\b(?:408|429|500|502|503|504)\b|HTTP(?:\/[\d.]+)?(?: error)?[ :]+(?:408|429|500|502|503|504)\b|\b(?:500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Time-out)\b|\b(?:ECONNRESET|EAI_AGAIN|ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT)\b|(?:connection|connect|operation|TLS handshake) timed out|temporary failure (?:in name resolution|resolving)|could not resolve host|connection reset by peer|unexpected EOF|network is unreachable|(?:Failed to fetch|Failed to download|failed to fetch|failed to download)[^\r\n]*(?:\b50[0-9]\b|\b429\b|timed out))/i.test(
    text,
  )
    ? AcquisitionReason.Unavailable
    : AcquisitionReason.Rejected;
}

export interface AcquisitionCommandOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  owner?: ProcessLock;
  quiet?: boolean;
  capture?: boolean;
  /** Total time across retries and backoff. */
  timeoutMs?: number;
  /** Limit for one invocation of a command that is safe to retry. */
  attemptTimeoutMs?: number;
}

/** One owned attempt, for callers that retry a complete private acquisition transaction. */
export async function acquisitionAttempt(
  operation: string,
  command: string,
  args: string[],
  options: AcquisitionCommandOptions & { signal: AbortSignal },
): Promise<string> {
  if (
    options.attemptTimeoutMs !== undefined &&
    (!Number.isSafeInteger(options.attemptTimeoutMs) || options.attemptTimeoutMs < 1)
  )
    throw new Error("Invalid acquisition attempt deadline");
  const deadline = options.attemptTimeoutMs === undefined ? undefined : AbortSignal.timeout(options.attemptTimeoutMs);
  const signal = deadline ? AbortSignal.any([options.signal, deadline]) : options.signal;
  const capture = new DiagnosticCapture(65536);
  const stdout: Buffer[] = [],
    forwarding: Promise<void>[] = [],
    outputErrors: unknown[] = [];
  let bytes = 0;
  const limit = 16 * 1024 * 1024;
  const result = await runOwnedChild(command, args, {
    cwd: options.cwd ?? process.cwd(),
    env: options.env ?? process.env,
    signal,
    ...(options.owner ? { owner: options.owner } : {}),
    output(out, err) {
      for (const [stream, destination] of [
        [out, process.stdout],
        [err, process.stderr],
      ] as const) {
        stream.on("data", (chunk: Buffer) => {
          capture.add(chunk);
          if (stream === out && options.capture) {
            bytes += chunk.length;
            if (bytes <= limit) stdout.push(chunk);
          }
        });
        if (!options.quiet && !options.capture)
          forwarding.push(
            retainDiagnosticStream(stream, destination).catch((error: unknown) => {
              outputErrors.push(error);
            }),
          );
      }
    },
  });
  await Promise.all(forwarding);
  const failure = processFailure(operation, result, { stderr: capture.text(), limit: 8192 });
  if (result.descendantsActive) throw new ChildDrainUnconfirmed(operation, failure);
  if (outputErrors.length)
    throw new AcquisitionRejected("Acquisition output could not be retained", {
      cause: new AggregateError([...(failure ? [failure] : []), ...outputErrors]),
    });
  if (bytes > limit)
    throw new AcquisitionRejected(
      "Captured acquisition output exceeds its byte limit",
      failure ? { cause: failure } : undefined,
    );
  if (!failure) options.signal.throwIfAborted();
  const reason = failure ? classifyAcquisitionOutput(capture.text()) : AcquisitionReason.Rejected;
  if (
    deadline?.aborted &&
    !options.signal.aborted &&
    !result.error &&
    (reason === AcquisitionReason.Rejected || reason === AcquisitionReason.Unavailable)
  )
    throw new NetworkUnavailable(
      `${redact(operation)} exceeded its attempt deadline (${String(options.attemptTimeoutMs)} ms).`,
      { cause: failure ?? deadline.reason },
    );
  if (failure) {
    if (!result.signal && reason === AcquisitionReason.Unavailable)
      throw new NetworkUnavailable(`${redact(operation)}: temporary network or upstream-service failure`, {
        cause: failure,
      });
    throw new AcquisitionRejected(
      `${redact(operation)} failed; see the retained command output.`,
      { cause: failure },
      result.signal ? AcquisitionReason.Rejected : reason,
    );
  }
  return options.capture ? Buffer.concat(stdout).toString("utf8").trim() : "";
}

/** Only safe acquisition commands are retried. The caller owns any overall deadline. */
export async function acquireCommand(
  operation: string,
  command: string,
  args: string[],
  options: AcquisitionCommandOptions = {},
): Promise<string> {
  return acquireNetworkOperation(
    operation,
    (signal) => acquisitionAttempt(operation, command, args, { ...options, signal }),
    options,
  );
}

/** Keep a multi-step acquisition under the same cancellation, retry and deadline policy as one command. */
export async function acquireNetworkOperation<T>(
  operation: string,
  attempt: (signal: AbortSignal) => Promise<T>,
  options: { signal?: AbortSignal; timeoutMs?: number; attempts?: number } = {},
): Promise<T> {
  if (options.timeoutMs !== undefined && (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 1))
    throw new Error("Invalid acquisition deadline");
  const cancellation = options.signal ? undefined : processCancellation();
  const deadline = options.timeoutMs === undefined ? undefined : AbortSignal.timeout(options.timeoutMs);
  const signals = [options.signal ?? cancellation?.signal, deadline].filter(
    (signal): signal is AbortSignal => !!signal,
  );
  const signal = AbortSignal.any(signals);
  try {
    return await retryNetwork(operation, () => attempt(signal), {
      signal,
      ...(options.attempts === undefined ? {} : { attempts: options.attempts }),
    });
  } catch (cause) {
    if (deadline?.aborted && !(cause instanceof ChildDrainUnconfirmed))
      throw new UserFacingError(
        `${redact(operation)} exceeded its caller-selected deadline (${String(options.timeoutMs)} ms).`,
        { cause },
      );
    throw cause;
  } finally {
    cancellation?.close();
  }
}
