import { historyFiles } from "../../core/git/history.js";
import { historicalRecords } from "../review/historical-records.js";
import type { ComponentChildren, JSX } from "preact";
import { resolve } from "node:path";

function commitTasks(root: string, revision: string, taskPaths: readonly string[]) {
  if (!taskPaths.length) return [];
  const current = historicalRecords(root, revision, undefined, taskPaths).references;
  return taskPaths.flatMap((path) => {
    const absolute = resolve(root, path);
    let record = current.path(absolute);
    if (!record) {
      // Only deletions need the parent's title and project registry.
      const history = historyFiles(root, revision);
      const parent = history.unit.parents[0];
      if (parent)
        record = historicalRecords(root, parent, () => history.logicalBefore, taskPaths).references.path(absolute);
    }
    return record?.type === "TSK" ? [record] : [];
  });
}

export function commitReviewContext(
  root: string,
  revision: string,
  subject: string,
  progress: ComponentChildren,
  {
    headingLevel = 2,
    taskPaths = [],
    commitHref,
  }: { headingLevel?: 2 | 3; taskPaths?: readonly string[]; commitHref?: string } = {},
): JSX.Element {
  const Heading = headingLevel === 2 ? "h2" : "h3";
  const commit = (
    <>
      Commit <code>{revision.slice(0, 12)}</code>
    </>
  );
  return (
    <div class="commit-review-context">
      {commitTasks(root, revision, taskPaths).map((task) => (
        <p key={task.id}>
          {task.scope}:{task.title}
        </p>
      ))}
      <Heading>{subject}</Heading>
      <p class="muted">
        {progress} · {commitHref ? <a href={commitHref}>{commit}</a> : commit}
      </p>
    </div>
  );
}
