import { citationHttps } from "./citation-format.js";
import { networkResponse, retryNetwork, settleNetworkCleanup } from "../toolchains/acquisition/network-retry.mts";

/** Redirects and body reads share one overall deadline across retries. */
export function readCitationHttps<T>(
  url: string,
  signal: AbortSignal,
  read: (response: Response, signal: AbortSignal) => Promise<T>,
  headers?: Record<string, string>,
): Promise<T> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
  return retryNetwork(
    "Read citation source",
    async () => {
      const response = await fetchCitationHttps(url, deadline, headers);
      let failure: unknown;
      try {
        return await read(response, deadline);
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        if (!response.bodyUsed) await settleNetworkCleanup([() => response.body?.cancel()], failure);
      }
    },
    { signal: deadline },
  );
}

async function fetchCitationHttps(
  url: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
): Promise<Response> {
  let current = url;
  for (let redirect = 0; redirect < 8; redirect++) {
    if (!citationHttps(current)) throw new Error("download URL must use HTTPS without credentials");
    const response = await networkResponse(current, { ...(headers ? { headers } : {}), redirect: "manual", signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw new Error(`HTTP ${String(response.status)} without Location`);
      current = new URL(location, current).href;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`HTTP ${String(response.status)} from ${current}`);
    }
    return response;
  }
  throw new Error("too many HTTPS redirects");
}
