import { checkAgentCommit } from "./agent-review.js";
import { checkRecordRetention } from "../records/record-retention.js";
import { checkReview } from "./review-check.js";

export function checkCommitPolicies(root: string, tree?: string, provisional = false): void {
  if (!provisional) checkReview(root, tree);
  checkAgentCommit(root, tree, provisional);
}

export function checkStagedPolicies(root: string, tree?: string, provisional = false): void {
  checkRecordRetention(root, tree);
  checkCommitPolicies(root, tree, provisional);
}
