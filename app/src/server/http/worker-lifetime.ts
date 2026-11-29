// Allow a cold service launch, then bound both graceful exit and escalation.
export const startupMs = 60_000;
export const shutdownMs = 10_000;
export async function bounded<T>(
  operation: Promise<T>,
  ms: number,
  phase: string,
  worker = "account worker",
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Workbench " + worker + " " + phase + " timed out after " + String(ms) + " ms"));
        }, ms);
        timer.unref();
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
