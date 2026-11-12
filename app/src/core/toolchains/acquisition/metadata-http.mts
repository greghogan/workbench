import { AcquisitionRejected, AcquisitionReason, rejectNetworkResponse, readNetworkBody } from "./network-retry.mts";
/** Response mechanics only: callers own authentication, redirects, deadlines, and retry policy. */
export async function metadataBytes(
  response: Response,
  maximum: number,
  label: string,
  signal?: AbortSignal,
): Promise<Buffer> {
  if (!Number.isSafeInteger(maximum) || maximum < 1) throw new Error("Invalid metadata response limit");
  if (!response.ok) {
    return rejectNetworkResponse(
      response,
      new AcquisitionRejected(
        `${label}: HTTP ${String(response.status)}`,
        undefined,
        [401, 403].includes(response.status) ? AcquisitionReason.Authentication : AcquisitionReason.Rejected,
      ),
    );
  }
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  const stream = readNetworkBody(response, label, {
    signal,
    validateChunk(chunk) {
      bytes += chunk.byteLength;
      if (bytes > maximum) throw new AcquisitionRejected(`${label}: metadata exceeds ${String(maximum)} bytes`);
    },
  });
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks, bytes);
}
export async function metadataJSON(
  response: Response,
  maximum: number,
  label: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const bytes = await metadataBytes(response, maximum, label, signal);
  try {
    return JSON.parse(bytes.toString("utf8")) as unknown;
  } catch (cause) {
    throw new AcquisitionRejected(`${label}: invalid JSON metadata`, { cause });
  }
}
