import { cancelPlan, deletePlan } from "../../core/tasks/planning/plan-disposition.js";
import {
  applyTaskDisposition,
  deleteUnstartedTaskPlan,
  previewTaskDisposition,
  taskDispositionKinds,
} from "../../core/tasks/task-disposition.js";
import { wakeFinalization, type ActiveFinalizations } from "../../core/git/finalization-requests.js";
import { renamePlan } from "../../core/tasks/planning/plan-rename.js";
import { changeWorkQueue } from "../../core/tasks/planning/plan-transfer.js";
import { planIdentity, parsePlanReference } from "../../core/tasks/planning/plan-model.js";
import { savePlanDraft } from "../../core/tasks/planning/planning-operations.js";
import { readPlan } from "../../core/tasks/planning/planning-store.js";
import {
  discardExperimentDraft,
  isExperimentProtocolReference,
  saveExperimentDraft,
} from "../../core/experiments/experiment-plans.js";
import { readWorkGraph } from "../../core/tasks/planning/work-plans.js";
import { phaseForLifecycle, TaskPhase } from "../../core/tasks/task-workflow.js";
import { recordURL, routeURL } from "../routes/locations.js";
import { CompatibilityDecision } from "../../core/collections/policy-findings.js";
import { randomBytes } from "node:crypto";
import { CollectionOperation, WebAction } from "../../core/diagnostics/diagnostics.mjs";
import { createCharter, saveRecord } from "../../core/records/record-service.js";
import { createReviewRunner, type ReviewRunner } from "../review/review-worker.js";
import { runCollectionWorker } from "./collection-runner.js";
import type { CollectionApplication, CollectionRequest } from "./collection-service.js";
import { WebError } from "../http/errors.js";
import { decodeCollectionRequest, type CollectionPreview } from "./protocol.js";
import { Route, actionDefinition, queueOperations, type ActionResult } from "../routes/routes.js";
import { reviewConfirmation, reviewSource, type ReviewTarget } from "../review/review-request.js";
import { changeApprovalRequest } from "../../core/tasks/task-service.js";
import { TaskReadiness, readTaskQueue, type QueueChange } from "../../core/tasks/task-queue.js";
import { taskStatuses } from "../../core/records/record-document.js";
import type { ProcessLock } from "../../core/storage/process-lock.js";
import { ReviewVersions } from "../review/review-versions.js";

interface Proposal {
  request: CollectionRequest;
  plan: CollectionPreview;
  created: number;
}
/** Own admitted review and collection work and short-lived previews; shutdown drains work before dropping previews. */
export class WebActions {
  readonly reviews = new ReviewVersions();
  private readonly operations = new Map<Promise<unknown>, "review" | "collection">();
  private readonly finalizations: ActiveFinalizations = new Map();
  private closed = false;
  private readonly applications = new Map<string, CollectionApplication>();
  application(id: string): CollectionApplication | undefined {
    return this.applications.get(id);
  }
  private readonly proposals = new Map<string, Proposal>();
  constructor(
    private readonly root: string,
    private readonly runner: typeof runCollectionWorker = (root, operation, request, expected) =>
      runCollectionWorker(root, operation, request, expected, cliPath, bundleOwner),
    private readonly reviewRunner: ReviewRunner = createReviewRunner(root),
    private readonly cliPath?: string,
    private readonly bundleOwner?: ProcessLock,
  ) {}
  setDecisionOpen(open: boolean): void {
    if (!this.closed) this.reviewRunner.setDecisionOpen?.(open);
  }
  private readonly starting = new Set<Promise<void>>();
  resumeFinalization = async (root = this.root, gitOperationFinished = false): Promise<void> => {
    if (this.closed) return;
    const work = wakeFinalization(root, this.finalizations, this.cliPath, this.bundleOwner, gitOperationFinished);
    this.starting.add(work);
    try {
      await work;
    } finally {
      this.starting.delete(work);
    }
  };
  get activeOperations(): number {
    return this.operations.size;
  }
  get activeCollections(): number {
    return [...this.operations.values()].filter((kind) => kind === "collection").length;
  }
  private prune() {
    for (const [key, value] of this.proposals)
      if (Date.now() - value.created > 15 * 60 * 1000) this.proposals.delete(key);
  }
  proposal(token: string): Proposal {
    this.prune();
    const saved = this.proposals.get(token);
    if (!saved)
      throw new WebError(409, "Collection preview expired; prepare a fresh preview", {
        recovery: { href: routeURL(Route.Collections, {}), label: "Return to collections" },
      });
    return saved;
  }
  private async operation<T>(kind: "review" | "collection", start: () => Promise<T>): Promise<T> {
    const work = start();
    this.operations.set(work, kind);
    try {
      return await work;
    } finally {
      this.operations.delete(work);
    }
  }
  async run(
    path: string,
    form: URLSearchParams,
    preparation?: ReviewTarget,
    reviewTiming?: (timing: import("../review/review-worker.js").ReviewWorkerTiming) => void,
  ): Promise<ActionResult> {
    const definition = actionDefinition(path);
    if (!definition) throw new WebError(404, "Action not found.");
    if (this.closed) throw new WebError(503, "record operations are stopping");
    if (this.operations.size)
      throw new WebError(409, "another review or collection operation is in progress; wait for it to finish");
    const result = (redirect: string, destination: ActionResult["destination"] = { kind: "direct" }): ActionResult => ({
      redirect,
      ...definition,
      destination,
    });
    const workflow = (redirect: string) => result(redirect, { kind: "workflow" });
    switch (path) {
      case Route.ReviewPrepare: {
        if (!preparation) throw new WebError(400, "resolve a record before preparing review");
        await this.operation("review", () =>
          this.reviewRunner({
            root: this.root,
            operation: WebAction.ReviewPrepare,
            path: preparation.path,
            ...(preparation.task ? { task: preparation.task } : {}),
          }),
        );
        if (preparation.task)
          return workflow(
            recordURL(preparation.task.reference, {
              ...(preparation.workflow ? { workflow: preparation.workflow } : {}),
              ...(preparation.recordView ? { view: preparation.recordView } : {}),
            }),
          );
        return result(
          routeURL(Route.Review, {
            path: preparation.path,
            ...(preparation.view ? { view: preparation.view } : {}),
          }),
          { kind: "prepared", target: preparation },
        );
      }
      case Route.PolicyResolution: {
        const outcome = Object.values(CompatibilityDecision).find((value) => value === form.get("decision"));
        if (
          !outcome ||
          form.get("reviewed") !== "yes" ||
          !/^[a-f0-9]{64}$/.test(form.get("policy_digest") ?? "") ||
          !/^[a-f0-9]{64}$/.test(form.get("finding") ?? "")
        )
          throw new WebError(400, "Select the exact compatibility finding and its review decision");
        await this.operation("review", () =>
          this.reviewRunner({
            root: this.root,
            operation: WebAction.PolicyResolution,
            policyDigest: form.get("policy_digest") ?? "",
            finding: form.get("finding") ?? "",
            outcome,
          }),
        );
        return result(routeURL(Route.Review, { compatibility: "1" }), { kind: "policy" });
      }

      case Route.PlanCancel:
        cancelPlan(
          this.root,
          parsePlanReference(form.get("reference") ?? ""),
          form.get("expected") ?? "",
          form.get("reason") ?? "",
        );
        return workflow(routeURL(Route.Plan, { id: form.get("reference") ?? "" }));
      case Route.PlanDelete: {
        const reference = form.get("reference") ?? "";
        if (isExperimentProtocolReference(reference)) {
          discardExperimentDraft(this.root, reference, form.get("expected") ?? "");
          return workflow(Route.Plans);
        }
        const identity = parsePlanReference(form.get("reference") ?? ""),
          plan = readPlan(this.root, identity);
        deletePlan(this.root, identity, form.get("expected") ?? "");
        return workflow(
          plan.document?.metadata.status === "Approved" && plan.approval?.current ? Route.Work : Route.Plans,
        );
      }
      case Route.TaskDisposition: {
        if (form.get("kind") === "delete-plan") {
          deleteUnstartedTaskPlan(this.root, form.get("reference") ?? "", form.get("expected") ?? "");
          return workflow(Route.Plans);
        }
        const kind = taskDispositionKinds.find((item) => item === form.get("kind"));
        if (!kind) throw new WebError(400, "Select deletion, cancellation, or reversion");
        const reference = form.get("reference") ?? "",
          graph = readWorkGraph(this.root),
          task = graph.require(reference),
          phase = phaseForLifecycle(new TaskReadiness(graph, readTaskQueue(this.root)).state(task).lifecycle);
        const reason = form.get("reason") ?? "";
        const observation =
          kind === "cancel-remove"
            ? (await previewTaskDisposition(this.root, reference, kind, reason)).observation
            : undefined;
        applyTaskDisposition(this.root, {
          reference: form.get("reference") ?? "",
          kind,
          reason,
          expected: form.get("expected") ?? "",
          confirmPublished: form.get("confirmPublished") === "1",
          ...(observation ? { observation } : {}),
        });
        return workflow(
          kind !== "delete"
            ? recordURL(reference, kind === "revert" ? { workflow: "1" } : {})
            : phase === TaskPhase.Plans
              ? Route.Plans
              : phase === TaskPhase.Work
                ? Route.Work
                : phase === TaskPhase.Reviews
                  ? Route.Reviews
                  : routeURL(Route.Records, { type: "TSK" }),
        );
      }
      case Route.PlanRename: {
        const identity = parsePlanReference(form.get("reference") ?? ""),
          target = planIdentity(identity.scope, form.get("name") ?? "");
        renamePlan(this.root, identity, target, form.get("expected") ?? "");
        return workflow(routeURL(Route.Plan, { id: target.reference, scope: target.scope }));
      }
      case Route.PlanSave:
      case Route.PlanApprove: {
        const reference = form.get("reference") ?? "",
          expected = form.get("expected") ?? "";
        if (!expected) throw new WebError(400, "Supply the inspected plan version");
        const experiment = isExperimentProtocolReference(reference);
        if (path === Route.PlanApprove) {
          const revise = form.get("intent") === "revise";
          const decision = await this.operation("review", () =>
            this.reviewRunner({
              root: this.root,
              operation: "plan-decision",
              reference,
              expected,
              revise,
            }),
          );
          if (decision?.timing) reviewTiming?.(decision.timing);
          if (experiment) return workflow(Route.Reviews);
          if (!revise) return workflow(Route.Work);
        } else if (experiment) {
          await saveExperimentDraft(this.root, reference, form.get("contents") ?? "", expected);
          return workflow(routeURL(Route.Plan, { id: reference, scope: reference.split(":")[0] ?? "" }));
        } else {
          savePlanDraft(this.root, parsePlanReference(reference), form.get("contents") ?? "", { expected });
        }
        const identity = parsePlanReference(reference);
        return workflow(routeURL(Route.Plan, { id: identity.reference, scope: identity.scope }));
      }

      case Route.ApprovalRequest: {
        const intent = form.get("intent");
        if (intent !== "request" && intent !== "defer") throw new WebError(400, "Choose request or defer");
        const expected = form.get("expected");
        if (!expected) throw new WebError(400, "Supply the inspected plan version");
        changeApprovalRequest(this.root, form.get("reference") ?? "", intent === "request", expected);
        return workflow(intent === "request" ? Route.Reviews : Route.Plans);
      }
      case Route.TaskState: {
        const reference = form.get("reference") ?? "",
          expected = form.get("expected") ?? "",
          selected = form.get("state");
        if (!expected) throw new WebError(400, "Supply the reviewed record version");
        const state = taskStatuses.find((state) => state === selected);
        if (!state) throw new WebError(400, "Unknown task state");

        const decision = await this.operation("review", () =>
          this.reviewRunner({
            root: this.root,
            operation: WebAction.Task,
            reference,
            expected,
            state,
            reason: form.get("reason") ?? "",
          }),
        );
        if (decision?.timing) reviewTiming?.(decision.timing);
        const finalization = decision?.finalization ?? [];
        if (state === "Accepted")
          return {
            finalization,
            ...result(Route.Reviews, {
              kind: "accepted",
              reference,
            }),
          };
        if (state === "Approved")
          return { finalization, ...result(Route.Work, { kind: "workflow", approved: reference }) };
        return { finalization, ...workflow(recordURL(reference, state === "Planned" ? { workflow: "1" } : {})) };
      }
      case Route.QueueChange: {
        const operation = queueOperations.find((operation) => operation === form.get("operation")),
          reference = form.get("reference") ?? "",
          target = form.get("target") ?? "";
        let change: QueueChange;
        if (operation === "move-before") change = { action: "move", reference, before: target };
        else if (operation === "move-after") change = { action: "move", reference, after: target };
        else throw new WebError(400, "Unknown queue operation");
        if (!form.get("expected")) throw new WebError(400, "Supply the queue version");
        await changeWorkQueue(this.root, change, form.get("expected") ?? "");
        return workflow(Route.Work);
      }
      case Route.CreateCharter: {
        const id = createCharter(
          this.root,
          form.get("project") ?? "",
          form.get("contents") ?? "",
          form.get("human_written") === "yes",
        );
        return result(recordURL(id, { saved: "1" }));
      }
      case Route.Save: {
        const id = form.get("id") ?? "";
        if (!id || !form.has("expected") || !form.has("contents"))
          throw new WebError(400, "select a record and supply its expected version and contents");
        saveRecord(
          this.root,
          id,
          form.get("expected") ?? "",
          form.get("contents") ?? "",
          form.get("human_written") === "yes",
        );
        return result(recordURL(id, { saved: "1" }));
      }
      case Route.Approve: {
        if (form.get("reviewed") !== "yes") throw new WebError(400, "explicit human review confirmation is required");
        if (!form.get("path") || !form.get("digest"))
          throw new WebError(400, "select a file version and its review digest");
        const path = form.get("path") ?? "",
          presentation = reviewConfirmation(form);
        const { commit } = presentation;
        const presented = this.reviews.get(path, form.get("digest") ?? "", presentation, reviewSource(form));
        const humanWritten = form.get("human_written") === "yes";
        if (presented.version.change.charter && !humanWritten)
          throw new WebError(400, "Confirm human authorship of the displayed charter");

        const decision = await this.operation("review", () =>
          this.reviewRunner({
            root: this.root,
            operation: WebAction.Review,
            version: presented.version,
            ...(commit ? { commit } : {}),
            digest: form.get("digest") ?? "",
            humanWritten,
          }),
        );
        if (decision?.timing) reviewTiming?.(decision.timing);
        return {
          finalization: decision?.finalization ?? [],
          ...result(commit ? routeURL(Route.History, { commit }) : Route.Reviews, {
            kind: "confirmed",
            path,
            ...presentation,
          }),
        };
      }
      case Route.Preview: {
        const id = form.get("id");
        const request = decodeCollectionRequest({
          source: form.get("source") ?? "",
          commit: form.get("commit") ?? "",
          collection: form.get("collection") ?? ".",
          visibility: form.get("visibility"),
          ...(id ? { id } : {}),
        });
        if (
          process.env.WORKBENCH_DEMONSTRATION_ROOT === this.root &&
          (request.source !== process.env.WORKBENCH_DEMONSTRATION_SOURCE ||
            request.commit !== process.env.WORKBENCH_DEMONSTRATION_COMMIT)
        )
          throw new WebError(400, "The demonstration only acquires its bundled offline collection");
        const plan = await this.operation("collection", () =>
          this.runner(this.root, CollectionOperation.Preview, request, undefined),
        );
        if (!plan || !("digest" in plan)) throw new Error("collection preview was not produced");
        if (Buffer.byteLength(JSON.stringify(plan)) > 8 * 1024 * 1024)
          throw new WebError(413, "collection preview exceeds 8 MiB; inspect it using the CLI");
        this.prune();
        const token = randomBytes(24).toString("hex");
        if (this.proposals.size >= 8) {
          const oldest = this.proposals.keys().next().value;
          if (oldest) this.proposals.delete(oldest);
        }
        this.proposals.set(token, { request, plan, created: Date.now() });
        return result(
          `/collection-proposal?token=${token}${form.get("record_source") ? `&collection=${encodeURIComponent(form.get("record_source") ?? "")}` : ""}`,
        );
      }
      case Route.Apply: {
        if (form.get("reviewed") !== "yes")
          throw new WebError(400, "explicit human approval of the collection proposal is required");
        const token = form.get("token") ?? "",
          saved = this.proposal(token);
        const choice = form.get("accept_all");
        if (choice !== null && choice !== "yes" && choice !== "no")
          throw new WebError(400, "Unknown collection acceptance choice");
        if (choice === "yes" && saved.request.id)
          throw new WebError(400, "Review adaptations when updating an existing collection");
        const applied = await this.operation("collection", () =>
          this.runner(
            this.root,
            CollectionOperation.Apply,
            { ...saved.request, ...(choice === "yes" ? { acceptAll: true } : {}) },
            saved.plan.digest,
          ),
        );
        if (!applied || !("issues" in applied) || applied.id !== saved.plan.pin.id)
          throw new Error("Collection application result is unavailable; inspect the current project files");
        if (this.applications.size >= 16) {
          const oldest = this.applications.keys().next().value;
          if (oldest) this.applications.delete(oldest);
        }
        this.applications.set(applied.id, applied);
        this.proposals.delete(token);
        return result(routeURL(Route.Reviews, { collection_applied: applied.id }));
      }
      default:
        throw new WebError(404, "Action not found.");
    }
  }
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.operations.keys()]);
    await Promise.allSettled(this.starting);
    while (this.finalizations.size) await Promise.all([...this.finalizations.values()].map((run) => run.finished));
    await this.reviewRunner.close?.();
    this.reviews.clear();
    this.proposals.clear();
    this.applications.clear();
  }
}
