import { realpathSync } from "node:fs";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { record } from "../runtime/values.mjs";
import { formatPushUpdate, pushUpdates, type PushUpdate } from "./push-updates.js";

export const pushUpdatesByteLimit = 4 * 1024 * 1024;
const planByteLimit = 4 * pushUpdatesByteLimit;

interface PushPlan {
  repository: string;
  remote: string;
  endpoint: string;
  projectUpdates: readonly PushUpdate[];
  publicationChecked: boolean;
}

export function writePushPlan(path: string, plan: PushPlan): void {
  writeAtomic(
    path,
    JSON.stringify({
      version: 1,
      ...plan,
      repository: realpathSync(plan.repository),
      projectUpdates: plan.projectUpdates.map(formatPushUpdate).join(""),
    }),
    0o600,
  );
}

export function readPushPlan(path: string, repository: string, endpoint: string, remote?: string): PushPlan {
  const data = record(JSON.parse(readBoundedFile(path, planByteLimit, "push plan").toString()), "Invalid push plan");
  const root = realpathSync(repository);
  if (
    data.version !== 1 ||
    data.repository !== root ||
    data.endpoint !== endpoint ||
    typeof data.remote !== "string" ||
    (remote !== undefined && data.remote !== remote) ||
    typeof data.projectUpdates !== "string" ||
    typeof data.publicationChecked !== "boolean"
  )
    throw new Error("Push plan does not match this repository and destination");
  return {
    repository: root,
    remote: data.remote,
    endpoint,
    projectUpdates: pushUpdates(data.projectUpdates),
    publicationChecked: data.publicationChecked,
  };
}
