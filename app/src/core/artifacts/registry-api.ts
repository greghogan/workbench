import { captureOwnedChild, processCancellation } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { acquireCommand } from "../toolchains/acquisition/network-command.mts";
import { RegistryProvider, type RegistryManagement } from "./registry-management-contract.js";

function client(management: RegistryManagement): string {
  switch (management.provider) {
    case RegistryProvider.GHCR:
      return "gh";
    case RegistryProvider.GitLab:
      return "glab";
  }
}
/** Each request is bounded and owned; credentials remain in the provider CLI's runtime lookup. */
export async function registryRequest(
  management: RegistryManagement,
  endpoint: string,
  options: { signal?: AbortSignal; method?: "DELETE" | "POST"; input?: unknown } = {},
): Promise<unknown> {
  const owner = options.signal ? undefined : processCancellation();
  const active = options.signal ?? owner?.signal;
  if (!active) throw new Error("Registry request requires an operation owner");
  const method = options.method ?? (options.input === undefined ? "GET" : "POST");
  try {
    const command = client(management);
    const args = [
      "api",
      "--hostname",
      management.host,
      "--method",
      method,
      ...(options.input === undefined ? [] : ["--input", "-"]),
      endpoint,
    ];
    let stdout: string;
    if (method === "GET") {
      stdout = await acquireCommand(`${management.provider} API GET`, command, args, {
        signal: active,
        timeoutMs: 60_000,
        attemptTimeoutMs: 15_000,
        capture: true,
      });
    } else {
      const signal = AbortSignal.any([active, AbortSignal.timeout(30_000)]);
      const result = await captureOwnedChild(
        command,
        args,
        {
          cwd: process.cwd(),
          env: process.env,
          signal,
          ...(options.input === undefined ? {} : { input: JSON.stringify(options.input) }),
        },
        16 * 1024 * 1024,
      );
      const failure = processFailure(`${management.provider} API ${method}`, result, result);
      if (failure) throw failure;
      signal.throwIfAborted();
      if (method === "DELETE") return undefined;
      stdout = result.stdout;
    }
    try {
      return JSON.parse(stdout) as unknown;
    } catch {
      throw new Error("Registry API returned invalid JSON");
    }
  } catch (cause) {
    active.throwIfAborted();
    throw new Error(`${management.provider} API ${method} failed on ${management.host}`, { cause });
  } finally {
    owner?.close();
  }
}
