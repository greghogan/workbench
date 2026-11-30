import { readFileSync } from "node:fs";
import {
  createExperimentDraft,
  approveExperimentProtocol,
  readExperimentProtocol,
} from "../../src/core/experiments/experiment-plans.ts";
import { parseReference } from "../../src/core/records/record-files.ts";
export async function createExperiment(root: string, title: string, path: string, project?: string) {
  const draft = await createExperimentDraft(root, title, project, readFileSync(path, "utf8"));
  const reference = approveExperimentProtocol(root, draft, readExperimentProtocol(root, draft).digest);
  return parseReference(root, reference).path;
}
