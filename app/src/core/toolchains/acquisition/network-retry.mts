import { setTimeout as delay } from "node:timers/promises";
import { UserFacingError, settleCleanup } from "../../diagnostics/diagnostic-errors.mjs";
import { redact, boundedText } from "../../diagnostics/diagnostic-text.mjs";
import { diagnostic, LogLevel, DiagnosticOperation, DiagnosticOutcome } from "../../diagnostics/diagnostics.mjs";

export const AcquisitionReason = {
  Unavailable: "unavailable",
  Missing: "missing",
  Authentication: "authentication",
  Integrity: "integrity",
  Certificate: "certificate",
  Rejected: "rejected",
} as const;
export type AcquisitionReason = (typeof AcquisitionReason)[keyof typeof AcquisitionReason];

/** Only transport/availability failures carry this marker; integrity and command failures do not. */
export class NetworkUnavailable extends Error {
  readonly reason = AcquisitionReason.Unavailable;
  readonly retryAfterMs: number;
  constructor(message: string, options?: ErrorOptions, retryAfterMs = 0) {
    super(message, options);
    this.name = "NetworkUnavailable";
    this.retryAfterMs = retryAfterMs;
  }
}
export class AcquisitionRejected extends Error {
  readonly reason: AcquisitionReason;
  constructor(message: string, options?: ErrorOptions, reason: AcquisitionReason = AcquisitionReason.Rejected) {
    super(message, options);
    this.name = "AcquisitionRejected";
    this.reason = reason;
  }
}
export class NetworkRetryExhausted extends UserFacingError {
  readonly attempts: number;
  constructor(operation: string, attempts: number, error: unknown) {
    super(
      `${redact(operation)}: network acquisition remained unavailable after ${String(attempts)} attempts. ${boundedText(redact(error instanceof Error ? error.message : "Connection interrupted"), 1024).text}. Required inputs could not be verified; retry when the service is available.`,
      { cause: error },
    );
    this.name = "NetworkRetryExhausted";
    this.attempts = attempts;
  }
}

const transientCodes = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "ENETDOWN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_RES_CONTENT_LENGTH_MISMATCH",
  "UND_ERR_SOCKET",
]);

/** Incomplete cause graphs are not evidence that replay is safe. */
function networkFailure(error: unknown): { transient: boolean; retryAfterMs: number; exhausted: boolean } {
  const pending = [error],
    seen = new Set<unknown>();
  let transient = false,
    retryAfterMs = 0,
    exhausted = false;
  for (let count = 0; pending.length && count < 24; count++) {
    const value = pending.shift();
    if (!(value instanceof Error) || seen.has(value)) continue;
    seen.add(value);
    if (value instanceof AcquisitionRejected) return { transient: false, retryAfterMs: 0, exhausted: false };
    if (value instanceof NetworkRetryExhausted) {
      transient = true;
      exhausted = true;
    }
    if (value instanceof NetworkUnavailable) {
      transient = true;
      retryAfterMs = Math.max(retryAfterMs, Math.max(0, Math.min(value.retryAfterMs, 60000)));
    }
    if ("code" in value && typeof value.code === "string" && transientCodes.has(value.code)) transient = true;
    if (value.cause !== undefined) pending.push(value.cause);
    if (value instanceof AggregateError) {
      if (value.errors.length > 8) return { transient: false, retryAfterMs: 0, exhausted: false };
      pending.push(...(value.errors as unknown[]));
    }
  }
  return { transient: transient && pending.length === 0, retryAfterMs, exhausted };
}
/** Typed reasons stay attached through caller context without parsing rendered diagnostics. */
export function acquisitionReason(error: unknown): AcquisitionReason {
  const pending = [error],
    seen = new Set<unknown>();
  for (let count = 0; pending.length && count < 24; count++) {
    const value = pending.shift();
    if (!(value instanceof Error) || seen.has(value)) continue;
    seen.add(value);
    if (value instanceof AcquisitionRejected) return value.reason;
    if (value.cause !== undefined) pending.push(value.cause);
    if (value instanceof AggregateError) pending.push(...(value.errors as unknown[]).slice(0, 8));
  }
  return transientNetworkFailure(error) ? AcquisitionReason.Unavailable : AcquisitionReason.Rejected;
}
export function transientNetworkFailure(error: unknown): boolean {
  return networkFailure(error).transient;
}
export function retryableNetworkFailure(error: unknown): boolean {
  const result = networkFailure(error);
  return result.transient && !result.exhausted;
}
function retryAfterDelay(value: string | null, now: number): number {
  if (!value) return 0;
  const seconds = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
}

export function retryAfterMilliseconds(value: string | null, now = Date.now()): number {
  return Math.min(retryAfterDelay(value, now), 60_000);
}

function githubRateLimit(response: Response, source: string, headers: RequestInit["headers"]): Error | undefined {
  if (response.status !== 403 && response.status !== 429) return undefined;
  const exhausted = response.headers.get("x-ratelimit-remaining") === "0";
  const now = Date.now();
  const retryAfter = retryAfterDelay(response.headers.get("retry-after"), now);
  if (!exhausted && retryAfter === 0 && response.status === 403) return undefined;
  const reset = response.headers.get("x-ratelimit-reset");
  const epoch = reset && /^\d+$/.test(reset) ? Number(reset) * 1000 : 0;
  const resetAt = exhausted && Number.isSafeInteger(epoch) && epoch > now && epoch <= 8.64e15 ? epoch : 0;
  const wait = Math.max(retryAfter, resetAt ? resetAt - now : 0) || 60_000;
  const retryAt = resetAt > 0 || retryAfter > 60_000 ? now + wait : 0;
  const authenticated = new Headers(headers).has("authorization");
  const message =
    `GitHub API rate limit (HTTP ${String(response.status)}) from ${source}.` +
    (retryAt && retryAt <= 8.64e15 ? ` Retry after ${new Date(retryAt).toISOString()}.` : "");
  if (!authenticated && exhausted)
    return new AcquisitionRejected(`${message} Set GH_TOKEN or GITHUB_TOKEN for authenticated acquisition.`);
  // A reset beyond the retry window must never be shortened to the normal delay cap.
  if (wait > 60_000) return new AcquisitionRejected(message);
  return new NetworkUnavailable(message, undefined, wait);
}

/** A cleanup failure vetoes replay; all callers retain the primary failure as well. */
export async function settleNetworkCleanup(cleanups: (() => unknown)[], primary?: unknown): Promise<void> {
  try {
    await settleCleanup(cleanups, primary);
  } catch (error) {
    if (error === primary) throw error;
    throw new AcquisitionRejected(
      `${primary instanceof Error ? primary.message + "; " : ""}Acquisition cleanup failed`,
      {
        cause: error,
      },
    );
  }
}
export async function releaseNetworkResponse(response: Response): Promise<void> {
  await settleNetworkCleanup([() => response.body?.cancel()]);
}
/** Rejection retains its original cause even if releasing the response also fails. */
export async function rejectNetworkResponse(response: Response, failure: Error): Promise<never> {
  await settleNetworkCleanup([() => response.body?.cancel()], failure);
  throw failure;
}
export interface NetworkAttempt {
  attempt: number;
  maximumAttempts: number;
  delayMs: number;
  exhausted: boolean;
  elapsedMs: number;
  error: unknown;
}

/** Retries share the caller's deadline and never replay an uncertain mutation. */
export async function retryNetwork<T>(
  operation: string,
  action: (attempt: number) => Promise<T>,
  options: {
    signal?: AbortSignal;
    attempts?: number;
    onFailure?: (event: NetworkAttempt) => void;
    diagnosticOperation?: DiagnosticOperation;
    fields?: Record<string, string | number | boolean | null>;
  } = {},
): Promise<T> {
  const started = performance.now();
  const maximumAttempts = options.attempts ?? 8;
  if (!Number.isSafeInteger(maximumAttempts) || maximumAttempts < 1 || maximumAttempts > 10)
    throw new Error("Invalid network attempt limit");
  for (let attempt = 1; ; attempt++) {
    options.signal?.throwIfAborted();
    try {
      return await action(attempt);
    } catch (error) {
      const failure = networkFailure(error);
      if (options.signal?.aborted || !failure.transient || failure.exhausted) throw error;
      const exhausted = attempt === maximumAttempts;
      const delayMs = exhausted
        ? 0
        : Math.max(
            Math.round(Math.min(1000 * 2 ** (attempt - 1), 15_000) * (0.5 + Math.random() / 2)),
            failure.retryAfterMs,
          );
      const elapsedMs = performance.now() - started;
      options.onFailure?.({ attempt, maximumAttempts, delayMs, exhausted, elapsedMs, error });
      if (!options.onFailure)
        diagnostic(
          exhausted ? LogLevel.Error : LogLevel.Warn,
          options.diagnosticOperation ?? DiagnosticOperation.NetworkAcquisition,
          exhausted ? DiagnosticOutcome.Exhausted : DiagnosticOutcome.Retrying,
          { ...options.fields, acquisition: operation, attempt, maximumAttempts, delayMs, elapsedMs },
          error,
          exhausted ? "Acquisition retries exhausted" : "Transient acquisition failure; retrying",
        );
      if (exhausted) throw new NetworkRetryExhausted(operation, attempt, error);
      await delay(delayMs, undefined, { ...(options.signal ? { signal: options.signal } : {}) });
    }
  }
}

/** One request attempt; the surrounding operation owns retries, redirects, and private body consumption. */
export async function networkResponse(url: string | URL, options: RequestInit = {}): Promise<Response> {
  const location = new URL(url),
    source = location.origin + location.pathname;
  let response: Response;
  const headers = new AbortController();
  const timeout = setTimeout(() => {
    headers.abort();
  }, 30_000);
  timeout.unref();
  const signal = options.signal ? AbortSignal.any([options.signal, headers.signal]) : headers.signal;
  try {
    // codeql[js/file-access-to-http] Callers intentionally request project-selected artifact URLs or submit locked dependency metadata to OSV; local configuration supplies acquisition metadata, not arbitrary file uploads.
    response = await fetch(url, { ...options, signal });
  } catch (cause) {
    if (options.signal?.aborted) throw cause;
    if (headers.signal.aborted)
      throw new NetworkUnavailable(`Timed out waiting for response headers: ${source}`, { cause });
    if (
      transientNetworkFailure(cause) ||
      (cause instanceof TypeError &&
        cause.cause === undefined &&
        /fetch failed|failed to fetch|network|connection|offline/i.test(cause.message))
    )
      throw new NetworkUnavailable(`Connection failed: ${source}`, { cause });
    throw cause;
  } finally {
    clearTimeout(timeout);
  }
  if (location.origin === "https://api.github.com") {
    const throttled = githubRateLimit(response, source, options.headers);
    if (throttled) return rejectNetworkResponse(response, throttled);
  }
  if ([408, 429].includes(response.status) || response.status >= 500) {
    const wait = retryAfterDelay(response.headers.get("retry-after"), Date.now());
    if (wait > 60000)
      return rejectNetworkResponse(
        response,
        new AcquisitionRejected(
          `HTTP ${String(response.status)} from ${source}. Retry after ${String(Math.ceil(wait / 1000))} seconds.`,
        ),
      );
    const failure = new NetworkUnavailable(`HTTP ${String(response.status)} from ${source}`, undefined, wait);
    return rejectNetworkResponse(response, failure);
  }
  return response;
}

/** Time only pending network reads. Local processing or a backpressured writer can take longer. */
export async function* readNetworkBody(
  response: Response,
  label: string,
  {
    signal,
    idleMs = 30_000,
    validateChunk,
  }: {
    signal?: AbortSignal | undefined;
    idleMs?: number;
    validateChunk?: (chunk: Uint8Array) => void;
  } = {},
) {
  if (!response.body) throw new AcquisitionRejected(`${label}: response has no body`);
  const reader = response.body.getReader();
  let failure: unknown;
  try {
    for (;;) {
      signal?.throwIfAborted();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let abort: (() => void) | undefined;
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        const stalled = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            reject(new NetworkUnavailable(`${label}: no response body progress for ${String(idleMs)} ms`));
          }, idleMs);
          timer.unref();
          abort = () => {
            reject(new AcquisitionRejected(`${label}: read cancelled`, { cause: signal?.reason }));
          };
          signal?.addEventListener("abort", abort, { once: true });
        });
        next = await Promise.race([reader.read(), stalled]);
      } finally {
        clearTimeout(timer);
        if (abort) signal?.removeEventListener("abort", abort);
      }
      signal?.throwIfAborted();
      if (next.done) return;
      // A rejected chunk still belongs to this reader, so retain any cancellation error with the rejection.
      validateChunk?.(next.value);
      yield next.value;
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleNetworkCleanup(
      [
        async () => {
          try {
            await reader.cancel();
          } catch (error) {
            if (error !== failure) throw error;
          }
        },
        () => {
          reader.releaseLock();
        },
      ],
      failure,
    );
  }
}
