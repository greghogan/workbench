import type { RecoveryLink } from "../projects/recovery.js";
import type { ComponentChildren } from "preact";
import { renderToString } from "preact-render-to-string";
import { mutationForm } from "./action-forms.js";
import { Route } from "../routes/routes.js";
import { routeURL } from "../routes/locations.js";
import { basename } from "node:path";
import { projectName } from "../../core/projects/project-hierarchy.js";
import { recordPresentations, recordTypes } from "../../core/records/record-metadata.js";
import { breadcrumbs, type PageTrail } from "./breadcrumbs.js";
import { headerSearch, workbenchBrand } from "./components.js";
import { pageDocument } from "./page-document.js";
import { projectPath } from "../routes/project-paths.js";
import { sourceNavigation } from "./source-navigation.js";
import { sourceQuery, sourceURL } from "../routes/sources.js";
import { workspaceProblemText } from "../workspace/workspace-problem.js";
import type { ViewContext, PageKey, SearchType } from "../workspace/view-context.js";
import { type TaskLifecycle } from "../../core/tasks/task-workflow.js";
interface PageOptions extends PageTrail {
  readingRevision?: string | undefined;
  search?: { query: string; type: SearchType };
  taskStatus?: TaskLifecycle;
  decision?: string;
  workflowList?: "plans" | "work" | "reviews";
}

function workspaceProjectName(context: ViewContext): string {
  return context.rootName || (context.projectName ?? basename(context.root));
}

export function workspaceTitlePrefix(context: ViewContext): string {
  const root = workspaceProjectName(context);
  const selected = context.selectedProject;
  const scope = selected && projectName(selected);
  return scope && scope !== root ? `${root} · ${scope}` : root;
}

function workspaceNavigation(context: ViewContext, active: PageKey, taskStatus?: TaskLifecycle) {
  const records = context.selectedRecords;
  const pending = context.pendingReviews;
  const navigation = (path: string, label: string, type: PageKey, count?: number) => (
    <a class="nav-item" href={sourceURL(context, path)} aria-current={active === type ? "page" : undefined}>
      <span>{label}</span>
      {count !== undefined && <span class="nav-count">{String(count)}</span>}
    </a>
  );
  const recordNavigation = recordTypes
    .filter((type) => !context.selection || type === "CHARTER" || type === "ADR")
    .map((type) =>
      navigation(
        type === "CHARTER" ? Route.Charters : "/records?type=" + type,
        recordPresentations[type].label,
        type,
        records.filter((record) => record.type === type).length,
      ),
    );
  const nav = (
    <nav aria-label="Main navigation">
      <div class="nav-group">
        <p class="nav-group-label">Workflow</p>
        {!context.selection &&
          navigation(Route.Plans, "Plans", "plans", context.workflowPlans.length + context.experimentDrafts.length)}
        {!context.selection && navigation(Route.Work, "Work", "work", context.workCount)}
        {navigation(Route.Reviews, "Reviews", "review", pending)}
      </div>
      <div class="nav-group">
        <p class="nav-group-label">Records</p>
        {recordNavigation}
      </div>
    </nav>
  );
  const name = workspaceProjectName(context);
  const projectControl =
    context.basePath || context.demonstration ? (
      <a class="project-switch" href="/projects" title={context.root}>
        <span class="project-switch-name">{name}</span>
        {context.demonstration && <span class="badge">Demonstration</span>}
        <span class="project-switch-action">
          Switch project <span aria-hidden="true">↗</span>
        </span>
      </a>
    ) : (
      <div class="project-context">
        <strong>{name}</strong>
      </div>
    );
  return { nav, source: sourceNavigation(context, active, taskStatus), projectControl };
}

export function renderWorkspaceNavigation(context: ViewContext, active: PageKey, taskStatus?: TaskLifecycle): string {
  const { nav, source, projectControl } = workspaceNavigation(context, active, taskStatus);
  return renderToString(
    <>
      {source}
      {nav}
      <header class="topbar">{projectControl}</header>
    </>,
  );
}

export function shell(
  context: ViewContext,
  title: string,
  active: PageKey,
  body: ComponentChildren,
  options: PageOptions = {},
): string {
  const { nav, source, projectControl } = workspaceNavigation(context, active, options.taskStatus);
  return pageDocument({
    project: workspaceTitlePrefix(context),
    title: title + (context.demonstration ? " · Demonstration" : ""),
    attributes: {
      "data-project-base": context.basePath ?? "",
      "data-events-url": routeURL(Route.Events, {
        ...sourceQuery(context),
        ...(options.decision ? { decision: options.decision } : {}),
        ...(options.workflowList ? { workflow: options.workflowList } : {}),
      }),
      "data-review-status-url": routeURL(Route.ReviewStatus, context.reviewTarget ?? {}),
      "data-reading-navigation-url": routeURL(Route.ReviewStatus, {
        ...sourceQuery(context),
        navigation: active,
        ...(options.taskStatus ? { task_status: options.taskStatus } : {}),
      }),
      "data-compatibility-status-url": routeURL(Route.ReviewStatus, { compatibility: "1" }),
      "data-revision": context.revision,
      ...(options.readingRevision === undefined ? {} : { "data-reading-revision": options.readingRevision }),
      "data-workspace-problem": context.problem,
    },
    contents: (
      <>
        <aside class="sidebar">
          {workbenchBrand()}
          {source}
          {nav}
          <div class="sidebar-foot">
            <span class="file-path" title="Project directory">
              {context.root}
            </span>
          </div>
        </aside>
        <div class="workspace">
          <header class="topbar">
            {projectControl}
            {headerSearch(options.search, context.selection)}
          </header>
          <aside id="live-status" aria-live="polite" tabIndex={-1} hidden={!context.problem}>
            <span>{context.problem ? workspaceProblemText(context.problem) : ""}</span>
            <a href={projectPath(context.requestLocation ?? Route.Charters)}>Refresh</a>
            {mutationForm({
              action: Route.WorkspaceRetry,
              fields: {},
              csrf: context.csrf,
              context,
              children: () => <button type="submit">Retry refresh</button>,
            })}
          </aside>
          <main id="main" tabIndex={-1}>
            <output class="muted reading-status" data-reading-status=""></output>
            <textarea aria-label="Agent instruction" rows={3} data-reading-manual-copy="" readOnly hidden />

            <div class="page-heading">
              {breadcrumbs(context, options)}
              <h1>{title}</h1>
            </div>

            {body}
          </main>
          <output id="workflow-notice" class="sr-only" aria-live="polite"></output>
        </div>
      </>
    ),
  });
}
export function requestUnavailablePage(message: string, recovery?: RecoveryLink): string {
  return pageDocument({
    title: "Request unavailable",
    interactive: false,
    contents: (
      <main id="main" tabIndex={-1}>
        <h1>Request unavailable</h1>
        <p>{message}</p>
        <p>
          <a href={recovery?.href ?? projectPath("/")}>{recovery?.label ?? "Return to the workspace"}</a>
        </p>
      </main>
    ),
  });
}
