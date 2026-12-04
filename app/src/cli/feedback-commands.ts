import { Command } from "commander";
import { collect, registerCommand } from "./commands.js";
import {
  addFeedback,
  exportFeedback,
  importFeedback,
  queryFeedback,
  resolveFeedback,
  showFeedback,
} from "./feedback.js";
import { declaredToolPin, executingToolPin } from "../core/distribution/launcher-identity.js";
import { distributionRoot } from "../core/projects/project-context.js";
import { feedbackLimit } from "../core/feedback/feedback.js";
import { currentProject } from "../core/projects/project-configuration.js";
import { readBoundedFile } from "../core/runtime/file-reads.js";
import { QueryCommand } from "./query-command.js";

export function registerFeedbackCommands(program: Command, root: string): void {
  const feedback = new QueryCommand("feedback").copyInheritedSettings(program);
  registerCommand(program, feedback);
  feedback
    .description("List or search unresolved local feedback")
    .argument("[query...]", "Literal text to find; omit to list feedback")
    .option("--all", "Include accepted and rejected feedback")
    .option("--target <id>", "Select feedback addressed to a project")
    .option("--source <id>", "Select feedback reported by a project")
    .option("--json", "Print structured results")
    .action((words: string[], options: { all?: boolean; json?: boolean; source?: string; target?: string }) => {
      queryFeedback(options, feedback.query(words));
    });
  feedback.addHelpText(
    "after",
    "\nAfter '--', all arguments are literal search text. Example: workbench feedback -- add",
  );
  feedback
    .command("show")
    .description("Print one local feedback file's path and full contents")
    .argument("<id>", "Feedback ID")
    .option("--json", "Print ID, path, and contents as JSON")
    .action((id: string, options: { json?: boolean }) => {
      showFeedback(id, !!options.json);
    });
  feedback
    .command("add")
    .description("Record feedback locally and return its ID")
    .argument("<title>", "Feedback title")
    .option("--target <id>", "Address the report to a Workbench project")
    .option("--from <file>", "Read the evidence from a Markdown file")
    .option("--json", "Print the feedback ID and stored path")
    .action((title: string, options: { target?: string; from?: string; json?: boolean }) => {
      const source = currentProject(root);
      const revision =
        options.target === "workbench"
          ? (executingToolPin(distributionRoot(root)) ?? declaredToolPin(root))?.revision
          : undefined;
      const body = options.from
        ? readBoundedFile(options.from, feedbackLimit, "feedback evidence").toString("utf8")
        : undefined;
      addFeedback(
        title,
        {
          source,
          ...(revision ? { revision } : {}),
          ...(options.target === undefined ? {} : { target: options.target }),
          ...(body === undefined ? {} : { body }),
        },
        !!options.json,
      );
    });
  feedback
    .command("export")
    .description("Write a portable JSON feedback report with its existing ID")
    .argument("<id>", "Feedback ID")
    .action((id: string) => {
      exportFeedback(id);
    });
  feedback
    .command("import")
    .description("Store a feedback export in the local inbox")
    .argument("<file>", "Exported JSON report")
    .option("--json", "Print the feedback ID and stored path")
    .action((path: string, options: { json?: boolean }) => {
      importFeedback(readBoundedFile(path, 8 * feedbackLimit, "feedback export").toString("utf8"), !!options.json);
    });
  feedback
    .command("resolve")
    .description("Record acceptance or rejection and the reason")
    .argument("<id>", "Feedback ID")
    .argument("<disposition>", "accepted or rejected")
    .argument("<explanation>", "One-line resolution reason")
    .option("--record <reference>", "Resulting record", collect, [])
    .action((id: string, disposition: string, explanation: string, options: { record: string[] }) => {
      resolveFeedback(root, id, disposition, explanation, options.record);
    });
}
