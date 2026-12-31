import { Transform } from "node:stream";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { userDirectory } from "../storage/storage.js";
import { withCacheLockSync, withOwnedLock, recoverAbandonedCacheLock } from "../storage/cache-lock.js";
import { acquireProcessLock, inspectProcessLock } from "../storage/process-lock.js";
import { statfsSync, statSync, readdirSync, mkdirSync, rmSync } from "node:fs";
import { InvalidInput } from "../runtime/input-errors.js";

/** An early diagnostic, never a reservation. Check the filesystem holding
 * the actual staging directory, including redirected storage roots. */
export function checkTransferSpace(directory: string, bytes: number, operation: string) {
  const { bavail, bsize, blocks } = statfsSync(directory, { bigint: true });
  if (!blocks || !bsize) return Infinity;
  const available = bavail * bsize;
  if (available < BigInt(bytes))
    throw new InvalidInput(
      `${operation} needs approximately ${String(bytes)} bytes in ${directory}. Only ${String(available)} bytes are available. Free space or choose another storage location.`,
    );
  return Number(available);
}

/** Account for actual expansion and encoded output as they become known.
 * Refresh free space periodically without a filesystem call for every entry. */
export function transferSpaceBudget(directory: string, operation: string) {
  let remaining = 0;
  return (bytes: number) => {
    if (bytes > remaining)
      remaining = Math.min(checkTransferSpace(directory, bytes, operation), Math.max(64 * 1024 ** 2, bytes));
    remaining -= bytes;
  };
}
export function encodedSpaceGuard(directory: string) {
  const account = transferSpaceBudget(directory, "Writing the compressed OCI archive");
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      try {
        account(chunk.length);
      } catch (error) {
        done(error as Error);
        return;
      }
      done(null, chunk);
    },
  });
}

/** Serialize admission only. Each local owner reserves its peak outstanding
 * writes on the destination device, including writes outside the cache root.
 * A dead writer leaves only the bytes already reflected by statfs. */
export function withTransferSpace<T>(directory: string, bytes: number, operation: string, action: () => T): T {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new InvalidInput("Invalid transfer size");
  if (!bytes) return action();
  const device = statSync(directory, { bigint: true }).dev;
  const ledger = join(userDirectory("state"), "transfer-space", String(device));
  const owner = withCacheLockSync(
    ledger,
    () => {
      mkdirSync(ledger, { recursive: true, mode: 0o700 });
      let required = bytes;
      for (const name of readdirSync(ledger)) {
        const entry = /^(\d+)-[a-f0-9-]{36}$/.exec(name);
        if (!entry) throw new InvalidInput("Unknown transfer reservation in " + ledger);
        const path = join(ledger, name);
        if (inspectProcessLock(path).abandoned) rmSync(path, { recursive: true });
        else required += Number(entry[1]);
      }
      if (!Number.isSafeInteger(required)) throw new InvalidInput("Excessive pending transfers");
      checkTransferSpace(directory, required, operation);
      const lease = acquireProcessLock(join(ledger, String(bytes) + "-" + randomUUID()), true);
      if (!lease) throw new InvalidInput("Cannot reserve transfer space");
      return lease;
    },
    30_000,
    (expected) => {
      recoverAbandonedCacheLock(ledger, expected);
    },
  );
  return withOwnedLock(action, () => {
    owner.release();
  });
}
