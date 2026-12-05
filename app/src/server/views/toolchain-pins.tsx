import { languageLabels } from "../../core/configuration/language-labels.mjs";
import { pinSize, type ToolPinVersion } from "../../core/toolchains/pin-inventory.js";
import { cachedPinUpstream, workbenchUpstreamKey, type PinUpstream } from "../../core/toolchains/pin-upstream.js";
import { toolchainRelease } from "../cache/toolchain-release.js";
import type { PinOverview } from "../cache/cache-worker.js";
import { projectBase } from "../projects/project-mounts.js";
import { routeURL } from "../routes/locations.js";
import { Route, toolchainSortFields, toolchainUpstreamQueryLimit, type RouteQueries } from "../routes/routes.js";
import { hubLayout } from "./hub-pages.js";

type Query = RouteQueries[typeof Route.ToolchainPins];

const commitDate = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" });

function upstreamValue(key: string, observations: Record<string, PinUpstream>) {
  const observation = observations[key];
  const release = observation && toolchainRelease(key, observation);
  return (
    <span data-pin-upstream={key} title={release?.description}>
      {release?.url ? <a href={release.url}>{release.label}</a> : release?.label}
    </span>
  );
}

function pinDetails(versions: ToolPinVersion[], workbench: boolean, observations?: Record<string, PinUpstream>) {
  return (
    <div class="table-scroll tool-pin-details">
      <table aria-label={workbench ? "Workbench executable pins" : "Declared pins"}>
        <thead>
          <tr>
            {workbench && <th scope="col">Version</th>}
            <th scope="col">{workbench ? "Commit" : "Pin"}</th>
            {workbench && <th scope="col">Commit date</th>}
            <th scope="col">Projects and sub-projects</th>
            <th scope="col">Installed size</th>
          </tr>
        </thead>
        <tbody>
          {versions.map((pin, index) => (
            <>
              {pin.repository && pin.repository !== versions[index - 1]?.repository && (
                <tr class="tool-pin-repository">
                  <td colSpan={5}>
                    {pin.repository}
                    {observations && <> · {upstreamValue(workbenchUpstreamKey(pin.repository), observations)}</>}
                  </td>
                </tr>
              )}
              <tr>
                {workbench && <td>{pin.packageVersion ?? "—"}</td>}
                <th scope="row">
                  <code class={workbench ? "tool-pin-commit" : undefined} title={workbench ? pin.pin : undefined}>
                    {pin.pin}
                  </code>
                </th>
                {workbench && (
                  <td>
                    {pin.committedAt ? (
                      <time dateTime={pin.committedAt}>{commitDate.format(new Date(pin.committedAt))}</time>
                    ) : (
                      "—"
                    )}
                  </td>
                )}
                <td>
                  <ul class="tool-pin-projects">
                    {pin.consumers.map((use) => (
                      <li>
                        {use.id ? (
                          <a href={projectBase(use.id) + "/"} title={use.path}>
                            {use.project}
                          </a>
                        ) : (
                          use.project
                        )}
                        {use.root === "." ? "" : " / " + use.root}
                        {use.profile ? " / " + use.profile : ""}
                        <small class="tool-pin-source">{use.source}</small>
                      </li>
                    ))}
                  </ul>
                </td>
                <td>{pin.installations ? pinSize(pin.installedBytes, pin.sizeComplete) : "Not found locally"}</td>
              </tr>
            </>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const sortLabels = { tool: "Tool", pins: "Pins", projects: "Projects", size: "Installed size" };
const generalGroup = "General tools";
const generalTools = new Set(["workbench", "actionlint", "chromium-headless-shell", "shellcheck", "shfmt"]);
const javascriptFamily = "JavaScript and TypeScript";
function languageLabel(language: string) {
  if (language === "c" || language === "cpp") return "C and C++";
  if (language === "javascript" || language === "typescript") return javascriptFamily;
  return Object.hasOwn(languageLabels, language) ? (languageLabels[language] ?? language) : language;
}
type ToolOverview = PinOverview["tools"][number];
type SortField = NonNullable<Query["sort"]>;

function languageGroup({ tool, languages }: ToolOverview): string {
  if (tool === "node") return javascriptFamily;
  if (generalTools.has(tool) || languages.length === 0) return generalGroup;
  return Array.from(new Set(languages.map(languageLabel)))
    .sort((left, right) => left.localeCompare(right, "en"))
    .join(" · ");
}

function groups(tools: ToolOverview[], sort: SortField, order: "asc" | "desc") {
  const byName = (left: ToolOverview, right: ToolOverview) => left.tool.localeCompare(right.tool, "en");
  const value = (tool: ToolOverview) =>
    sort === "pins" ? tool.count : sort === "projects" ? tool.projects : tool.installedBytes;
  const direction = order === "asc" ? 1 : -1;
  const compare = (left: ToolOverview, right: ToolOverview) =>
    direction * (sort === "tool" ? byName(left, right) : value(left) - value(right)) || byName(left, right);
  const result = new Map<string, ToolOverview[]>();
  for (const tool of [...tools].sort(compare)) {
    const group = sort === "tool" ? languageGroup(tool) : "";
    const entries = result.get(group) ?? [];
    entries.push(tool);
    result.set(group, entries);
  }
  return [...result].sort(([a], [b]) => {
    const generalLast = Number(a === generalGroup) - Number(b === generalGroup);
    return generalLast || direction * a.localeCompare(b, "en");
  });
}

export function toolchainPinsPage({ tools, issues }: PinOverview, query: Query): string {
  const names = tools.flatMap(({ tool, repositories = [], versions }) =>
    tool === "workbench"
      ? repositories.length === 1 || versions
        ? repositories.map(workbenchUpstreamKey)
        : []
      : [tool],
  );
  const batches: string[] = [];
  let queryKeys = "";
  for (const name of names) {
    if (name.length > toolchainUpstreamQueryLimit || name.includes(",")) continue;
    if (queryKeys && queryKeys.length + name.length + 1 > toolchainUpstreamQueryLimit) {
      batches.push(queryKeys);
      queryKeys = "";
    }
    queryKeys += queryKeys ? "," + name : name;
  }
  if (queryKeys) batches.push(queryKeys);
  const upstreamURLs = batches.map((tools) => routeURL(Route.ToolchainUpstream, { tools }));
  const upstream = cachedPinUpstream(names);
  const sort = query.sort ?? "tool";
  const order = query.order ?? (sort === "tool" ? "asc" : "desc");
  const sortQuery = { ...(query.sort ? { sort: query.sort } : {}), ...(query.order ? { order: query.order } : {}) };
  return hubLayout(
    "Toolchains",
    <>
      <p>Native toolchains and Workbench executable pins across registered checkouts.</p>
      {issues.length > 0 && (
        <details class="notice">
          <summary>Inventory is incomplete</summary>
          <ul>
            {issues.map((issue) => (
              <li>{issue}</li>
            ))}
          </ul>
        </details>
      )}
      {tools.length ? (
        <div class="table-scroll toolchain-report" data-pin-upstream-urls={JSON.stringify(upstreamURLs)}>
          <table class="toolchain-table" aria-label="Toolchains">
            <thead>
              <tr>
                {toolchainSortFields.map((field) => {
                  const next = field === sort ? (order === "asc" ? "desc" : "asc") : field === "tool" ? "asc" : "desc";
                  return (
                    <th
                      scope="col"
                      aria-sort={field === sort ? (order === "asc" ? "ascending" : "descending") : undefined}
                    >
                      <a href={routeURL(Route.ToolchainPins, { ...query, sort: field, order: next })}>
                        {sortLabels[field]}
                        {field === sort && <span aria-hidden="true"> {order === "asc" ? "↑" : "↓"}</span>}
                      </a>
                    </th>
                  );
                })}
                <th scope="col">Latest stable</th>
              </tr>
            </thead>
            {groups(tools, sort, order).map(([group, entries]) => (
              <tbody>
                {group && (
                  <tr class="toolchain-group">
                    <th scope="rowgroup" colSpan={5}>
                      {group}
                    </th>
                  </tr>
                )}
                {entries.map((tool) => {
                  const workbench = tool.tool === "workbench";
                  const open = tool.versions !== undefined;
                  const href = routeURL(Route.ToolchainPins, open ? sortQuery : { ...sortQuery, expand: tool.tool });
                  const repository = tool.repositories?.length === 1 ? tool.repositories[0] : undefined;
                  return (
                    <>
                      <tr id={tool.tool} class="tool-pin-summary">
                        <th scope="row">
                          <a
                            class="tool-pin-expand"
                            href={href + "#" + encodeURIComponent(tool.tool)}
                            aria-expanded={open}
                          >
                            {workbench ? "Workbench" : tool.tool}
                          </a>
                        </th>
                        <td>{tool.count}</td>
                        <td>{tool.projects}</td>
                        <td>{pinSize(tool.installedBytes, tool.sizeComplete)}</td>
                        <td>
                          {repository ? (
                            upstreamValue(workbenchUpstreamKey(repository), upstream)
                          ) : workbench ? (
                            tool.repositories?.length ? (
                              <a href={href}>By repository</a>
                            ) : (
                              "Unavailable"
                            )
                          ) : (
                            upstreamValue(tool.tool, upstream)
                          )}
                        </td>
                      </tr>
                      {tool.versions && (
                        <tr class="toolchain-expanded">
                          <td colSpan={5}>{pinDetails(tool.versions, workbench, repository ? undefined : upstream)}</td>
                        </tr>
                      )}
                    </>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      ) : (
        <p>No matching toolchains.</p>
      )}
    </>,
    { active: "caches", cacheSection: "pins" },
  );
}
