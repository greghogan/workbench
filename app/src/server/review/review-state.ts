export const PreparationState = { Required: "required", Unavailable: "unavailable" } as const;
export type ReviewPreparation =
  { state: typeof PreparationState.Required } | { state: typeof PreparationState.Unavailable; problem: string };

export function needsReview(
  change: { path: string; approved: boolean },
  preparation: ReadonlyMap<string, ReviewPreparation>,
): boolean {
  return !change.approved || preparation.has(change.path);
}

/** Charter authorship is a separate human decision in both review counts and document queues. */
export function reviewableChanges<T extends { charter?: boolean }>(changes: readonly T[]) {
  return changes.filter((change) => !change.charter);
}
