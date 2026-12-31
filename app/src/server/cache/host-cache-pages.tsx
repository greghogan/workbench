import { randomBytes } from "node:crypto";
import { registeredProjects, type RegisteredProject } from "../../core/projects/project-registry.js";
import { formatBytes } from "../../core/runtime/byte-size.js";
import {
  applyHostCaches,
  cacheHosts,
  inspectHostCaches,
  savedHostCaches,
  type HostCache,
  type HostSelection,
} from "../../core/execution/ci/cache-hosts.js";
import { WebError } from "../http/errors.js";
import { Route, type RouteQueries } from "../routes/routes.js";
import { mutationForm } from "../views/action-forms.js";
import { selectField, submitButton } from "../views/components.js";
import { hubLayout } from "../views/hub-pages.js";

type Query = RouteQueries[typeof Route.CacheHosts];

function resolveScope(query: Query) {
  const projects = registeredProjects();
  const project = query.project ?? projects[0]?.id ?? "*";
  const checkout = projects.find((entry) => entry.id === project);
  if (!checkout && project !== "*") throw new WebError(404, "Registered project is unavailable");
  const root = checkout?.path ?? process.cwd();
  const host = query.host ?? "*";
  const selection: HostSelection = { all: project === "*", dependencies: query.dependencies === "1" };
  const choices = [
    { label: "Coordinator and authorized workers", value: "*" },
    { label: "Coordinator only", value: "local" },
    ...cacheHosts(root, selection)
      .filter((name) => name !== "local")
      .map((name) => ({ label: name, value: "worker/" + name })),
  ];
  if (!choices.some((choice) => choice.value === host)) throw new WebError(400, "Choose an authorized cache host");
  if (host === "local") selection.local = true;
  else if (host !== "*") selection.worker = host.slice("worker/".length);
  return { root, project, host, selection, projects, choices };
}
type Scope = ReturnType<typeof resolveScope>;
interface Review {
  scope: Scope;
  hosts: HostCache[];
  expires: number;
}

export class HostCachePages {
  private readonly pending = new Map<string, Review>();
  constructor(private readonly csrf: string) {}

  read(query: Query) {
    const scope = resolveScope(query);
    return page(scope, savedHostCaches(scope.root, scope.selection), this.csrf, "Saved measurements");
  }

  async update(form: URLSearchParams, invalidate: () => void) {
    const mode = form.get("mode");
    if (mode === "apply") {
      const token = form.get("token") ?? "";
      const plan = this.pending.get(token);
      if (!plan || plan.expires <= Date.now()) throw new WebError(409, "Prepare a new cache preview");
      if (form.get("reviewed") !== "yes") throw new WebError(400, "Confirm the reviewed selection");
      this.pending.delete(token);
      const { root, selection, project } = plan.scope;
      if (project !== "*" && !registeredProjects().some((entry) => entry.id === project && entry.path === root))
        throw new WebError(409, "Project registration changed. Prepare a new preview.");
      try {
        const results = await applyHostCaches(root, selection, plan.hosts);
        return page(plan.scope, results, this.csrf, "Cleanup results");
      } finally {
        invalidate();
      }
    }
    if (mode !== "refresh" && mode !== "preview") throw new WebError(400, "Choose a cache operation");
    const scope = resolveScope({
      project: form.get("project") ?? "",
      host: form.get("host") ?? "",
      ...(form.get("dependencies") === "1" ? { dependencies: "1" } : {}),
    });
    scope.selection.fresh = true;
    const hosts = await inspectHostCaches(scope.root, scope.selection);
    if (mode === "refresh") return page(scope, hosts, this.csrf, "Current measurements");
    if (!hosts.some((host) => host.token)) return page(scope, hosts, this.csrf, "No hosts available for cleanup");
    for (const [id, review] of this.pending) if (review.expires <= Date.now()) this.pending.delete(id);
    if (this.pending.size >= 16) throw new WebError(503, "Too many pending cache previews");
    const token = randomBytes(24).toString("hex");
    this.pending.set(token, { scope, hosts, expires: Date.now() + 300_000 });
    return page(scope, hosts, this.csrf, "Cleanup preview", token);
  }
}

function projectChoice(entry: RegisteredProject) {
  return { value: entry.id, label: entry.name };
}

function hostReport(host: HostCache) {
  return (
    <section>
      <h3>{host.host === "local" ? "Coordinator" : host.host}</h3>
      {host.error && <p class="notice">{host.error}</p>}
      {host.measured && (
        <p>
          Measured {host.measured} · Available {formatBytes(host.freeBytes)}
        </p>
      )}
      {!host.measured && !host.error && !host.skipped && <p>No saved measurement</p>}
      {host.removedBytes !== undefined && <p>Removed {formatBytes(host.removedBytes)}</p>}
      {host.skipped && <p>Skipped · {host.skipped}</p>}
      {host.freeChange !== undefined && (
        <p>
          Free space change {host.freeChange < 0 ? "−" : "+"}
          {formatBytes(Math.abs(host.freeChange))}
        </p>
      )}
      {host.groups?.length ? (
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Cache type</th>
                <th>Measured usage</th>
                <th>Reclaimable</th>
                <th>Protected items</th>
                <th>Unknown sizes</th>
              </tr>
            </thead>
            <tbody>
              {host.groups.map((group) => (
                <tr>
                  <th scope="row">{group.type}</th>
                  <td>{formatBytes(group.bytes)}</td>
                  <td>{formatBytes(group.reclaimable)}</td>
                  <td>
                    {group.protected}
                    {group.reason && <div class="muted">{group.reason}</div>}
                  </td>
                  <td>{group.unknown}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function page(scope: Scope, hosts: HostCache[], csrf: string, title: string, token?: string) {
  const { project, host, projects, choices, selection } = scope;
  const fields = { project, host, dependencies: selection.dependencies ? "1" : "0" };
  return hubLayout(
    "Cache hosts",
    <>
      <form method="get" action={Route.CacheHosts}>
        {selectField({
          id: "project",
          name: "project",
          label: "Scope",
          value: project,
          choices: [
            ...projects.map(projectChoice),
            { label: "All checkouts and authorized worker projects", value: "*" },
          ],
        })}
        {selectField({ id: "host", name: "host", label: "Hosts", value: host, choices })}
        <label class="check-row">
          <input type="checkbox" name="dependencies" value="1" checked={selection.dependencies} />
          Include dependency installations
        </label>
        {submitButton("Show saved measurements", { secondary: true })}
      </form>
      <h2>{title}</h2>
      <p>
        {project === "*" ? "All checkouts" : projects.find((entry) => entry.id === project)?.name} ·{" "}
        {choices.find((choice) => choice.value === host)?.label} ·{" "}
        {selection.dependencies ? "Including dependencies" : "Keeping dependencies"}
      </p>
      {hosts.map(hostReport)}
      {token ? (
        mutationForm({
          action: Route.CacheHostAction,
          csrf,
          fields: { mode: "apply", token },
          children: (controls) => (
            <>
              {controls.confirmation("reviewed", "I reviewed the eligible caches on these hosts.")}
              {submitButton("Apply reviewed cleanup")}
            </>
          ),
        })
      ) : (
        <div class="confirmation-actions">
          {mutationForm({
            action: Route.CacheHostAction,
            csrf,
            fields: { mode: "refresh", ...fields },
            children: () => submitButton("Refresh selected hosts", { secondary: true }),
          })}
          {mutationForm({
            action: Route.CacheHostAction,
            csrf,
            fields: { mode: "preview", ...fields },
            children: () => submitButton("Preview cleanup"),
          })}
        </div>
      )}
    </>,
    { active: "caches", cacheSection: "hosts", interactive: false },
  );
}
