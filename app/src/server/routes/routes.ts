import { encodeReviewResource } from "../../core/review/review-workflow.js";
import { inventorySections, type InventorySection } from "../cache/inventory-protocol.js";
import { recordTypes } from "../../core/records/record-metadata.js";
import type { BrowserRecord } from "../../core/records/record-service.js";
import type { TaskStatus } from "../../core/records/record-document.js";
import { taskLifecycles, type TaskLifecycle } from "../../core/tasks/task-workflow.js";
import { taskDispositionKinds, type TaskDispositionKind } from "../../core/tasks/task-disposition.js";
import type { DocumentView, ViewState, ReviewView } from "./navigation-state.js";
import { InvalidInput } from "../../core/runtime/input-errors.js";
import { ActionEffect, WebAction } from "../../core/diagnostics/diagnostics.mjs";
import type { Confirmation, ReviewTarget } from "../review/review-request.js";
import type { PageKey } from "../workspace/view-context.js";
export const toolchainSortFields = ["tool", "pins", "projects", "size"] as const;
export const Route = {
  Projects: "/projects",
  Caches: "/caches",
  CacheHosts: "/caches/hosts",
  CacheHostAction: "/caches/hosts/action",
  ToolchainPins: "/caches/toolchains",
  ToolchainUpstream: "/caches/toolchains/upstream",
  Inventory: "/inventory",
  ProjectAdd: "/projects/add",
  ProjectRemove: "/projects/remove",
  CachePrepare: "/caches/prepare",
  CacheKeep: "/caches/keep",
  CacheUnused: "/caches/unused",
  CacheRecover: "/caches/recover",
  CleanupApply: "/cleanup/apply",
  Cleanup: "/cleanup",
  Demonstration: "/demonstration",
  Charters: "/",
  NewCharter: "/charter/new",
  CreateCharter: "/actions/charter-create",
  WorkspaceRetry: "/actions/workspace-retry",
  ComparisonChoice: "/actions/comparison-choice",
  Record: "/records/:id",
  Records: "/records",
  Plans: "/plans",
  Work: "/work",
  Reviews: "/reviews",
  TaskHistory: "/records/:id/history",
  Plan: "/plans/:id",
  PlanFile: "/plans/:id/files",
  PlanSave: "/actions/plan-save",
  PlanRename: "/actions/plan-rename",
  PlanApprove: "/actions/plan-approve",
  ApprovalRequest: "/actions/approval-request",
  TaskState: "/actions/task-state",
  QueueChange: "/actions/task-queue",
  Review: "/review",
  History: "/history",
  HistoryFile: "/history/file",
  PlanCancel: "/actions/plan-cancel",
  PlanDelete: "/actions/plan-delete",
  TaskDisposition: "/actions/task-disposition",
  TaskOperation: "/task-operation",
  ReviewStatus: "/review-status",
  PolicyResolution: "/actions/policy-resolution",
  ReviewFile: "/review-file",
  Collections: "/collections",
  Proposal: "/collection-proposal",
  CitationDocument: "/records/:id/document",
  CitationOriginal: "/records/:id/original",
  CitationOriginalContent: "/records/:id/original/content",
  File: "/records/:id/files",
  Metrics: "/metrics",
  Events: "/events",
  Style: "/assets/style.css",
  Client: "/assets/client.js",
  Diagrams: "/assets/diagrams.html",
  Favicon: "/favicon.ico",
  Save: "/actions/save",
  Approve: "/actions/approve",
  ReviewPrepare: "/actions/review-prepare",
  DocumentReview: "/actions/document-review",
  Apply: "/actions/collection-apply",
  Preview: "/actions/collection-preview",
} as const;
export type Route = (typeof Route)[keyof typeof Route];

const recordTemplates = {
  [Route.Record]: Route.Record,
  [Route.TaskHistory]: Route.TaskHistory,
  [Route.Plan]: Route.Plan,
  [Route.PlanFile]: Route.PlanFile,
  [Route.Review]: Route.Record + Route.Review,
  [Route.File]: Route.File,
  [Route.CitationDocument]: Route.CitationDocument,
  [Route.CitationOriginal]: Route.CitationOriginal,
  [Route.CitationOriginalContent]: Route.CitationOriginalContent,
} as const;
function recordMatch(path: string): { route: Route; encoded: string } | undefined {
  const encoded = path.split("/")[2];
  if (!encoded) return;
  for (const [route, template] of Object.entries(recordTemplates))
    if (template.replace(":id", encoded) === path) return { route: route as Route, encoded };
  return;
}
/** Identity belongs in the resource path; query parameters retain explicit view choices. */
export function routePath(route: Route, parameters: URLSearchParams): string {
  if (!Object.hasOwn(recordTemplates, route)) return route;
  const template = recordTemplates[route as keyof typeof recordTemplates];
  const id = parameters.get("id");
  if (!id) {
    if (route === Route.Review) return route;
    throw new InvalidInput("Select a record identity");
  }
  parameters.delete("id");
  return template.replace(":id", encodeReviewResource(id));
}
/** Resolve resource identity and validate query fields at the request boundary, once. */
export function decodeRequest(path: string, parameters: URLSearchParams): DecodedRoute | undefined {
  const match = recordMatch(path),
    route = match?.route ?? knownRoute(path);
  if (route === "unknown") return;
  if (!match) {
    if (route === Route.Review && parameters.has("id"))
      throw new InvalidInput("Record identity belongs in the resource path");
    return decodeRoute(route, parameters);
  }
  if (parameters.has("id")) throw new InvalidInput("Repeated record identity");
  const values = new URLSearchParams(parameters);
  try {
    values.set("id", decodeURIComponent(match.encoded));
  } catch {
    throw new InvalidInput("Invalid encoded record identity");
  }
  return decodeRoute(route, values);
}

export interface SourceQuery {
  collection?: string;
  scope?: string;
  all?: "1";
}
export interface WorkflowQuery extends SourceQuery {
  phase?: "plans" | "work" | "agent" | "approvals" | "reviews";
  after?: string;
  before?: string;
  through?: string;
  cursor_revision?: string;
  task_windows?: string;
}
export interface RouteQueries {
  [Route.Style]: { v?: string };
  [Route.Client]: { v?: string };
  [Route.Diagrams]: { v?: string };
  [Route.Events]: SourceQuery & {
    decision?: string;
    workflow?: "plans" | "work" | "reviews";
    view?: "projects" | "caches";
  };
  [Route.Plans]: WorkflowQuery;
  [Route.Work]: WorkflowQuery;
  [Route.Reviews]: WorkflowQuery & { collection_applied?: string };
  [Route.Plan]: SourceQuery & {
    id: string;
    view?: "read" | "changes" | "edit" | "delete" | "cancel";
  };
  [Route.PlanFile]: SourceQuery & {
    workflow?: "1";
    id: string;
    path: string;
    version?: "approved";
    download?: "1" | "0";
    image?: string;
  };
  [Route.Charters]: SourceQuery;
  [Route.Projects]: { refresh?: "1"; "refresh-sizes"?: "1" };
  [Route.Inventory]: CacheWindowQuery & { view?: "projects" | "caches"; project?: string; owner?: string };
  [Route.Record]: SourceQuery &
    Omit<ViewState, "view"> & { id: string; saved?: "1"; workflow?: "1"; view?: DocumentView; status?: TaskLifecycle };
  [Route.TaskHistory]: SourceQuery & {
    id: string;
    workflow?: "1";
    commit?: string;
    path?: string;
    context?: string;
    load?: "1";
    batch?: string;
    tip?: string;
    offset?: string;
  };
  [Route.Records]: SourceQuery & {
    type?: BrowserRecord["type"] | "";
    status?: TaskLifecycle;
    q?: string;
    after?: string;
    through?: string;
    before?: string;
    cursor_revision?: string;
    parent?: string;
    task_windows?: string;
    attention?: "1";
  };
  [Route.History]: SourceQuery & {
    commit?: string;
    task?: string;
    view?: "files";
    path?: string;
    context?: string;
    load?: "1";
    batch?: string;
  };
  [Route.TaskOperation]: SourceQuery & {
    id: string;
    kind: TaskDispositionKind | "cancel" | "delete-plan";
    workflow?: "1";
    reason?: string;
    file?: string;
  };
  [Route.HistoryFile]: { commit: string; path: string; side: "before" | "after"; image?: "1" };
  [Route.ReviewStatus]: SourceQuery & {
    id?: string;
    path?: string;
    compatibility?: "1";
    document?: string;
    storage?: "plan" | "working";
    documents?: string;
    navigation_revision?: string;
    navigation?: PageKey;
    task_status?: TaskLifecycle;
  };
  [Route.Review]: SourceQuery & {
    compatibility?: "1";
    fromCommit?: string;
    id?: string;
    attachment?: string;
    path?: string;
    view?: ReviewView;
  };
  [Route.NewCharter]: { project: string };
  [Route.Collections]: SourceQuery;
  [Route.Proposal]: SourceQuery & { token: string };
  [Route.Cleanup]: { token: string };
  [Route.CitationDocument]: { id: string; source: string; download?: "1" | "0" };
  [Route.CitationOriginal]: { id: string; source: string; download?: "1" | "0"; images?: "1" | "0" };
  [Route.CitationOriginalContent]: { id: string; source: string; images?: "1" | "0" };
  [Route.File]: SourceQuery & {
    workflow?: "1";
    id: string;
    path: string;
    download?: "1" | "0";
    blob?: string;
    image?: string;
  };
  [Route.ReviewFile]: { path: string; digest: string; side?: "before" | "after" };
  [Route.ToolchainPins]: {
    expand?: string;
    sort?: (typeof toolchainSortFields)[number];
    order?: "asc" | "desc";
  };
  [Route.ToolchainUpstream]: { tools?: string };
  [Route.CacheHosts]: { project?: string; host?: string; dependencies?: "1" };
  [Route.Caches]: CacheWindowQuery & { project?: string; owner?: string; refresh?: "1"; "refresh-sizes"?: "1" };
}
interface CacheWindowQuery {
  section?: InventorySection;
  offset?: string;
}
export const queueOperations = ["move-before", "move-after"] as const;
export type QueueOperation = (typeof queueOperations)[number];
type EmptyFields = Record<string, never>;
type CacheTarget = { project: string; unlisted?: never } | { unlisted: string; project?: never };
export interface MutationFields {
  [Route.PolicyResolution]: {
    policy_digest: string;
    finding: string;
    decision: "approve" | "dismiss";
    reviewed: "yes";
  };
  [Route.PlanSave]: { reference: string; expected: string };
  [Route.PlanRename]: { reference: string; expected: string };
  [Route.PlanApprove]: { reference: string; expected: string; intent?: "revise" };
  [Route.PlanCancel]: { reference: string; expected: string };
  [Route.PlanDelete]: { reference: string; expected: string };
  [Route.TaskDisposition]: {
    reference: string;
    expected: string;
    kind: TaskDispositionKind | "delete-plan";
    reason: string;
    confirmPublished?: "1";
  };
  [Route.ApprovalRequest]: { reference: string; expected: string; intent: "request" | "defer" };
  [Route.TaskState]: { reference: string; expected: string; state: TaskStatus };
  [Route.QueueChange]: { operation: QueueOperation; reference: string; target: string; expected: string };
  [Route.WorkspaceRetry]: EmptyFields;
  [Route.ComparisonChoice]: { mode: "auto" | "split" | "unified"; destination: string };
  [Route.Save]: { id: string; expected: string };
  [Route.CreateCharter]: { project: string };
  [Route.Approve]: {
    path: string;
    digest: string;
    review_commit?: string;
    review_from_commit?: string;
    review_task?: string;
    reviewed: "yes";
  };
  [Route.ReviewPrepare]: {
    path: string;
    review_view?: ReviewView;
    expected?: string;
    record_view?: "read" | "changes";
    workflow?: "1";
  };
  [Route.Preview]: EmptyFields;
  [Route.Apply]: { token: string; reviewed: "yes"; accept_all?: "yes" | "no" };
  [Route.ProjectAdd]: EmptyFields;
  [Route.ProjectRemove]: { project: string };
  [Route.CachePrepare]: CacheTarget & { root?: string };
  [Route.CacheKeep]: { identity: string; keep: "yes" | "no" };
  [Route.CacheHostAction]:
    | { mode: "refresh" | "preview"; project: string; host: string; dependencies: string }
    | { mode: "apply"; token: string };
  [Route.CacheUnused]: EmptyFields;
  [Route.CacheRecover]: { directory: string };
  [Route.CleanupApply]: { token: string };
  [Route.Demonstration]: EmptyFields;
}

export const toolchainUpstreamQueryLimit = 2048;

type QueryDecoder = (value: string) => string;
const bounded =
  (maximum: number): QueryDecoder =>
  (value) => {
    if (value.length > maximum || value.includes("\0")) throw new InvalidInput("Invalid route parameter");
    return value;
  };
const oneOf =
  (choices: readonly string[]): QueryDecoder =>
  (value) => {
    if (!choices.includes(value)) throw new InvalidInput("Unknown route parameter value");
    return value;
  };
const workflowQuery = {
  collection: bounded(1024),
  scope: bounded(1024),
  all: oneOf(["1"]),
  phase: oneOf(["plans", "work", "agent", "approvals", "reviews"]),
  after: bounded(4096),
  before: bounded(4096),
  through: bounded(4096),
  cursor_revision: bounded(1024),
  task_windows: bounded(65536),
};
interface RouteContract {
  scope: "global" | "project";
  methods: readonly ["GET"] | readonly ["GET", "HEAD"] | readonly ["POST"];
  query: Record<string, QueryDecoder>;
  action?: { operation: WebAction; effect: ActionEffect };
  operation?: string;
}
type RouteContracts = {
  [R in Route]: Omit<RouteContract, "query" | "methods" | "operation" | "action"> &
    (
      | { methods: readonly ["GET"] | readonly ["GET", "HEAD"]; action?: never; operation?: string }
      | {
          methods: readonly ["POST"];
          action: NonNullable<RouteContract["action"]>;
          scope: "project";
          operation?: never;
        }
      | { methods: readonly ["POST"]; action?: never; operation: string }
    ) & {
      query: R extends keyof RouteQueries
        ? { [K in keyof RouteQueries[R]]-?: QueryDecoder }
        : Record<string, QueryDecoder>;
    };
};
const contracts = {
  [Route.TaskOperation]: {
    scope: "project",
    methods: ["GET"],
    query: {
      scope: bounded(1024),
      collection: bounded(1024),
      all: oneOf(["1"]),
      id: bounded(1024),
      kind: oneOf([...taskDispositionKinds, "cancel", "delete-plan"]),
      workflow: oneOf(["1"]),
      reason: bounded(16384),
      file: bounded(4096),
    },
  },
  [Route.HistoryFile]: {
    scope: "project",
    methods: ["GET"],
    query: { commit: bounded(1024), path: bounded(4096), side: oneOf(["before", "after"]), image: oneOf(["1"]) },
  },
  [Route.PlanCancel]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Task, effect: ActionEffect.Applied },
  },
  [Route.PlanDelete]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Task, effect: ActionEffect.Applied },
  },
  [Route.TaskDisposition]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Task, effect: ActionEffect.Applied },
  },
  [Route.History]: {
    scope: "project",
    methods: ["GET"],
    query: {
      commit: bounded(1024),
      task: bounded(1024),
      view: oneOf(["files"]),
      path: bounded(4096),
      context: bounded(4096),
      load: oneOf(["1"]),
      batch: bounded(16),
      scope: bounded(1024),
      collection: bounded(1024),
      all: oneOf(["1"]),
    },
  },
  [Route.TaskHistory]: {
    scope: "project",
    methods: ["GET"],
    query: {
      id: bounded(1024),
      workflow: oneOf(["1"]),
      commit: bounded(1024),
      path: bounded(4096),
      context: bounded(4096),
      load: oneOf(["1"]),
      batch: bounded(16),
      tip: bounded(1024),
      offset: bounded(16),
      scope: bounded(1024),
      collection: bounded(1024),
      all: oneOf(["1"]),
    },
  },
  [Route.ReviewPrepare]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.ReviewPrepare, effect: ActionEffect.Applied },
  },
  [Route.PolicyResolution]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.PolicyResolution, effect: ActionEffect.Applied },
  },
  [Route.Plan]: {
    scope: "project",
    methods: ["GET"],
    query: {
      id: bounded(1024),
      view: oneOf(["read", "changes", "edit", "delete", "cancel"]),
      collection: bounded(1024),
      scope: bounded(1024),
      all: oneOf(["1"]),
    },
  },
  [Route.PlanFile]: {
    scope: "project",
    methods: ["GET"],
    query: {
      workflow: oneOf(["1"]),
      scope: bounded(1024),
      collection: bounded(1024),
      all: oneOf(["1"]),
      id: bounded(1024),
      path: bounded(4096),
      version: oneOf(["approved"]),
      download: oneOf(["1", "0"]),
      image: bounded(64),
    },
  },
  [Route.PlanSave]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Save, effect: ActionEffect.Applied },
  },
  [Route.PlanRename]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Save, effect: ActionEffect.Applied },
  },
  [Route.PlanApprove]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Task, effect: ActionEffect.Applied },
  },
  [Route.Plans]: { scope: "project", methods: ["GET"], query: workflowQuery },
  [Route.Work]: { scope: "project", methods: ["GET"], query: workflowQuery },
  [Route.Reviews]: {
    scope: "project",
    methods: ["GET"],
    query: { ...workflowQuery, collection_applied: bounded(1024) },
  },
  [Route.ApprovalRequest]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Task, effect: ActionEffect.Applied },
  },
  [Route.TaskState]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Task, effect: ActionEffect.Applied },
  },
  [Route.QueueChange]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Queue, effect: ActionEffect.Applied },
  },
  [Route.Projects]: {
    scope: "global",
    methods: ["GET"],
    query: { refresh: oneOf(["1"]), "refresh-sizes": oneOf(["1"]) },
  },
  [Route.CacheHosts]: {
    scope: "global",
    methods: ["GET"],
    query: { project: bounded(1024), host: bounded(1024), dependencies: oneOf(["1"]) },
  },
  [Route.CacheHostAction]: { operation: "cache.hosts", scope: "global", methods: ["POST"], query: {} },
  [Route.Caches]: {
    scope: "global",
    methods: ["GET"],
    query: {
      section: oneOf(inventorySections),
      offset: bounded(10),
      project: bounded(1024),
      owner: bounded(1024),
      refresh: oneOf(["1"]),
      "refresh-sizes": oneOf(["1"]),
    },
  },
  [Route.ToolchainPins]: {
    scope: "global",
    methods: ["GET"],
    query: {
      expand: bounded(100),
      sort: oneOf(toolchainSortFields),
      order: oneOf(["asc", "desc"]),
    },
  },
  [Route.ToolchainUpstream]: {
    scope: "global",
    methods: ["GET"],
    query: { tools: bounded(toolchainUpstreamQueryLimit) },
  },
  [Route.Inventory]: {
    scope: "global",
    methods: ["GET"],
    query: {
      section: oneOf(inventorySections),
      offset: bounded(10),
      view: oneOf(["projects", "caches"]),
      project: bounded(1024),
      owner: bounded(1024),
    },
  },
  [Route.ProjectAdd]: { operation: "project.add", scope: "global", methods: ["POST"], query: {} },
  [Route.ProjectRemove]: { operation: "project.remove.preview", scope: "global", methods: ["POST"], query: {} },
  [Route.CachePrepare]: { operation: "cache.clear.preview", scope: "global", methods: ["POST"], query: {} },
  [Route.CacheKeep]: { operation: "cache.keep", scope: "global", methods: ["POST"], query: {} },
  [Route.CacheUnused]: { operation: "cache.unused.preview", scope: "global", methods: ["POST"], query: {} },
  [Route.CacheRecover]: { operation: "cache.clear.preview", scope: "global", methods: ["POST"], query: {} },
  [Route.CleanupApply]: { operation: "cache.cleanup.apply", scope: "global", methods: ["POST"], query: {} },
  [Route.Cleanup]: { scope: "global", methods: ["GET"], query: { token: bounded(1024) } },
  [Route.Demonstration]: { operation: "demonstration.open", scope: "global", methods: ["POST"], query: {} },
  [Route.Charters]: {
    scope: "project",
    methods: ["GET"],
    query: { collection: bounded(1024), scope: bounded(1024), all: oneOf(["1"]) },
  },
  [Route.NewCharter]: { scope: "project", methods: ["GET"], query: { project: bounded(1024) } },
  [Route.CreateCharter]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.CreateCharter, effect: ActionEffect.Applied },
  },
  [Route.DocumentReview]: { operation: "review.document", scope: "project", methods: ["POST"], query: {} },
  [Route.WorkspaceRetry]: { operation: "workspace.retry", scope: "project", methods: ["POST"], query: {} },
  [Route.ComparisonChoice]: { operation: "comparison.choice", scope: "project", methods: ["POST"], query: {} },
  [Route.Record]: {
    scope: "project",
    methods: ["GET"],
    query: {
      workflow: oneOf(["1"]),
      collection: bounded(1024),
      scope: bounded(1024),
      all: oneOf(["1"]),
      id: bounded(1024),
      saved: oneOf(["1"]),
      status: oneOf(taskLifecycles),
      view: oneOf(["read", "changes", "edit"]),
      baseline: oneOf(["reviewed", "upstream"]),
    },
  },
  [Route.Records]: {
    scope: "project",
    methods: ["GET"],
    query: {
      collection: bounded(1024),
      scope: bounded(1024),
      all: oneOf(["1"]),
      type: oneOf(["", ...recordTypes]),
      status: oneOf(taskLifecycles),
      q: bounded(512),
      after: bounded(8192),
      through: bounded(8192),
      before: bounded(8192),
      cursor_revision: bounded(1024),
      parent: bounded(1024),
      task_windows: bounded(32768),
      attention: oneOf(["1"]),
    },
  },
  [Route.ReviewStatus]: {
    scope: "project",
    methods: ["GET"],
    query: {
      compatibility: oneOf(["1"]),
      id: bounded(1024),
      path: bounded(4096),
      document: bounded(4096),
      storage: oneOf(["plan", "working"]),
      documents: bounded(8192),
      navigation_revision: bounded(64),
      navigation: oneOf(["", ...recordTypes, "records", "review", "collections", "plans", "work"]),
      task_status: oneOf(taskLifecycles),
      scope: bounded(1024),
      collection: bounded(1024),
      all: oneOf(["1"]),
    },
  },
  [Route.Review]: {
    scope: "project",
    methods: ["GET"],
    query: {
      compatibility: oneOf(["1"]),
      id: bounded(1024),
      attachment: bounded(4096),
      path: bounded(4096),
      fromCommit: bounded(64),
      view: oneOf(["diff", "previous", "current"]),
      collection: bounded(1024),
      scope: bounded(1024),
      all: oneOf(["1"]),
    },
  },
  [Route.ReviewFile]: {
    scope: "project",
    methods: ["GET"],
    query: {
      path: bounded(4096),
      digest: bounded(1024),
      side: oneOf(["before", "after"]),
    },
  },
  [Route.Collections]: {
    scope: "project",
    methods: ["GET"],
    query: { collection: bounded(1024), scope: bounded(1024), all: oneOf(["1"]) },
  },
  [Route.Proposal]: {
    scope: "project",
    methods: ["GET"],
    query: { token: bounded(1024), collection: bounded(1024), scope: bounded(1024), all: oneOf(["1"]) },
  },
  [Route.CitationOriginal]: {
    scope: "project",
    methods: ["GET", "HEAD"],
    query: { id: bounded(1024), source: bounded(4096), download: oneOf(["1", "0"]), images: oneOf(["1", "0"]) },
  },
  [Route.CitationOriginalContent]: {
    scope: "project",
    methods: ["GET", "HEAD"],
    query: { id: bounded(1024), source: bounded(4096), images: oneOf(["1", "0"]) },
  },
  [Route.CitationDocument]: {
    scope: "project",
    methods: ["GET", "HEAD"],
    query: { id: bounded(1024), source: bounded(4096), download: oneOf(["1", "0"]) },
  },
  [Route.File]: {
    scope: "project",
    methods: ["GET"],
    query: {
      workflow: oneOf(["1"]),
      scope: bounded(1024),
      collection: bounded(1024),
      all: oneOf(["1"]),
      id: bounded(1024),
      path: bounded(4096),
      download: oneOf(["1", "0"]),
      blob: bounded(64),
      image: bounded(64),
    },
  },
  [Route.Metrics]: { scope: "project", methods: ["GET"], query: {} },
  [Route.Events]: {
    scope: "project",
    methods: ["GET"],
    query: {
      scope: bounded(1024),
      collection: bounded(1024),
      all: oneOf(["1"]),
      decision: bounded(1024),
      workflow: oneOf(["plans", "work", "reviews"]),
      view: oneOf(["projects", "caches"]),
    },
  },
  [Route.Style]: { scope: "global", methods: ["GET", "HEAD"], query: { v: bounded(64) } },
  [Route.Client]: { scope: "global", methods: ["GET", "HEAD"], query: { v: bounded(64) } },
  [Route.Diagrams]: { scope: "global", methods: ["GET", "HEAD"], query: { v: bounded(64) } },
  [Route.Favicon]: { scope: "global", methods: ["GET"], query: {} },
  [Route.Save]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Save, effect: ActionEffect.Applied },
  },
  [Route.Approve]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Review, effect: ActionEffect.Applied },
  },
  [Route.Apply]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Apply, effect: ActionEffect.Applied },
  },
  [Route.Preview]: {
    scope: "project",
    methods: ["POST"],
    query: {},
    action: { operation: WebAction.Preview, effect: ActionEffect.Prepared },
  },
} as const satisfies RouteContracts;

export const routeContracts: RouteContracts = contracts;
export function allowsMethod(contract: RouteContract, method: string | undefined): boolean {
  return contract.methods.some((allowed) => allowed === method);
}

type HubAction = {
  [R in Route]: (typeof contracts)[R] extends { scope: "global"; methods: readonly ["POST"] } ? R : never;
}[Route];

export function isHubAction(route: Route | "unknown"): route is HubAction {
  if (route === "unknown") return false;
  const contract = routeContracts[route];
  return contract.scope === "global" && contract.methods[0] === "POST";
}

export function knownRoute(path: string): Route | "unknown" {
  const resource = recordMatch(path);
  if (resource) return resource.route;
  return Object.values(Route).find((route) => route === path && !route.includes(":id")) ?? "unknown";
}

/** Drop extra query keys on reads while applying the route's normal validation to retained values. */
export function cleanBrowserLocation(url: URL, method: string | undefined): string | undefined {
  if ((method !== "GET" && method !== "HEAD") || !url.search) return;
  const route = knownRoute(url.pathname);
  if (route === "unknown" || !allowsMethod(routeContracts[route], method)) return;
  const fields = routeContracts[route].query;
  let query: URLSearchParams | undefined;
  for (const name of url.searchParams.keys())
    if (!Object.hasOwn(fields, name)) (query ??= new URLSearchParams(url.searchParams)).delete(name);
  if (!query) return;
  decodeRequest(url.pathname, query);
  return url.pathname + (query.size ? "?" + query.toString() : "") + url.hash;
}

export function routeScope(path: string): "global" | "project" {
  const route = knownRoute(path.split(/[?#]/, 1)[0] ?? path);
  return route === "unknown" ? (path.startsWith("/assets/") ? "global" : "project") : routeContracts[route].scope;
}
export function actionDefinition(path: string) {
  const route = knownRoute(path);
  return route === "unknown" ? undefined : routeContracts[route].action;
}
export type RouteQuery<R extends Route> = R extends keyof RouteQueries
  ? Partial<RouteQueries[R]>
  : Record<string, never>;
export type DecodedRoute = { [R in Route]: { route: R; query: RouteQuery<R> } }[Route];
export function decodeRoute(route: Route, parameters: URLSearchParams): DecodedRoute {
  // The contract validates each field; this assertion connects that runtime boundary to its mapped route type.
  return { route, query: decodeRouteQuery(route, parameters) } as DecodedRoute;
}
export function sourceSelection(query: DecodedRoute["query"]): {
  id?: string;
  path?: string;
  collection?: string;
  scope?: string;
  all?: string;
} {
  return Object.fromEntries(
    Object.entries(query).filter(([key]) => ["id", "path", "collection", "scope", "all"].includes(key)),
  );
}
export function decodeRouteQuery<R extends keyof RouteQueries>(
  route: R,
  parameters: URLSearchParams,
): Partial<RouteQueries[R]>;
export function decodeRouteQuery(route: Route, parameters: URLSearchParams): Record<string, string>;
export function decodeRouteQuery(route: Route, parameters: URLSearchParams): Record<string, string> {
  const result: Record<string, string> = {};
  const fields = routeContracts[route].query;
  for (const name of parameters.keys())
    if (!Object.hasOwn(fields, name)) throw new InvalidInput(`Unknown route parameter: ${name}`);
  for (const [name, decode] of Object.entries(routeContracts[route].query)) {
    const values = parameters.getAll(name);
    if (values.length > 1) throw new InvalidInput(`Repeated route parameter: ${name}`);
    const value = values[0];
    if (value !== undefined) result[name] = decode(value);
  }
  return result;
}
export interface ActionResult {
  redirect: string;
  operation: WebAction;
  effect: ActionEffect;
  finalization?: string[];
  destination:
    | { kind: "direct" }
    | { kind: "workflow"; approved?: string }
    | { kind: "prepared"; target: ReviewTarget }
    | { kind: "policy" }
    | { kind: "accepted"; reference: string }
    | ({ kind: "confirmed"; path: string } & Confirmation);
}

export function routeOperation(path: string): string {
  const route = knownRoute(path);
  if (route === "unknown") return WebAction.Unknown;
  const contract = routeContracts[route];
  return contract.operation ?? contract.action?.operation ?? WebAction.Unknown;
}
