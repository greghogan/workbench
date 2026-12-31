import { imageHash, imageHolders } from "../../core/artifacts/image-contract.js";
import { WebError } from "../http/errors.js";
import { cell } from "./cache-quantity.js";
import { ProjectCacheRow } from "./project-cache-row.js";
import type { ProjectDirectoryView } from "../projects/project-directory.js";
import type { RecoveryLink } from "../projects/recovery.js";
import { formatBytes } from "../../core/runtime/byte-size.js";
import type { ComponentChildren, JSX } from "preact";
import { renderToString } from "preact-render-to-string";

import { projectPathComparison, type RegisteredProject } from "../../core/projects/project-registry.js";
import { cacheQuantity as quantity } from "../cache/cache-quantity.js";
import {
  cacheRowKey as key,
  cacheMeasurement,
  projectCacheViews,
  InventoryIndex,
  ownershipAccountingUnknown,
} from "../cache/cache-view-model.js";
import { badge, submitButton, workbenchBrand } from "./components.js";
import type { InventoryPatch, InventorySection } from "../cache/inventory-protocol.js";
import { mutationForm } from "./action-forms.js";
import { Route } from "../routes/routes.js";
import { routeURL } from "../routes/locations.js";
import type { InventoryView } from "../cache/inventory-service.js";
import type { OverviewService } from "../cache/overview-service.js";
import { emptyInventory } from "../cache/cache-inventory.js";
import { pageDocument } from "./page-document.js";
import type { ProjectReviewCount } from "../projects/project-reviews.js";
import { cacheOperations } from "../../core/storage/cache-operation-contract.js";
import { systemSignOutPath } from "../http/browser-auth.js";
import type { SetupFinding } from "../../core/projects/project-status.js";
import { projectBase } from "../projects/project-mounts.js";
import { redact } from "../../core/diagnostics/diagnostics.mjs";

export const hubLayout = (
  title: string,
  body: ComponentChildren,
  options: {
    active?: "projects" | "caches";
    interactive?: boolean;
    systemSignOut?: boolean;
    builds?: string[];
    buildOwner?: string;
    cacheSection?: "pins" | "hosts";
    cacheProject?: string;
    project?: string;
  } = {},
): string =>
  pageDocument({
    title,
    ...(options.project ? { project: options.project } : {}),
    interactive: options.interactive ?? true,
    attributes: {
      "data-project-hub": "",
      ...(options.cacheSection === "pins"
        ? { "data-toolchain-pins": "" }
        : {
            "data-events-url": routeURL(
              Route.Events,
              options.active
                ? { scope: options.buildOwner ? imageHash(options.buildOwner) : "all", view: options.active }
                : {},
            ),
          }),
    },
    contents: (
      <div class="hub-shell">
        <header class="hub-header">
          {workbenchBrand()}
          <nav aria-label="Workbench">
            <a href={Route.Projects} aria-current={options.active === "projects" ? "page" : undefined}>
              Projects
            </a>
            <a href={Route.Caches} aria-current={options.active === "caches" ? "page" : undefined}>
              Caches
            </a>
          </nav>
          {options.systemSignOut && (
            <form class="hub-sign-out" action={systemSignOutPath} method="post">
              <button type="submit">Sign out</button>
            </form>
          )}
        </header>
        {options.active === "caches" && (
          <nav class="cache-navigation" aria-label="Caches">
            <a href={Route.Caches} aria-current={options.cacheSection === undefined ? "page" : undefined}>
              Storage
            </a>
            <a
              href={routeURL(Route.CacheHosts, options.cacheProject ? { project: options.cacheProject } : {})}
              aria-current={options.cacheSection === "hosts" ? "page" : undefined}
            >
              Hosts
            </a>
            <a href={Route.ToolchainPins} aria-current={options.cacheSection === "pins" ? "page" : undefined}>
              Toolchains
            </a>
          </nav>
        )}
        <main id="main" tabIndex={-1}>
          <h1>{title}</h1>
          {options.active && options.cacheSection === undefined && (
            <section data-image-builds="" hidden={!options.builds?.length}>
              <h2>Active image builds</h2>
              <ul>
                {options.builds?.map((label) => (
                  <li>{label}</li>
                ))}
              </ul>
            </section>
          )}
          <output id="inventory-status" class="notice" hidden>
            <span></span> <a href={options.active === "caches" ? Route.Caches : Route.Projects}>Refresh</a>
          </output>
          {body}
        </main>
      </div>
    ),
  });

export function projectStatusPage(
  project: RegisteredProject,
  findings: readonly SetupFinding[],
  problem: string,
  worker?: string,
): string {
  const base = projectBase(project.id);
  const label = { action: "Needs attention", unknown: "Unknown", current: "Current", optional: "Optional" };
  return hubLayout(
    "Project status",
    <>
      <nav class="project-status-navigation" aria-label="Project">
        <span>{project.name}</span>
        <a href={base + "/"}>{problem ? "Retry project" : "Open project"}</a>
      </nav>
      <p class="file-path">{project.path}</p>
      {problem && <p class="notice">{redact(problem)}</p>}
      <p>Project worker: {worker ?? "No separate worker running"}</p>
      <dl class="project-status-findings">
        {(["action", "unknown", "current", "optional"] as const).flatMap((state) =>
          findings
            .filter((finding) => finding.state === state)
            .map((finding) => (
              <div class="project-status-finding" data-project-status-state={state}>
                <dt>{finding.area}</dt>
                <dd class={`badge project-status-${state}`}>{label[state]}</dd>
                <dd>
                  {redact(finding.detail)}
                  {finding.next && (
                    <div class="muted">
                      {finding.actor === "developer" ? "Developer" : "Agent"} · {redact(finding.next)}
                    </div>
                  )}
                </dd>
              </div>
            )),
        )}
      </dl>
    </>,
    { project: project.name, interactive: false },
  );
}
const lines = (values: string[]): ComponentChildren =>
  values.map((value, index) => (
    <>
      {index > 0 && <br />}
      {value}
    </>
  ));
export interface InventoryPresentation {
  location: string;
  rows: Partial<Record<InventorySection, JSX.Element[]>>;
  problems: string[];
  refreshing: boolean;
  sizes: InventoryPatch["sizes"];
  page: "projects" | "caches";
  recalculateURL: string;
  csrf: string;
}
type OverviewView = ReturnType<OverviewService["read"]>;
function inventoryProblems({ issues, problem }: Pick<InventoryView, "issues" | "problem">): string[] {
  return [
    ...new Set([
      ...issues.map(
        (issue) => issue.component + " · " + issue.phase + ": " + (issue.path ? issue.path + ": " : "") + issue.message,
      ),
      ...(problem ? [problem] : []),
    ]),
  ];
}

export function projectOverviewPresentation(
  data: OverviewView,
  projects: RegisteredProject[],
  csrf: string,
  reviews: ReadonlyMap<string, ProjectReviewCount>,
  metadata?: ProjectDirectoryView,
): InventoryPresentation {
  const index = new InventoryIndex({ ...emptyInventory(), complete: false, refreshing: data.refreshing, problem: "" });
  const sizes = new Map<string, never>();
  const models = projectCacheViews(index, projects, "projects", undefined, metadata);
  return {
    page: "projects",
    rows: {
      projects: models.map((model) => (
        <ProjectCacheRow
          model={model}
          sizes={sizes}
          summary={data.totals[model.id]}
          accountingUnknown={false}
          reviews={reviews}
          csrf={csrf}
          page="projects"
        />
      )),
    },
    problems: inventoryProblems(data),
    refreshing: data.refreshing,
    sizes: [],
    recalculateURL: Route.Caches,
    csrf,
    location: routeURL(Route.Inventory, { view: "projects" }),
  };
}
export function inventoryPresentation(
  data: InventoryView,
  projects: RegisteredProject[],
  csrf: string,
  page: "projects" | "caches",
  owner?: string | null,
  reviews: ReadonlyMap<string, ProjectReviewCount> = new Map(),
  metadata?: ProjectDirectoryView,
  navigation: { section?: InventorySection; offset?: string } = {},
): InventoryPresentation {
  const sizes = new Map(data.sizes.map((entry) => [entry.directory, entry]));
  const index = new InventoryIndex(data);
  const entries = data.inventory.entries.filter((entry) => !owner || entry.identity.checkout === owner);
  const accountingUnknown = ownershipAccountingUnknown(data);
  const rows: InventoryPresentation["rows"] = {};
  const models = projectCacheViews(index, projects, page, owner, metadata);
  const measured = new Set<string>();
  const registered = projects.find(
    (project) => owner && projectPathComparison(project.path) === projectPathComparison(owner),
  );
  const ownerQuery = registered ? { project: registered.id } : owner ? { owner } : {};
  const offset = Number(navigation.offset ?? "0");
  if (navigation.offset !== undefined && (!navigation.section || !/^\d+$/.test(navigation.offset)))
    throw new WebError(400, "Invalid cache table position");
  const pageSize = 60;
  const windowRows = <T,>(
    section: InventorySection,
    data: readonly T[],
    columns: number,
    render: (item: T) => JSX.Element,
  ) => {
    if (page === "projects") return data.map(render);
    const start =
      navigation.section === section
        ? Math.min(offset, Math.max(0, Math.floor((data.length - 1) / pageSize) * pageSize))
        : 0;
    const end = Math.min(start + pageSize, data.length);
    const result = data.slice(start, end).map(render);
    if (data.length <= pageSize) return result;
    const link = (index: number) =>
      routeURL(Route.Caches, { ...ownerQuery, section, offset: String(index) }) + "#cache-" + section;
    result.push(
      <tr data-cache-row={"page-" + section}>
        <td data-cache-cell={"page-" + section} colSpan={columns}>
          <nav class="actions" aria-label={section + " pages"}>
            {start > 0 && <a href={link(Math.max(0, start - pageSize))}>Previous</a>}
            <span>
              {String(start + 1)}–{String(end)} of {String(data.length)}
            </span>
            {end < data.length && <a href={link(end)}>Next</a>}
          </nav>
        </td>
      </tr>,
    );
    return result;
  };
  const measure = (directory: string) => {
    measured.add(directory);
    return [directory];
  };
  rows.projects = windowRows("projects", models, 8, (model) => (
    <ProjectCacheRow
      model={model}
      sizes={sizes}
      accountingUnknown={accountingUnknown}
      reviews={reviews}
      csrf={csrf}
      page={page}
    />
  ));
  if (page === "caches") {
    rows.operations = windowRows("operations", cacheOperations(data.inventory), 5, (entry) => {
      const id = key("operation-", entry.directory);
      return (
        <tr data-cache-row={id}>
          <td class="file-path" data-cache-cell={id + "-path"}>
            {entry.directory}
          </td>
          <td data-cache-cell={id + "-kind"}>{entry.action}</td>
          {entry.measurement ? (
            cell(id + "-size", quantity(data.complete, sizes, measure(entry.measurement.directory)))
          ) : (
            <td>{formatBytes(entry.bytes)}</td>
          )}
          <td data-cache-cell={id + "-status"}>{entry.problem ?? entry.state}</td>
          <td data-cache-cell={id + "-actions"}>
            {entry.state !== "active" &&
              mutationForm({
                action: Route.CacheRecover,
                csrf,
                fields: { directory: entry.directory },
                children: () => (
                  <>
                    {submitButton(entry.state === "uncertain" ? "Review deletion" : "Finish cleanup", {
                      secondary: true,
                    })}
                  </>
                ),
              })}
          </td>
        </tr>
      );
    });
    rows.roots = windowRows("roots", entries, 6, (entry) => {
      const id = key("root-", entry.directory);
      return (
        <tr data-cache-row={id}>
          <td class="file-path">{entry.identity.root}</td>
          <td>{entry.kind}</td>
          <td>{entry.identity.environment}</td>
          {cell(id + "-size", quantity(data.complete, sizes, measure(entry.directory)))}
          <td data-cache-cell={id + "-status"}>{entry.blockedBy?.length ? entry.blockedBy : "Removable"}</td>
          <td data-cache-cell={id + "-actions"}>
            {mutationForm({
              action: Route.CachePrepare,
              csrf,
              fields: { unlisted: entry.identity.checkout, root: entry.identity.root },
              children: () => <>{submitButton("Clear root", { secondary: true })}</>,
            })}
            {mutationForm({
              action: Route.CacheKeep,
              csrf,
              class: "inline",
              fields: { identity: entry.directory, keep: data.kept.includes(entry.directory) ? "no" : "yes" },
              children: () => (
                <>
                  {submitButton(data.kept.includes(entry.directory) ? "Release keep" : "Keep generation", {
                    secondary: true,
                  })}
                </>
              ),
            })}
          </td>
        </tr>
      );
    });
    rows.tools = windowRows("tools", data.inventory.tools?.entries ?? [], 6, (tool) => {
      const id = key("tool-", tool.id),
        consumers = data.consumers[tool.id] ?? [];
      const state = tool.protections.some((reason) => reason.kind === "active")
        ? "Active"
        : tool.protections.some((reason) => reason.kind === "lock")
          ? "Locked; inspect owner"
          : tool.protections.length
            ? "Retained"
            : "Unused";
      const older = index.isOlder(tool);
      return (
        <tr data-cache-row={id}>
          <td>
            {tool.tool} {tool.version}
            {older && badge("Older")}
          </td>
          {cell(id + "-size", quantity(data.complete, sizes, measure(tool.directory)))}
          <td data-cache-cell={id + "-state"}>
            {state}
            {data.prunable.includes(tool.id) ? " · removable" : ""}
          </td>
          <td data-cache-cell={id + "-consumers"}>{consumers.length ? lines(consumers) : "No known consumers"}</td>
          <td data-cache-cell={id + "-protection"}>{lines(tool.protections.map((entry) => entry.reason))}</td>
          <td data-cache-cell={id + "-actions"}>
            {mutationForm({
              action: Route.CacheKeep,
              csrf,
              fields: { identity: tool.directory, keep: data.kept.includes(tool.directory) ? "no" : "yes" },
              children: () => (
                <>{submitButton(data.kept.includes(tool.directory) ? "Release keep" : "Keep", { secondary: true })}</>
              ),
            })}
          </td>
        </tr>
      );
    });
    rows.builders = windowRows(
      "builders",
      (data.inventory.builders?.entries ?? []).filter((entry) => !owner || entry.checkout === owner),
      3,
      (entry) => {
        const id = key("builder-", entry.key);
        return (
          <tr data-cache-row={id}>
            <td data-cache-cell={id + "-name"}>{entry.label ?? entry.key}</td>
            {entry.measurement ? (
              cell(id + "-size", quantity(data.complete, sizes, measure(entry.measurement.directory)))
            ) : (
              <td data-cache-cell={id + "-size"}>{formatBytes(entry.bytes)}</td>
            )}
            <td data-cache-cell={id + "-status"}>
              {entry.blockedBy ?? entry.status ?? "Eligible"}
              {entry.holders?.length ? lines(entry.holders) : null}
            </td>
          </tr>
        );
      },
    );
    rows.images = windowRows(
      "images",
      (data.inventory.images?.entries ?? []).filter((entry) => !owner || entry.checkout === owner),
      4,
      (entry) => {
        const id = key("image-", entry.key);
        return (
          <tr data-cache-row={id}>
            <td data-cache-cell={id + "-name"}>{entry.reference}</td>
            <td data-cache-cell={id + "-size"}>{formatBytes(entry.bytes)}</td>
            <td data-cache-cell={id + "-status"}>
              {entry.blockedBy ?? (owner && "owners" in entry && entry.owners.length ? "Shared tag" : "Tag removable")}
              {"catalog" in entry && lines(imageHolders(entry))}
            </td>
            <td>
              {entry.blockedBy ||
              ("otherTags" in entry && entry.otherTags.length) ||
              (owner && "owners" in entry && entry.owners.length)
                ? "0 B"
                : "Reclaimed layer bytes unknown"}
            </td>
          </tr>
        );
      },
    );
  }
  const problems = inventoryProblems(data);
  const location = routeURL(Route.Inventory, { view: page, ...ownerQuery, ...navigation });
  return {
    rows,
    problems,
    refreshing: data.refreshing,
    sizes: data.sizes.filter((size) => measured.has(size.directory)).map(cacheMeasurement),
    page,
    recalculateURL: routeURL(Route.Caches, { ...ownerQuery, ...navigation, refresh: "1", "refresh-sizes": "1" }),
    csrf,
    location,
  };
}
/** Initial pages and live updates share the same row nodes, with explicit serialization boundaries. */
export function inventoryPatch(view: InventoryPresentation): InventoryPatch {
  return {
    sections: Object.fromEntries(Object.entries(view.rows).map(([name, rows]) => [name, renderToString(<>{rows}</>)])),
    problems: view.problems,
    refreshing: view.refreshing,
    sizes: view.sizes,
  };
}
export function inventoryContent(view: InventoryPresentation): JSX.Element {
  const { rows, page, problems } = view;
  const projectTable = (
    <div class="table-scroll" id="cache-projects">
      <table>
        <thead>
          <tr>
            <th>Project</th>
            {page === "projects" ? (
              <>
                <th>Reviews</th>
                <th>Cache</th>
              </>
            ) : (
              <>
                <th>Owned</th>
                <th>Eligible</th>
                <th>Retained</th>
                <th>Tools</th>
                <th>Shared</th>
                <th>Images</th>
              </>
            )}
            <th>Actions</th>
          </tr>
        </thead>
        <tbody data-cache-rows="projects">{rows.projects}</tbody>
      </table>
    </div>
  );
  const tables = page === "caches" && (
    <>
      <section id="cache-operations" data-cache-section="operations" hidden={!rows.operations?.length}>
        <h2>Incomplete cache operations</h2>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Path</th>
                <th>Operation</th>
                <th>Size</th>
                <th>Status</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody data-cache-rows="operations">{rows.operations}</tbody>
          </table>
        </div>
      </section>
      <p>
        <a href={view.recalculateURL}>Recalculate sizes</a>
      </p>
      <h2 id="cache-roots">Build roots</h2>
      <p>Roots can serve multiple subprojects. Shared workspace builds are cleared together. Sizes are estimates.</p>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Root</th>
              <th>Kind</th>
              <th>Environment</th>
              <th>Size</th>
              <th>Status</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody data-cache-rows="roots">{rows.roots}</tbody>
        </table>
      </div>
      <h2 id="cache-tools">Shared tool installations</h2>
      <p>
        Referenced footprints overlap between projects. Unavailable requirements protect tools without claiming every
        installation as a consumer.
      </p>
      {mutationForm({
        action: Route.CacheUnused,
        csrf: view.csrf,
        fields: {},
        children: () => <>{submitButton("Prune unused assets", { secondary: true })}</>,
      })}
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Asset</th>
              <th>Size</th>
              <th>Status</th>
              <th>Known consumers</th>
              <th>Protection</th>
              <th>Retention</th>
            </tr>
          </thead>
          <tbody data-cache-rows="tools">{rows.tools}</tbody>
        </table>
      </div>
      <h2 id="cache-builders">Builder stores</h2>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Builder</th>
              <th>Estimate</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody data-cache-rows="builders">{rows.builders}</tbody>
        </table>
      </div>
      <h2 id="cache-images">Prepared images</h2>
      <p>
        Logical sizes include shared layers. Removing an image tag may reclaim less space; reclaimable layer bytes are
        unknown.
      </p>
      <div class="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Image</th>
              <th>Logical footprint</th>
              <th>Status</th>
              <th>Reclaimable space</th>
            </tr>
          </thead>
          <tbody data-cache-rows="images">{rows.images}</tbody>
        </table>
      </div>
    </>
  );
  return (
    <section
      data-cache-content=""
      data-inventory-url={view.location}
      data-cache-sizes={JSON.stringify(view.sizes)}
      data-cache-refreshing={String(view.refreshing)}
    >
      <div data-cache-problems="">
        {problems.map((problem) => (
          <p class="notice">{problem}</p>
        ))}
      </div>
      {projectTable}
      {tables}
    </section>
  );
}
export function projectDashboard(
  data: OverviewView,
  projects: RegisteredProject[],
  csrf: string,
  reviews: ReadonlyMap<string, ProjectReviewCount> = new Map(),
  metadata?: ProjectDirectoryView,
  systemSignOut = false,
  builds: string[] = [],
): string {
  return hubLayout(
    "Projects",
    <>
      {inventoryContent(projectOverviewPresentation(data, projects, csrf, reviews, metadata))}
      <section class="panel panel-body">
        <h2>Add a project</h2>
        {mutationForm({
          action: Route.ProjectAdd,
          csrf,
          fields: {},
          class: "form-grid",
          children: (controls) => (
            <>
              {controls.text("path", {
                id: "project-directory",
                label: "Project directory on the server",
                required: true,
              })}
              {submitButton("Add project")}
            </>
          ),
        })}
      </section>
      <section class="panel panel-body">
        <h2>Demonstration</h2>
        <p>Explore every record type using disposable example data.</p>
        {mutationForm({
          action: Route.Demonstration,
          csrf,
          fields: {},
          children: () => <>{submitButton("Open demonstration", { secondary: true })}</>,
        })}
      </section>
    </>,
    { active: "projects", systemSignOut, builds },
  );
}
export function cleanupPage(
  proposal: { title: string; bytes: number | undefined; items: string[]; space?: string[] },
  csrf: string,
  token: string,
): string {
  return hubLayout(
    proposal.title,
    <>
      {proposal.space ? (
        proposal.space.map((line) => <p>{line}</p>)
      ) : (
        <p>{formatBytes(proposal.bytes)} estimated filesystem cleanup.</p>
      )}
      <p>Project files are preserved.</p>
      <ul>
        {proposal.items.length ? (
          proposal.items.map((item) => <li class="file-path">{item}</li>)
        ) : (
          <li>No removable caches.</li>
        )}
      </ul>
      {mutationForm({
        action: Route.CleanupApply,
        csrf,
        fields: { token },
        children: (controls) => (
          <>
            {controls.confirmation(
              "reviewed",
              "I have reviewed the cache deletion and project removal, when selected.",
            )}
            {submitButton("Apply reviewed cleanup")}
          </>
        ),
      })}
    </>,
    { interactive: false },
  );
}
export function hubErrorPage(message: string, recovery?: RecoveryLink): string {
  return hubLayout(
    "Operation unavailable",
    <>
      <p>{message}</p>
      <p>
        <a href={recovery?.href ?? "/projects"}>{recovery?.label ?? "Return to projects"}</a>
      </p>
    </>,
    { interactive: false },
  );
}
