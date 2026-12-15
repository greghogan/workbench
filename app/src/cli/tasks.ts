import { taskFileChanges } from "../core/tasks/supporting-file-changes.js";
import { runGate } from "../core/execution/checks/check-gates.js";
import { workingReviewTree } from "../core/git/git-snapshot.js";
import { CheckState, writeDiagnosticText } from "../core/diagnostics/diagnostics.mjs";
import type { TaskCheckEvidence } from "../core/tasks/task-implementations.js";
import { taskDisposition, applyTaskDisposition } from "../core/tasks/task-disposition.js";
import { changeWorkQueue } from "../core/tasks/planning/plan-transfer.js";
import { createPatch } from "diff";
import { InvalidInput } from "../core/runtime/input-errors.js";
import { approvedExperiments } from "../core/experiments/experiment-plans.js";
import { experimentReference } from "../core/experiments/experiment-workflow.js";
import { workReference } from "../core/tasks/planning/work-plans.js";
import { retireTaskReviews, retirementHint } from "../core/tasks/task-review-retirement.js";
import { registerTaskPlanCommands } from "./task-plans.js";
import { registerTaskDecisionCommands } from "./task-decisions.js";
import { Option, type Command } from "commander";
import { terminalTable } from "../core/diagnostics/terminal-table.js";
import { safeOutput } from "../core/diagnostics/terminal-output.js";
import { currentProject, selectProject } from "../core/projects/project-configuration.js";
import { taskStatuses, terminalTask, type TaskStatus } from "../core/records/record-document.js";
import type { TaskRecord } from "../core/tasks/task-model.js";
import { readTaskGraph, taskReference, type TaskNode } from "../core/tasks/task-model.js";
import { inspectTaskQueue, type TaskBlocker, TaskReadiness, type QueueChange } from "../core/tasks/task-queue.js";
import { authorizeProjectReview, changeTaskStatus, replanTask } from "../core/tasks/task-service.js";
import { latestTaskReviews, taskPlanFiles, taskReviewedVersion } from "../core/tasks/task-approvals.js";
import { registerCommand } from "./commands.js";

interface TaskOptions {
  json?: boolean;
  all?: boolean;
  ready?: boolean;
  status?: TaskStatus;
  project?: string;
}
export function registerTaskCommands(program: Command, root: string): void {
  const tasks = registerCommand(program, "task")
    .description("Inspect task hierarchy and record plan approval or outcome acceptance")
    .option("--json", "Print structured task and readiness information")
    .option("--all", "Include accepted and canceled tasks")
    .option("--ready", "List approved tasks whose prerequisites are implemented")
    .option("--project <id>", "Resolve short references in this project scope")
    .addOption(new Option("--status <state>", "Select a shared task state").choices(taskStatuses));
  const reference = (value: string, command: Command) =>
    taskReference(
      root,
      value,
      command.optsWithGlobals<TaskOptions>().project ?? (value.includes(":") ? undefined : currentProject(root)),
    );
  tasks.action((options: TaskOptions) => {
    const graph = readTaskGraph(root),
      all = graph.tasks,
      readiness = TaskReadiness.inspect(root, graph);
    const scope = options.project ? selectProject(root, options.project).id : undefined;
    const selected = all.filter(
      (task) =>
        (!scope || task.reference.startsWith(scope + ":")) &&
        (options.status
          ? task.metadata.status === options.status
          : (options.all ?? false) || !terminalTask.has(task.metadata.status)) &&
        (!options.ready || readiness.blockers(task).length === 0),
    );
    const rows: {
      reference: string;
      title: string;
      depth: number;
      status: TaskStatus;
      parent?: string;
      dependencies: string[];
      execution?: string;
      implementation?: TaskRecord["implementation"];
      ready: boolean;
      blockers: TaskBlocker[];
    }[] = [];
    const walk = (nodes: TaskNode[], depth = 0) => {
      for (const { task, children } of nodes) {
        const blockers = readiness.blockers(task),
          entry = readiness.entries.get(task.reference);
        rows.push({
          reference: task.reference,
          title: task.title,
          depth,
          status: task.metadata.status,
          ...(task.parent ? { parent: task.parent } : {}),
          dependencies: task.dependencies,
          ...(entry ? { execution: entry.state } : {}),
          ...(task.implementation ? { implementation: task.implementation } : {}),
          ready: blockers.length === 0,
          blockers,
        });
        walk(children, depth + 1);
      }
    };
    walk(graph.forest(selected));
    if (options.json) console.log(JSON.stringify(rows, null, 2));
    else
      console.log(
        terminalTable(
          ["TASK", "STATE", "LOCAL", "TITLE", "READINESS"],
          rows.map((task) => [
            task.reference,
            task.status,
            task.execution ?? "",
            "  ".repeat(task.depth) + task.title,
            task.ready ? "Ready" : task.blockers.map((item) => item.message).join("; "),
          ]),
        ),
      );
  });
  tasks
    .command("retire-reviews")
    .argument("<reference>")
    .description("Preview retiring local decisions after a task number was reused in rewritten history")
    .option("--apply <token>", "Archive the previewed evidence and start the replacement with no inherited decisions")
    .action((value: string, options: { apply?: string }, command: Command) => {
      const report = retireTaskReviews(root, reference(value, command), options.apply);
      console.log(JSON.stringify(report, null, 2));
    });
  tasks
    .command("show")
    .description("Read a task or its diff since human review")
    .argument("<reference>")
    .option("--json", "Print the record and metadata as JSON")
    .option("--diff", "Show changes since the most recent approval or acceptance")
    .action((value: string, options: { diff?: boolean }, command: Command) => {
      const task = readTaskGraph(root).require(reference(value, command));
      const hint = retirementHint(task);
      if (options.diff) {
        if (hint) writeDiagnosticText(hint);
        const decision = latestTaskReviews(root).get(task.reference);
        const prior = decision && taskReviewedVersion(root, task, decision);
        if (!prior) throw new InvalidInput("The previous task review contents are unavailable");
        console.log(createPatch(task.reference, prior.contents, task.contents));
        for (const file of taskFileChanges(prior.files, taskPlanFiles(root, task), (file) => file.contents))
          console.log(`${file.change}: ${file.name}`);
        return;
      }
      console.log(
        command.optsWithGlobals<TaskOptions>().json
          ? JSON.stringify(
              {
                reference: task.reference,
                title: task.title,
                ...task.metadata,
                digest: task.reviewDigest ?? task.digest,
                approval: task.approval,
                reviewGuidance: hint,
                contents: task.contents,
                ...(task.implementation ? { implementation: task.implementation } : {}),
              },
              null,
              2,
            )
          : task.contents +
              (hint ? "\n" + hint + "\n" : "") +
              (task.implementation
                ? `\nImplementation evidence at ${task.implementation.baseline}\nSource checkout: ${task.implementation.checkout}\nVerified: ${task.implementation.verified}\n${task.implementation.evidence}\n`
                : ""),
      );
    });
  registerTaskDecisionCommands(tasks, root, (value, command) =>
    workReference(
      root,
      value,
      command.optsWithGlobals<TaskOptions>().project ?? (value.includes(":") ? undefined : currentProject(root)),
    ),
  );
  for (const [name, status, description] of [
    ["replan", "Planned", "Return a task for plan approval after pausing any active work"],
    ["cancel", "Canceled", "Cancel a task while retaining its record"],
  ] as const) {
    const command = tasks
      .command(name)
      .description(description)
      .argument("<reference>")
      .option("--expected <sha256>", "Reject a task changed since inspection");
    if (name === "cancel") command.option("--reason <text>", "Reason for canceling work");
    command.action((value: string, options: { expected?: string; reason?: string }, command: Command) => {
      const id = reference(value, command);
      if (status === "Planned") replanTask(root, id, options.expected);
      else changeTaskStatus(root, id, status, options.expected, false, options.reason);
      if (command.optsWithGlobals<TaskOptions>().json) console.log(JSON.stringify({ reference: id, status }));
      else console.log(`${id}: ${status}`);
    });
  }
  tasks
    .command("authorize-review")
    .description("Record the developer's explicit request to queue a scoped project review")
    .argument("<reference>")
    .requiredOption("--expected <digest>", "Task version containing the requested scope")
    .action((value: string, options: { expected: string }, command: Command) => {
      const id = reference(value, command);
      authorizeProjectReview(root, id, options.expected);
      if (command.optsWithGlobals<TaskOptions>().json)
        console.log(JSON.stringify({ reference: id, source: "developer-requested-review" }));
      else console.log(`${id}: queued at the developer's request`);
    });
  for (const kind of ["delete", "revert"] as const)
    tasks
      .command(kind)
      .description(
        kind === "delete"
          ? "Preview removal of an unpublished task's unmixed commit suffix"
          : "Preview an inverse change retaining the original task history",
      )
      .argument("<reference>")
      .option("--reason <text>", "Reason for reverting the task")
      .option("--apply", "Confirm the inspected operation")
      .option("--expected <digest>", "Digest from the operation preview")
      .action((value: string, options: { apply?: boolean; expected?: string; reason?: string }, command: Command) => {
        const selected = reference(value, command);
        if (options.apply) {
          if (!options.expected) throw new InvalidInput("Inspect the operation, then supply --expected");
          const recovery = applyTaskDisposition(root, {
            reference: selected,
            kind,
            reason: options.reason ?? "",
            expected: options.expected,
          });
          console.log(
            command.optsWithGlobals<TaskOptions>().json
              ? JSON.stringify({ reference: selected, kind, recovery })
              : `${kind === "delete" ? "Removed unpublished task commits" : "Staged inverse changes; verify and accept the revised outcome"}. Recovery: ${recovery}`,
          );
        } else {
          const plan = taskDisposition(root, selected, kind, options.reason);
          console.log(
            command.optsWithGlobals<TaskOptions>().json
              ? JSON.stringify(plan, null, 2)
              : `${plan.reference}: ${kind}\n${plan.commits.map((revision) => revision.slice(0, 12)).join("\n")}\n\n${plan.updates.map((file) => file.path).join("\n")}\n\n${plan.problems.join("\n\n")}\n\nOperation digest: ${plan.digest}`,
          );
        }
      });
  tasks
    .command("recover")
    .description("Resume a prepared task deletion or inverse change")
    .action(() => {
      console.log(`Task operation recovered. Recovery: ${applyTaskDisposition(root, { recover: true })}`);
    });
  registerTaskPlanCommands(tasks, root);
  for (const command of tasks.commands) {
    command.option("--project <id>", "Resolve short references in this project scope");
    if (!command.options.some((option) => option.attributeName() === "json"))
      command.option("--json", "Print the resulting task state as JSON");
  }

  const queue = registerCommand(program, "queue")
    .description("Manage this checkout's local task execution queue")
    .option("--json", "Print the queue and dependency readiness")
    .option("--project <id>", "Resolve short references in this project scope")
    .option("--ready", "Show approved tasks with satisfied prerequisites");
  const inspect = (options: TaskOptions, startedReference?: string) => {
    const state = inspectTaskQueue(root, approvedExperiments(root));
    const { path } = state;
    const byReference = new Map(state.entries.map((entry) => [entry.reference, entry]));
    const entries = options.ready
      ? state.ready.flatMap((reference) => byReference.get(reference) ?? [])
      : state.entries;
    if (options.json) console.log(JSON.stringify({ ...state, startedReference, entries }, null, 2));
    else {
      if (startedReference) console.log("Started " + startedReference);
      console.log(path ? `Local queue (${safeOutput(path)})` : "Local queue");
      console.log(
        terminalTable(
          ["ORDER", "TASK", "LOCAL", "TITLE", "NEXT ACTION", "WORK", "ACCEPTANCE"],
          entries.map((entry) => [
            String(entry.position),
            entry.reference,
            entry.state,
            entry.title,
            entry.nextAction,
            entry.ready ? "Ready" : entry.blockers.map((item) => item.message).join("; "),
            entry.acceptanceReady === undefined
              ? ""
              : entry.acceptanceReady
                ? "Ready"
                : (entry.acceptanceBlockers?.map((item) => item.message).join("; ") ?? ""),
          ]),
        ),
      );
    }
  };
  const queueReference = (value: string, command: Command) =>
    (command.name() === "move" && /^(?:[^:]+:)?EXP-/.test(value) ? experimentReference : workReference)(
      root,
      value,
      command.optsWithGlobals<TaskOptions>().project ?? (value.includes(":") ? undefined : currentProject(root)),
    );
  const mutate = async (change: QueueChange, command: Command) => {
    const { startedReference } = await changeWorkQueue(root, change);
    inspect(command.optsWithGlobals<TaskOptions>(), startedReference);
  };
  queue.action((options: TaskOptions) => {
    inspect(options);
  });
  queue
    .command("add")
    .argument("<references...>")
    .description("Restore approved work to the local execution queue")
    .action((values: string[], _options: unknown, command: Command) => {
      return mutate({ action: "add", references: values.map((value) => queueReference(value, command)) }, command);
    });
  queue
    .command("move")
    .description("Reorder a task or experiment without changing its progress")
    .argument("<reference>")
    .option("--before <reference>", "Place before another queued task")
    .option("--after <reference>", "Place after another queued task")
    .action((value: string, options: { before?: string; after?: string }, command: Command) => {
      return mutate(
        {
          action: "move",
          reference: queueReference(value, command),
          ...(options.before ? { before: queueReference(options.before, command) } : {}),
          ...(options.after ? { after: queueReference(options.after, command) } : {}),
        },
        command,
      );
    });
  for (const [name, description] of [
    ["remove", "Remove an inactive task from this queue"],
    ["start", "Claim a ready task for implementation"],
    ["release", "Return local progress to queued and revoke its evidence"],
  ] as const)
    queue
      .command(name)
      .description(description)
      .argument("<reference>")
      .action((value: string, _options: unknown, command: Command) => {
        return mutate({ action: name, reference: queueReference(value, command) }, command);
      });
  queue
    .command("implemented")
    .description("Record verified implementation pending human acceptance")
    .argument("<reference>")
    .requiredOption("--evidence <text>", "Verification performed and its outcome")
    .option("--check", "Run the configured commit checks and attach their passed results")
    .action(async (value: string, options: { evidence: string; check?: boolean }, command: Command) => {
      const reference = queueReference(value, command);
      const change: Extract<QueueChange, { action: "implemented" }> = {
        action: "implemented",
        reference,
        detail: options.evidence,
      };
      if (options.check) {
        const sourceTree = workingReviewTree(root);
        const reports: TaskCheckEvidence["reports"] = [];
        let inputs: string | undefined;
        await runGate(
          root,
          "check",
          { stage: "commit", environment: "native" },
          {
            report: (result) => {
              if (result.status !== CheckState.Passed || !result.finished || !result.checks.length) return;
              if (result.checks.some(({ status }) => status !== CheckState.Passed)) return;
              reports.push({
                id: result.id,
                finished: result.finished,
                ...(result.reused ? { reused: result.reused.verified } : {}),
                checks: result.checks.map(({ name, role, root, environment }) => ({ name, role, root, environment })),
              });
            },
            fingerprint: (key) => {
              inputs = key;
            },
          },
        );
        if (!inputs || !reports.length)
          throw new InvalidInput("The configured commit check selection produced no verified results");
        change.checks = { sourceTree, inputs, platform: process.platform + "-" + process.arch, reports };
      }
      await mutate(change, command);
    });
  queue
    .command("block")
    .description("Suspend a task with an explicit blocking reason")
    .argument("<reference>")
    .argument("<reason>")
    .action((value: string, detail: string, _options: unknown, command: Command) => {
      return mutate({ action: "block", reference: queueReference(value, command), detail }, command);
    });
  for (const command of queue.commands)
    command
      .option("--project <id>", "Resolve short references in this project scope")
      .option("--json", "Print the resulting queue and readiness as JSON");
}
