import { InvalidInput } from "../runtime/input-errors.js";

export interface ReviewFinding {
  reason:
    | "missing-task"
    | "approval"
    | "scope"
    | "acceptance"
    | "missing-evidence"
    | "outdated-outcome"
    | "accumulated-review";
  task?: string;
  message: string;
  remedy: string;
}
export interface PublicationIssue {
  findings?: ReviewFinding[];
  pendingFiles?: { revision: string; path: string; action: string }[];
  kind: "review" | "finalization" | "signatures" | "destination" | "task-history";
  message: string;
  commits?: string[];
  tasks?: string[];
  commands?: string[];
}

/** Hooks stop at the first refusal. Inspection can collect independent refusals without parsing error messages. */
export class PublicationBlocker extends InvalidInput {
  readonly issue: PublicationIssue;
  constructor(issue: PublicationIssue) {
    super(issue.message);
    this.issue = issue;
  }
}
