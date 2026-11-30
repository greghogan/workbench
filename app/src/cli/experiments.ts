import type { Command } from "commander";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import {
  changeExperimentStatus,
  experimentReference,
  experimentResults,
  readExperiment,
} from "../core/experiments/experiment-workflow.js";
import {
  approveExperimentProtocol,
  discardExperimentDraft,
  protocolState,
  experimentProtocolSummaries,
  readExperimentProtocol,
  saveExperimentDraft,
} from "../core/experiments/experiment-plans.js";
import { taskDigest } from "../core/tasks/task-model.js";
import { currentProject, readProjects, selectProject } from "../core/projects/project-configuration.js";
import { rootOf } from "../core/projects/project-context.js";
import { scan } from "../core/records/record-files.js";
import { registerCommand } from "./commands.js";
import { reviewInteractively } from "./review.js";
import { terminalAvailable } from "./terminal/terminal-choice.js";

export function registerExperimentCommands(program: Command, root: string): void {
  const command = registerCommand(program, "experiment")
    .description("Plan experiments, approve protocols, and review completed results")
    .option("--project <id>", "Owning project scope")
    .option("--json", "Print experiment records as JSON");
  const reference = (value: string, action: Command) =>
    experimentReference(
      root,
      value,
      action.optsWithGlobals<{ project?: string }>().project ??
        (value.includes(":") ? undefined : currentProject(root)),
    );
  const protocolReference = (value: string, action: Command) => {
    if (!value.includes("experiment/")) return reference(value, action);
    const scope = action.optsWithGlobals<{ project?: string }>().project;
    if (!value.includes(":")) return `${currentProject(root, scope)}:${value}`;
    if (scope && value.split(":")[0] !== scope)
      throw new Error(`Experiment ${value} conflicts with --project ${scope}`);
    return value;
  };
  command.action(() => {
    const requested = command.opts<{ project?: string }>().project;
    const project = requested ? selectProject(root, requested).id : undefined;
    const records = readProjects(root)
      .filter((item) => !project || item.id === project)
      .flatMap((item) =>
        scan(rootOf(root, item), "EXP").map((file) => readExperiment(root, `${item.id}:EXP-${file.number}`)),
      );
    const summaries = experimentProtocolSummaries(
      root,
      records
        .filter((record) => !record.archived && record.metadata.status === "Planned")
        .map((record) => ({ id: record.reference, read: () => record.contents })),
    );
    const byId = new Map(summaries.map((item) => [item.reference, item]));
    const rows = records.map((record) => {
      const summary = byId.get(record.reference);
      return { ...record, state: summary ? protocolState(summary) : record.metadata.status };
    });
    const drafts = summaries
      .filter((item) => item.draft && (!project || item.scope === project))
      .map((item) => ({ ...item, state: protocolState(item) }));
    const entries = [...rows, ...drafts];
    if (command.opts<{ json?: boolean }>().json) console.log(JSON.stringify(entries, null, 2));
    else for (const entry of entries) console.log(entry.reference + " " + entry.state);
  });
  command
    .command("discard")
    .description("Discard an unpublished experiment draft")
    .argument("<reference>")
    .requiredOption("--yes", "Confirm deletion of this draft")
    .action((value: string, _options: unknown, action: Command) => {
      const selected = protocolReference(value, action);
      const view = readExperimentProtocol(root, selected);
      discardExperimentDraft(root, selected, taskDigest(view.contents));
    });
  command
    .command("show")
    .description("Read an experiment and its metadata")
    .argument("<reference>")
    .option("--json", "Print the record and metadata as JSON")
    .action((value: string, _options: unknown, action: Command) => {
      const record = value.includes("experiment/")
        ? readExperimentProtocol(root, protocolReference(value, action))
        : readExperiment(root, reference(value, action));
      console.log(
        action.optsWithGlobals<{ json?: boolean }>().json ? JSON.stringify(record, null, 2) : record.contents,
      );
    });
  command
    .command("edit")
    .description("Replace the protocol of a named experiment draft")
    .argument("<reference>")
    .requiredOption("--protocol <path>", "Markdown protocol")
    .action(async (value: string, options: { protocol: string }, action: Command) => {
      const selected = protocolReference(value, action);
      const draft = readExperimentProtocol(root, selected);
      await saveExperimentDraft(root, selected, taskDigest(draft.contents), readFileSync(options.protocol, "utf8"));
    });
  command
    .command("approve")
    .description("Review and approve a protocol in the terminal")
    .argument("<reference>")
    .action(async (value: string, _options: unknown, action: Command) => {
      if (!terminalAvailable())
        throw new Error("Protocol approval requires an interactive terminal or the Reviews page");
      const selected = protocolReference(value, action);
      const plan = readExperimentProtocol(root, selected);
      if (!plan.ready) throw new Error("Complete the experiment protocol before requesting approval");
      console.log(plan.presented);
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      try {
        if (!/^(?:y|yes)$/i.test((await prompt.question("Approve this experiment protocol? [y/N] ")).trim())) return;
      } finally {
        prompt.close();
      }
      console.log(`Approved protocol for ${approveExperimentProtocol(root, selected, plan.digest)}.`);
    });
  for (const [name, status] of [
    ["start", "Running"],
    ["replan", "Planned"],
  ] as const)
    command
      .command(name)
      .description(name === "start" ? "Start or resume an experiment" : "Return an experiment to planning")
      .argument("<reference>")
      .action((value: string, _options: unknown, action: Command) => {
        changeExperimentStatus(root, reference(value, action), status);
      });
  command
    .command("finish")
    .description("Record a completed experiment's conclusion and retain it for human review")
    .argument("<reference>")
    .requiredOption("--result <result>", "Accepted, Rejected or Inconclusive")
    .action((value: string, options: { result: string }, action: Command) => {
      const result = experimentResults.find((item) => item.toLowerCase() === options.result.toLowerCase());
      if (!result) throw new Error("Choose Accepted, Rejected or Inconclusive");
      changeExperimentStatus(root, reference(value, action), result);
    });
  command
    .command("accept")
    .argument("<reference>")
    .description("Review completed results and supporting files, independently of the candidate conclusion")
    .action(async (value: string, _options: unknown, action: Command) => {
      if (!terminalAvailable())
        throw new Error("Human outcome review requires an interactive terminal or the experiment page");
      const experiment = readExperiment(root, reference(value, action));
      if (!experimentResults.some((result) => result === experiment.metadata.status))
        throw new Error("Finish the experiment before reviewing its outcome");
      await reviewInteractively(root, experiment.path);
    });
  for (const action of command.commands) action.option("--project <id>", "Owning project scope");
}
