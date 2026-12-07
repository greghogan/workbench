import { Transform } from "node:stream";
import { statfsSync } from "node:fs";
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
