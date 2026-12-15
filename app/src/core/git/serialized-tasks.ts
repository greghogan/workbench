import { taskDeliveryVersion } from "../tasks/task-plan.js";
import { compareRecordNumbers } from "../records/record-identity.js";
import { tasksByLogicalPath, type treeTasks } from "../tasks/task-snapshot.js";
import { PublicationBlocker } from "./publication-blocker.js";

interface OutgoingTaskCommit {
  commit: string;
  contents: string;
  parentTrees: string[];
  serialized: boolean;
}

/** Only the complete audit knows the absolute first and last deliveries. A push may
 * begin midway through a task and may end before a human accepts it. */
export function validDelivery(
  version: ReturnType<typeof taskDeliveryVersion>,
  count: number,
  status: string,
  final?: boolean,
) {
  const width = version.checked.length;
  if (count < 1 || count > Math.max(1, width)) return false;
  if (width && version.checked !== "x".repeat(count) + " ".repeat(width - count)) return false;
  const complete = count === Math.max(1, width);
  if (final !== undefined && final !== complete) return false;
  return status === "Approved" ? final !== true : status === "Accepted" && complete;
}

function advancesDelivery(
  previous: ReturnType<typeof taskDeliveryVersion>,
  next: ReturnType<typeof taskDeliveryVersion>,
  status: string,
  nextStatus: string,
) {
  if (!previous.checked && !next.checked) return true;
  const count = previous.checked.indexOf(" ");
  return (
    previous.plan === next.plan &&
    count > 0 &&
    validDelivery(previous, count, status, false) &&
    validDelivery(next, count + 1, nextStatus)
  );
}

export function checkSerializedTaskHistory(
  newestFirst: readonly OutgoingTaskCommit[],
  empty: string,
  tasksAt: (tree: string) => ReturnType<typeof treeTasks>,
  inspect?: (
    row: OutgoingTaskCommit,
    previous: ReturnType<typeof treeTasks>,
    current: ReturnType<typeof treeTasks>,
  ) => void,
): void {
  const latest = new Map<string, { number: string; reference: string; commit: string }>();
  let active: string | undefined;
  let enabled = false;

  // Git supplies descendants before ancestors. Start checking at the first enabling commit.
  for (const row of [...newestFirst].reverse()) {
    enabled ||= row.serialized;
    if (!enabled) continue;

    const refuse = (message: string, tasks?: string[], commits = [row.commit]): never => {
      throw new PublicationBlocker({ kind: "task-history", message, commits, ...(tasks ? { tasks } : {}) });
    };
    const abbreviated = row.commit.slice(0, 12);
    if (row.parentTrees.length > 1)
      refuse(`Commit ${abbreviated} is a merge. Serialized task history requires a linear outgoing history.`);

    const previous = tasksAt(row.parentTrees[0] ?? empty);
    const current = tasksAt(row.contents);
    inspect?.(row, previous, current);
    const paths = tasksByLogicalPath(previous);
    const scope = (reference: string) => reference.split(":")[0] ?? "";
    const renames = new Map<string, string>();
    for (const [reference, task] of current) {
      const prior = paths.get(task.path);
      if (prior && prior.reference !== reference && !current.has(prior.reference) && !previous.has(reference))
        renames.set(scope(prior.reference), scope(reference));
    }
    const delivery = [...current].flatMap(([reference, task]) => {
      if (task.status !== "Approved" && task.status !== "Accepted") return [];
      const prior = paths.get(task.path);
      if (prior?.task.workDigest === task.workDigest) return [];
      if (renames.size && prior?.task.renamedWorkDigest(renames, task) === task.workDigest) return [];
      return [{ reference, path: task.path }];
    });
    if (delivery.length > 1)
      refuse(
        `Commit ${abbreviated} delivers several tasks. Keep each task's delivery in its own commits.`,
        delivery.map(({ reference }) => reference),
      );

    const [selected] = delivery;
    if (selected) {
      const { reference, path } = selected;
      // The first outgoing commit may start partway through a task. Compare adjacent deliveries only.
      const priorTask = paths.get(path)?.task;
      const earlier = active === path ? priorTask : undefined;
      const version = current.get(reference);
      if (!priorTask && version && !validDelivery(taskDeliveryVersion(version), 1, version.status))
        refuse(
          "Commit " + abbreviated + " starts " + reference + " out of order. Complete only the first delivery item.",
          [reference],
        );
      if (
        earlier &&
        version &&
        !advancesDelivery(taskDeliveryVersion(earlier), taskDeliveryVersion(version), earlier.status, version.status)
      )
        refuse(
          "Commit " +
            abbreviated +
            " changes " +
            reference +
            " outside its next delivery. Keep the plan and attachments stable, check the next item, and put implementation details in the implementation account.",
          [reference],
        );
      const project = path.slice(0, path.lastIndexOf("workbench/tasks/"));
      const number = reference.split(":TSK-")[1] ?? "";
      const prior = latest.get(project);
      if (path !== active && prior && compareRecordNumbers(number, prior.number) <= 0) {
        const message =
          number === prior.number
            ? `Commit ${abbreviated} resumes ${reference} after an intervening commit. Group each task's delivery commits together.`
            : `Commit ${abbreviated} delivers ${reference} after ${prior.reference}. Order task deliveries by task ID within each project.`;
        refuse(message, [...new Set([reference, prior.reference])], [row.commit, prior.commit]);
      }
      latest.set(project, { number, reference, commit: row.commit });
    }
    if (selected || !renames.size) active = selected?.path;
  }
}
