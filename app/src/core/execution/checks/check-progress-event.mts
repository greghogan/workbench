export const checkProgressPrefix = "WORKBENCH_CHECK_PROGRESS\t";
export const ciProgressPrefix = "WORKBENCH_CI_PROGRESS\t";
export const checkProgressLimit = 240;

/** A progress line is display-only and never marks a check complete. */
export function emitCheckProgress(message: string): void {
  const prefix = process.env.WORKBENCH_CHECK_DETAILS === "1" ? checkProgressPrefix : "";
  console.log(prefix + message.replace(/\s+/gu, " ").trim().slice(0, checkProgressLimit));
}
