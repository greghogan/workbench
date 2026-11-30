import { parsePlanReference } from "../../core/tasks/planning/plan-model.js";
import { recordTypes } from "../../core/records/record-metadata.js";
import type { BrowserRecord } from "../../core/records/record-service.js";
import { WebError } from "../http/errors.js";
import { recordBatchSize, recordWindowLimit } from "./record-window.js";
export function recordKey(id: string) {
  if (id.includes(":plan/")) {
    const plan = parsePlanReference(id);
    return { scope: plan.scope, type: recordTypes.indexOf("TSK"), value: plan.name, planning: true };
  }
  const match = /^([a-z][a-z0-9_-]*):(CHARTER|ADR|TSK|EXP|ENV|CIT|REL)(?:-([0-9A-Z]+))?$/.exec(id);
  if (!match) throw new WebError(400, "invalid record cursor");
  return {
    scope: match[1] ?? "",
    type: recordTypes.findIndex((type) => type === match[2]),
    value: match[3] ?? "",
    planning: false,
  };
}
/** IDs are sequential within a scope and record type. Named plans follow numbered records. */
export function compareRecordKeys(left: ReturnType<typeof recordKey>, right: ReturnType<typeof recordKey>): number {
  return (
    left.scope.localeCompare(right.scope) ||
    left.type - right.type ||
    Number(left.planning) - Number(right.planning) ||
    (left.planning
      ? left.value.localeCompare(right.value)
      : right.value.length - left.value.length || right.value.localeCompare(left.value))
  );
}
export function orderRecords(records: Iterable<BrowserRecord>) {
  const entries = [...records].map((record) => ({ record, key: recordKey(record.id) }));
  entries.sort((left, right) => compareRecordKeys(left.key, right.key));
  return {
    ordered: entries.map(({ record }) => record),
    keys: new Map(entries.map(({ record, key }) => [record.id, key])),
  };
}

function keyFor(keys: ReadonlyMap<string, ReturnType<typeof recordKey>>, record: BrowserRecord) {
  const key = keys.get(record.id);
  if (!key) throw new Error("Record is missing from its ordered index");
  return key;
}

/** Apply cursors to an already ordered snapshot, including identities that may have since disappeared. */
export function recordWindow(
  sorted: readonly BrowserRecord[],
  keys: ReadonlyMap<string, ReturnType<typeof recordKey>>,
  after: string | null,
  through: string | null,
  before: string | null = null,
): { visible: BrowserRecord[]; more: boolean; previous: boolean; startAfter: string } {
  if (before && (after || through)) throw new WebError(400, "select either a previous or a forward record window");
  const bound = (id: string, upper: boolean) => {
    const cursor = recordKey(id);
    let low = 0,
      high = sorted.length;
    while (low < high) {
      const middle = low + Math.floor((high - low) / 2);
      const record = sorted[middle];
      if (!record) throw new Error("Missing ordered record");
      const order = compareRecordKeys(keyFor(keys, record), cursor);
      if (order < 0 || (upper && order === 0)) low = middle + 1;
      else high = middle;
    }
    return low;
  };

  const start = after ? bound(after, true) : 0;
  const end = before ? bound(before, false) : sorted.length;
  const count = through
    ? Math.min(recordWindowLimit, Math.max(recordBatchSize, bound(through, true) - start))
    : recordBatchSize;
  const first = before ? Math.max(start, end - count) : start;
  const last = before ? end : Math.min(end, first + count);
  const visible = sorted.slice(first, last);
  return {
    visible,
    more: visible.length > 0 && last < sorted.length,
    previous: visible.length > 0 && first > 0,
    startAfter: visible.length ? (sorted[first - 1]?.id ?? "") : "",
  };
}
