import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { settleNetworkCleanup } from "./network-retry.mts";

/** Each attempt owns only its own temporary file. The consumer verifies and moves complete bytes. */
export async function withDownloadStaging<T>(
  destination: string,
  consume: (temporary: string) => Promise<T>,
): Promise<T> {
  const temporary = `${destination}.${randomUUID()}.partial`;
  let failure: unknown;
  try {
    return await consume(temporary);
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleNetworkCleanup([() => rm(temporary, { force: true })], failure);
  }
}
