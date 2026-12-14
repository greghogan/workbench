import { compareRecordNumbers } from "../records/record-identity.js";
import type { treeTasks } from "../tasks/task-snapshot.js";
import { PublicationBlocker } from "./publication-blocker.js";

interface OutgoingTaskCommit {
  commit: string;
  contents: string;
  parentTrees: string[];
  serialized: boolean;
}

export function checkSerializedTaskHistory(
  newestFirst: readonly OutgoingTaskCommit[],
  empty: string,
  tasksAt: (tree: string) => ReturnType<typeof treeTasks>,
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
    const delivery = [...tasksAt(row.contents)].flatMap(([reference, task]) =>
      (task.status === "Approved" || task.status === "Accepted") &&
      previous.get(reference)?.workDigest !== task.workDigest
        ? [reference]
        : [],
    );
    if (delivery.length > 1)
      refuse(`Commit ${abbreviated} delivers several tasks. Keep each task's delivery in its own commits.`, delivery);

    const [reference] = delivery;
    if (reference) {
      const [project = "", number = ""] = reference.split(":TSK-");
      const prior = latest.get(project);
      if (reference !== active && prior && compareRecordNumbers(number, prior.number) <= 0) {
        const message =
          reference === prior.reference
            ? `Commit ${abbreviated} resumes ${reference} after an intervening commit. Group each task's delivery commits together.`
            : `Commit ${abbreviated} delivers ${reference} after ${prior.reference}. Order task deliveries by task ID within each project.`;
        refuse(message, [...new Set([reference, prior.reference])], [row.commit, prior.commit]);
      }
      latest.set(project, { number, reference, commit: row.commit });
    }
    active = reference;
  }
}
