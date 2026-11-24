/** A verified report still belongs to one exact check selection and input generation. */
export function reusableCheckReceipt(
  saved: { version?: number; key?: string; checks?: number; completed?: string } | null,
  key: string,
  count: number,
): string | undefined {
  return saved?.version === 2 &&
    saved.key === key &&
    saved.checks === count &&
    typeof saved.completed === "string" &&
    Number.isFinite(Date.parse(saved.completed))
    ? saved.completed
    : undefined;
}
