export interface ComparisonBudget {
  now: () => number;
  milliseconds: number;
  maxEdits: number;
  maxWords?: number;
  maxAlignmentCells?: number;
}

/** One fine-comparison allowance covers the body and every metadata field; fallback remains complete. */
export class ComparisonWork {
  readonly maxEdits: number;
  readonly maxWords: number;
  readonly maxAlignmentCells: number;
  private readonly deadline: number;
  private readonly now: () => number;
  constructor(budget: ComparisonBudget = { now: () => performance.now(), milliseconds: 60, maxEdits: 2048 }) {
    this.now = budget.now;
    this.deadline = budget.now() + budget.milliseconds;
    this.maxEdits = budget.maxEdits;
    this.maxWords = budget.maxWords ?? 20000;
    this.maxAlignmentCells = budget.maxAlignmentCells ?? 8192;
  }
  remaining(): number {
    return Math.max(0, this.deadline - this.now());
  }
  available(): boolean {
    return this.remaining() > 0;
  }
}

/** Keep unchanged edges when edit search runs out of time, including after a worker was descheduled. */
export function replaceMiddle<T>(before: T[], after: T[], comparator?: (left: T, right: T) => boolean) {
  const matches = (left: T | undefined, right: T | undefined) =>
    left !== undefined && right !== undefined && (comparator ? comparator(left, right) : Object.is(left, right));
  const size = Math.min(before.length, after.length);
  let start = 0,
    end = 0;
  while (start < size && matches(before[start], after[start])) start++;
  while (end < size - start && matches(before[before.length - end - 1], after[after.length - end - 1])) end++;
  const part = (value: T[], added = false, removed = false) => ({ value, count: value.length, added, removed });
  return [
    part(before.slice(0, start)),
    part(before.slice(start, before.length - end), false, true),
    part(after.slice(start, after.length - end), true),
    part(after.slice(after.length - end)),
  ].filter((change) => change.count);
}
