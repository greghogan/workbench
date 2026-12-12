import { cacheSpaceLines } from "../../core/storage/cache-prune-space.js";
import { routeURL } from "../routes/locations.js";
import { withProjectPaths } from "../routes/project-paths.js";
import {
  pinnedProjectBase,
  pinnedProjectMount,
  projectBase,
  projectMount,
  demonstrationBase,
} from "./project-mounts.js";
import { PinnedWorkers } from "./pinned-workers.js";
import { sameToolPin, type ToolPin } from "../../core/toolchains/tool-pin.js";
import { workbenchInstallation } from "../../core/distribution/managed-workbench.js";
import { declaredToolPin } from "../../core/distribution/launcher-identity.js";
import {
  localEndpoint,
  createLocalServer,
  listenPrivate,
  listenUnix,
  closeLocalServer,
} from "../http/http-listener.js";
import { WorkerGeneration } from "../workspace/worker-generation.js";
import {
  knownRoute,
  routeContracts,
  cleanBrowserLocation,
  decodeRoute,
  routeOperation,
  Route,
} from "../routes/routes.js";
import { randomBytes } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Server as HttpServer, ServerResponse } from "node:http";
import type { Server as NetServer } from "node:net";
import {
  diagnostic,
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
  settleCleanup,
} from "../../core/diagnostics/diagnostics.mjs";
import { userConfigValues } from "../../core/configuration/user-config.js";
import {
  registeredProjects,
  projectRegistrySnapshot,
  type RegisteredProject,
} from "../../core/projects/project-registry.js";
import { imageHash } from "../../core/artifacts/image-contract.js";
import { refreshPinUpstream } from "../../core/toolchains/pin-upstream.js";
import { toolchainRelease } from "../cache/toolchain-release.js";
import { toolchainPinsPage } from "../views/toolchain-pins.js";
import { activeImageBuilds } from "../../core/artifacts/image-build-progress.js";
import { serveAsset } from "../http/asset-response.js";
import type { CacheProgress } from "../cache/cache-inventory.js";
import { CacheTasks, type CacheTask } from "../cache/cache-worker.js";
import { startDemonstrationService } from "./demo-service.js";
import { errorResponse, isCanceledRead } from "../http/error-response.js";
import { shutdownPhase } from "../http/service-shutdown.js";
import { WebError } from "../http/errors.js";
import { readForm, requestOrigin, secureResponse, send } from "../http/http.js";
import { HubLifecycle, ProjectViews } from "./hub-lifecycle.js";
import { ProjectReviews } from "./project-reviews.js";
import { ProjectDirectory, availableProjects, type ProjectDirectoryView } from "./project-directory.js";
import { cacheMeasurement, InventoryIndex, ProjectCacheSizes } from "../cache/cache-view-model.js";
import { OverviewService } from "../cache/overview-service.js";
import {
  cleanupPage,
  hubErrorPage,
  inventoryContent,
  inventoryPresentation,
  projectOverviewPresentation,
  inventoryPatch,
  hubLayout as layout,
  projectDashboard,
  projectStatusPage,
} from "../views/hub-pages.js";
import { InventoryService, type InventoryView } from "../cache/inventory-service.js";
import { logRequestFailure, WebMetrics } from "../http/observability.js";
import { authorizationCheck, createPrivateBrowserAuthentication } from "../http/browser-auth.js";

interface Pending {
  expires: number;
  task: CacheTask;
  title: string;
  items: string[];
  space?: string[];
  bytes: number | undefined;
}
/** A multi-project service resolves checkout preferences for each selected project, not its launcher's build session. */
export function projectHubEnvironment(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const result = { ...environment };
  const scopedStorage = Boolean(environment.WORKBENCH_STORAGE_PROJECT);
  for (const name of [
    "WORKBENCH_PROJECT_ROOT",
    "WORKBENCH_LOCAL_CONFIG_ROOT",
    "WORKBENCH_EPHEMERAL_CHECKOUT",
    "WORKBENCH_CONTAINER_CHECKOUT",
    "WORKBENCH_STORAGE_PROJECT",
    "WORKBENCH_BUILD_DIR",
    "WORKBENCH_DEPENDENCIES_DIR",
    "WORKBENCH_DIST_DIR",
    "WORKBENCH_TOOLCHAIN",
    "WORKBENCH_TOOLCHAIN_ROOT",
    "WORKBENCH_PROFILE_CONTEXT",
    "WORKBENCH_WORKSPACE_CONTEXT",
    "WORKBENCH_POLICY_REVIEW",
    "WORKBENCH_COLLECTIONS_MATERIALIZED",
    "WORKBENCH_CI_TARGET",
    "WORKBENCH_CI_TARGETS",
  ])
    Reflect.deleteProperty(result, name);
  if (scopedStorage)
    for (const name of ["WORKBENCH_STORAGE_ROOT", "WORKBENCH_STORAGE_EXTERNAL"]) Reflect.deleteProperty(result, name);
  return result;
}
export async function startProjectHub(
  distribution: string,
  options: {
    host?: "127.0.0.1" | "::1";
    port?: number;
    demo?: boolean;
    pinned?: ToolPin;
    worker?: { socket: string; token: string; transport?: (server: HttpServer) => NetServer };
  } = {},
) {
  const preferences = userConfigValues();
  const { host, port } = localEndpoint({
    ...options,
    port: options.port ?? Number(preferences["daemon.private_port"]),
  });
  const authentication = createPrivateBrowserAuthentication();
  const authorized = options.worker ? authorizationCheck(`Bearer ${options.worker.token}`) : authentication.accepts;
  const csrf = randomBytes(32).toString("hex");
  const metrics = new WebMetrics();
  const generation = new WorkerGeneration(distribution);
  const pinnedRevision = options.pinned && workbenchInstallation(options.pinned).identity;
  const idleMilliseconds = Number(preferences["server.project_idle_seconds"]) * 1000;
  const pinnedWorkers = options.pinned ? undefined : new PinnedWorkers(distribution, idleMilliseconds);
  const tasks = new CacheTasks(distribution, undefined, generation.workerPath);
  const views = new ProjectViews(
      16,
      generation,
      (project, index) => {
        reviews.observe(project, index);
      },
      idleMilliseconds,
      pinnedRevision,
    ),
    lifecycle = new HubLifecycle();
  const demoCancellation = new AbortController();
  const pending = new Map<string, Pending>();
  const inventories = new InventoryService(() => tasks, metrics);
  const inventory = (fresh = false) => inventories.read(fresh);
  const directory = new ProjectDirectory(generation.workerPath);
  const currentProjects = async (data: Pick<InventoryView, "projects" | "issues">): Promise<ProjectDirectoryView> => {
    const started = performance.now();
    try {
      return await directory.read();
    } catch (error) {
      data.issues = [
        ...data.issues,
        {
          component: "registry",
          phase: "discovery",
          message: error instanceof Error ? error.message : String(error),
        },
      ];
      return {
        projects: data.projects,
        groups: data.projects.map((project) => ({ project, worktrees: [] })),
        available: [],
      };
    } finally {
      metrics.phase("projectDirectory", performance.now() - started);
    }
  };
  const invalidate = () => {
    inventories.invalidate();
    overview.invalidate();
  };
  let demo: Awaited<ReturnType<typeof startDemonstrationService>> | undefined;
  let demoStarting: Promise<Awaited<ReturnType<typeof startDemonstrationService>>> | undefined;
  const clients = new Map<ServerResponse, "projects" | "caches">();
  let revision = 0;
  const emit = (message: string, view?: "projects" | "caches") => {
    revision++;
    for (const [response, selected] of clients) {
      if (view && selected !== view) continue;
      if (response.writableLength > 65536) {
        response.destroy();
        clients.delete(response);
        metrics.count("slowClientDisconnects");
      } else {
        try {
          response.write(message);
        } catch {
          response.destroy();
          clients.delete(response);
          metrics.count("streamFailures");
        }
      }
    }
  };
  const overview = new OverviewService(tasks, (size) => {
    if (size) emit(`event: project-size\ndata: ${JSON.stringify({ ...size, revision: revision + 1 })}\n\n`, "projects");
    else emit(`event: inventory\ndata: ${String(revision)}\n\n`, "projects");
  });
  let detailedSizes: ProjectCacheSizes | undefined;
  const broadcast = (event?: CacheProgress) => {
    if (event?.kind !== "size") {
      detailedSizes = undefined;
      emit(`event: inventory\ndata: ${String(revision)}\n\n`, "caches");
      return;
    }
    if (![...clients.values()].includes("caches")) return;
    emit(`event: size\ndata: ${JSON.stringify(cacheMeasurement(event.size))}\n\n`, "caches");
    if (!detailedSizes) {
      const data = inventories.view();
      detailedSizes = new ProjectCacheSizes(
        new InventoryIndex(data),
        new Map(data.sizes.map((size) => [size.directory, size])),
      );
    }
    for (const update of detailedSizes.update(event.size))
      emit(`event: project-size\ndata: ${JSON.stringify({ ...update, revision: revision + 1 })}\n\n`, "caches");
  };
  const unsubscribe = inventories.onChange(broadcast);
  const reviews = new ProjectReviews(
    generation.workerPath,
    (id, value) => {
      emit(
        `event: reviews\ndata: ${JSON.stringify({ id, count: value.count, problem: value.problem, revision: value.revision ?? 0 })}\n\n`,
      );
    },
    undefined,
    metrics,
  );
  // Workspace/Reviews clients do not subscribe; scoped cache pages inspect only their checkout.
  const buildClients = new Map<ServerResponse, { scope: string; last?: string }>();
  const buildReads = new Map<string, Promise<string[]>>();
  function imageBuilds(scope = "all"): Promise<string[]> {
    const existing = buildReads.get(scope);
    if (existing) return existing;
    const read = activeImageBuilds(scope === "all" ? undefined : scope)
      .catch((error: unknown) => {
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.WorkspaceRefresh,
          DiagnosticOutcome.Failed,
          { operation: "inspect active image builds" },
          error,
        );
        return [];
      })
      .finally(() => {
        buildReads.delete(scope);
      });
    buildReads.set(scope, read);
    return read;
  }
  async function sendBuilds(response: ServerResponse) {
    const client = buildClients.get(response);
    if (!client) return;
    const current = JSON.stringify(await imageBuilds(client.scope));
    if (!response.destroyed && current !== client.last) {
      response.write(`event: image-builds\ndata: ${current}\n\n`);
      client.last = current;
    }
  }
  const heartbeat = setInterval(() => {
    for (const response of clients.keys()) {
      if (response.writableLength > 65536) {
        response.destroy();
        clients.delete(response);
        metrics.count("slowClientDisconnects");
      } else response.write(": heartbeat\n\n");
    }
    if (clients.size && !lifecycle.closing) {
      for (const client of buildClients.keys()) void sendBuilds(client);
      const activeViews = new Set(clients.values());
      if (activeViews.has("caches")) void inventory().catch(() => undefined);
      if (activeViews.has("projects")) overview.read();
      void directory
        .read()
        .then((metadata) => {
          reviews.read(availableProjects(metadata));
        })
        .catch((error: unknown) => {
          diagnostic(
            LogLevel.Warn,
            DiagnosticOperation.WorkspaceRefresh,
            DiagnosticOutcome.Failed,
            { operation: "project review summaries" },
            error,
          );
        });
    }
  }, 15000);
  heartbeat.unref();
  const prepare = (proposal: Omit<Pending, "expires">) => {
    for (const [token, value] of pending) if (value.expires < Date.now()) pending.delete(token);
    if (pending.size >= 16)
      throw new WebError(503, "Too many pending cleanup plans; finish one before preparing another");
    const token = randomBytes(24).toString("hex");
    pending.set(token, { ...proposal, expires: Date.now() + 5 * 60 * 1000 });
    return token;
  };
  const startDemo = async () => {
    if (demo) {
      if (!demo.available) await demo.restart();
      return demo;
    }
    demoStarting ??= startDemonstrationService(distribution, demoCancellation.signal, generation);
    try {
      demo = await demoStarting;
      return demo;
    } finally {
      demoStarting = undefined;
    }
  };
  const redirect = (response: ServerResponse, path: string) => {
    response.writeHead(303, { location: path });
    response.end();
  };
  const showProjectStatus = async (response: ServerResponse, project: RegisteredProject, problem: string) => {
    const controller = new AbortController();
    const cancel = () => {
      controller.abort();
    };
    response.once("close", cancel);
    try {
      const status = await tasks.run({ kind: "setup", path: project.path, distribution }, undefined, controller.signal);
      if (!controller.signal.aborted) {
        const base = pinnedRevision ? pinnedProjectBase(project.id, pinnedRevision) : "";
        const page = withProjectPaths(base, () => projectStatusPage(project, status.findings, problem));
        send(response, 200, "text/html", page);
      }
    } finally {
      response.off("close", cancel);
    }
  };
  const handler = async (request: import("node:http").IncomingMessage, response: ServerResponse) => {
    secureResponse(response);
    const requestId = metrics.request(
      request,
      response,
      projectMount(new URL(request.url ?? "/", "http://workbench.invalid").pathname)?.path ?? request.url ?? "",
    );
    let mutation = false;
    let admission: ReturnType<HubLifecycle["admit"]> | undefined;
    let releaseMutation: (() => void) | undefined;
    let operation = "unknown";
    let openingProject: RegisteredProject | undefined;
    try {
      admission = lifecycle.admit();
      const origin = requestOrigin(request);
      const url = new URL(request.url ?? "/", origin);
      if (url.origin !== origin) throw new WebError(400, "Request URL is outside this service");
      if (!authorized(request.headers.authorization)) {
        if (options.worker) throw new WebError(403, "Worker connection is unauthorized");
        response.setHeader("www-authenticate", 'Basic realm="Workbench", charset="UTF-8"');
        send(response, 401, "text/plain", "Enter the sign-in credential printed by workbench serve.\n");
        return;
      }
      Reflect.deleteProperty(request.headers, "authorization");
      if (url.pathname === demonstrationBase && request.method === "GET") {
        redirect(response, demonstrationBase + "/");
        return;
      }
      if (url.pathname.startsWith(demonstrationBase + "/")) {
        const application = await startDemo();
        const original = request.url;
        request.url = url.pathname.slice(demonstrationBase.length) + url.search;
        try {
          await application.handle(request, response);
        } finally {
          request.url = original;
        }
        return;
      }
      const route = knownRoute(url.pathname);
      if (route !== "unknown") {
        const contract = routeContracts[route];
        if (!contract.methods.includes(request.method ?? "")) {
          response.setHeader("allow", contract.methods.join(", "));
          send(response, 405, "text/plain", "Method not allowed.");
          return;
        }
      }
      const cleanLocation = cleanBrowserLocation(url, request.method);
      if (cleanLocation) {
        redirect(response, cleanLocation);
        return;
      }
      const decoded = route === "unknown" ? undefined : decodeRoute(route, url.searchParams);
      if (decoded?.route === Route.Style || decoded?.route === Route.Client || decoded?.route === Route.Diagrams) {
        await serveAsset(
          request,
          response,
          route === Route.Style ? "style" : route === Route.Client ? "client" : "diagrams",
          decoded.query.v,
        );
        return;
      }
      if (request.method === "GET" && url.pathname === Route.Metrics) {
        send(
          response,
          200,
          "application/json",
          JSON.stringify(
            metrics.snapshot({
              collectedAt: inventories.collectedAt,
              refreshing: inventories.refreshing || overview.refreshing,
              watchers: (await views.watchers()) + inventories.watcherCount + overview.watcherCount,
              collectionsActive: await views.activeCollections(),
            }),
          ),
        );
        return;
      }
      const selected = projectMount(url.pathname);
      if (selected) {
        const metadata = await directory.read();
        const project = metadata.projects.find((entry) => entry.id === selected.id);
        if (!project) {
          send(response, 404, "text/plain", "Registered project is unavailable");
          return;
        }
        const available = metadata.available.includes(project.path);
        const mount = pinnedProjectMount(selected.path);
        if (request.method === "GET" && mount.path === "/" && !request.headers.accept?.includes("application/json"))
          openingProject = project;
        if (!available) {
          if (openingProject) {
            openingProject = undefined;
            await showProjectStatus(response, project, "The registered checkout is unavailable.");
          } else send(response, 404, "text/plain", "Registered project is unavailable");
          return;
        }
        if (options.pinned) {
          const current = declaredToolPin(project.path);
          if (mount.revision !== pinnedRevision || !current || !sameToolPin(current, options.pinned))
            throw new WebError(409, "The project's Workbench pin changed. Reload the project before continuing.");
        } else {
          const requested = pinnedWorkers?.selection(project);
          if (requested?.release !== mount.revision) {
            if (
              (request.method !== "GET" && request.method !== "HEAD") ||
              (mount.revision && mount.path.startsWith("/assets/"))
            )
              throw new WebError(409, "The project's Workbench pin changed. Reload the project before continuing.");
            const base = requested ? pinnedProjectBase(project.id, requested.release) : projectBase(project.id);
            redirect(response, base + mount.path + url.search);
            return;
          }
          if (requested && pinnedWorkers) {
            try {
              await pinnedWorkers.forward(requested.pin, requested.release, request, response);
            } finally {
              if (request.method === "POST") reviews.invalidate(project.id);
            }
            return;
          }
        }
        const application = await views.use(project, response);
        if (openingProject && !application.monitor.index) {
          openingProject = undefined;
          await showProjectStatus(
            response,
            project,
            application.monitor.problem || "The project workspace is unavailable.",
          );
          return;
        }
        const original = request.url;
        request.url = mount.path + url.search;
        try {
          await application.handle(request, response);
        } finally {
          request.url = original;
          if (request.method === "POST") reviews.invalidate(project.id);
        }
        return;
      }
      if (request.method === "GET" && url.pathname === Route.Events) {
        if (clients.size >= 32) throw new WebError(503, "Too many inventory event connections");
        response.writeHead(200, {
          "content-type": "text/event-stream",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        const view = decoded?.route === Route.Events ? (decoded.query.view ?? "projects") : "projects";
        clients.set(response, view);
        response.once("close", () => {
          clients.delete(response);
          buildClients.delete(response);
        });
        response.write(`event: inventory\ndata: ${String(revision)}\n\n`);
        const scope = url.searchParams.get("scope");
        if (scope && (scope === "all" || /^[a-f0-9]{64}$/.test(scope))) {
          buildClients.set(response, { scope });
          await sendBuilds(response);
        }
        if (view === "caches") void inventory().catch(() => undefined);
        else overview.read();
        return;
      }
      if (request.method === "GET" && decoded?.route === Route.Inventory) {
        const query = decoded.query;
        const observedRevision = revision;
        const data = query.view === "caches" ? await inventory() : overview.read();
        const metadata = await currentProjects(data),
          projects = metadata.projects;
        const owner = projects.find((entry) => entry.id === query.project)?.path ?? query.owner;
        const body = JSON.stringify({
          ...inventoryPatch(
            "inventory" in data
              ? inventoryPresentation(
                  data,
                  projects,
                  csrf,
                  "caches",
                  owner,
                  reviews.read(availableProjects(metadata)),
                  metadata,
                  {
                    ...(query.section ? { section: query.section } : {}),
                    ...(query.offset === undefined ? {} : { offset: query.offset }),
                  },
                )
              : projectOverviewPresentation(data, projects, csrf, reviews.read(availableProjects(metadata)), metadata),
          ),
          revision: observedRevision,
        });
        if (Buffer.byteLength(body) > 16 * 1024 * 1024)
          throw new WebError(413, "Inventory response is too large; use the cache CLI");
        send(response, 200, "application/json", body);
        return;
      }
      if (request.method === "POST") {
        const form = await readForm(request);
        if (form.get("csrf") !== csrf) {
          send(response, 403, "text/plain", "Invalid browser session; refresh this page");
          return;
        }
        const proposed = pending.get(form.get("token") ?? "")?.task;
        const resource =
          url.pathname === Route.Demonstration
            ? "demonstration"
            : proposed?.kind === "apply"
              ? `project:${proposed.plan.project}`
              : url.pathname === Route.CacheKeep
                ? `asset:${form.get("identity") ?? ""}`
                : url.pathname === Route.ProjectAdd
                  ? "registry"
                  : `action:${url.pathname}:${form.get("project") ?? form.get("unlisted") ?? ""}`;
        releaseMutation = lifecycle.claim(resource);
        mutation = true;
        operation = routeOperation(url.pathname);
        diagnostic(LogLevel.Info, DiagnosticOperation.WebAction, DiagnosticOutcome.Requested, { requestId, operation });
        if (url.pathname === Route.ProjectAdd) {
          await tasks.run({ kind: "register", path: form.get("path") ?? "" });
          invalidate();
          redirect(response, "/projects");
          return;
        }
        if (url.pathname === Route.Demonstration) {
          await startDemo();
          redirect(response, demonstrationBase + "/");
          return;
        }
        if (url.pathname === Route.CacheKeep) {
          const current = await inventory(true),
            identity = form.get("identity") ?? "";
          if (
            ![
              ...current.inventory.entries.map((entry) => entry.directory),
              ...(current.inventory.tools?.entries ?? []).map((entry) => entry.directory),
            ].includes(identity)
          )
            throw new WebError(409, "Cache asset changed; refresh the inventory");
          await tasks.run({ kind: "keep", identity, keep: form.get("keep") === "yes" });
          invalidate();
          redirect(response, "/caches");
          return;
        }
        if (url.pathname === Route.CachePrepare || url.pathname === Route.ProjectRemove) {
          const project = registeredProjects().find((entry) => entry.id === form.get("project"));
          const path = project?.path ?? form.get("unlisted") ?? "";
          if (!path) throw new WebError(400, "Choose a project");
          if (url.pathname === Route.ProjectRemove && !project) throw new WebError(404, "Registered project not found");
          if (!project && !(await inventory(true)).inventory.entries.some((entry) => entry.identity.checkout === path))
            throw new WebError(404, "Unlisted cache owner is not in the inventory");
          const plan = await tasks.run({ kind: "project", path, root: form.get("root") ?? "" });
          const remove = url.pathname === Route.ProjectRemove;
          const token = prepare({
            task: { kind: "apply", plan, remove },
            title: remove ? `Remove ${project?.name ?? path}` : "Clear project caches",
            bytes: plan.bytes,
            space: [
              ...(remove && plan.blocked.length
                ? ["Project removal is blocked. The estimates below apply to clearing eligible caches separately."]
                : []),
              ...cacheSpaceLines(plan.space),
            ],
            items: [
              ...plan.reports.flatMap((report) =>
                report.entries.map(
                  (entry) => `${entry.directory}${entry.blockedBy ? ` · protected: ${entry.blockedBy}` : ""}`,
                ),
              ),
              ...plan.reports.flatMap((report) => [
                ...(report.builders?.entries ?? []).map((entry) => `Builder ${entry.key}`),
                ...(report.images?.entries ?? []).map((entry) => `Image ${entry.reference}`),
              ]),
              ...plan.blocked.map((entry) => `Protected: ${entry}`),
            ],
          });
          redirect(response, `/cleanup?token=${token}`);
          return;
        }
        if (url.pathname === Route.CacheUnused) {
          const plan = await tasks.run({ kind: "assets" });
          const token = prepare({
            task: { kind: "assets", digest: plan.digest },
            title: "Prune unused shared assets",
            bytes: plan.bytes,
            items: plan.entries.map((entry) => `${entry.tool} ${entry.version} · ${entry.directory}`),
          });
          redirect(response, `/cleanup?token=${token}`);
          return;
        }
        if (url.pathname === Route.CacheRecover) {
          const { entry } = await tasks.run({ kind: "recover", directory: form.get("directory") ?? "" });
          if (entry.state === "active") throw new WebError(409, "Cache operation is active");
          const token = prepare({
            task: { kind: "recover", directory: entry.directory, digest: entry.digest },
            title: entry.state === "uncertain" ? "Delete uncertain cache files" : "Finish interrupted cache cleanup",
            bytes: entry.bytes,
            items: [
              entry.directory,
              ...(entry.target ? [`Destination: ${entry.target}`] : []),
              ...(entry.problem ? [entry.problem] : []),
            ],
          });
          redirect(response, `/cleanup?token=${token}`);
          return;
        }
        if (url.pathname === Route.CleanupApply) {
          const token = form.get("token") ?? "",
            proposal = pending.get(token);
          if (!proposal || proposal.expires < Date.now())
            throw new WebError(409, "Cleanup plan expired; prepare a new preview", {
              recovery: { href: routeURL(Route.Caches, {}), label: "Return to caches" },
            });
          if (form.get("reviewed") !== "yes") throw new WebError(400, "Confirm the reviewed cleanup plan");
          let releaseView: (() => void) | undefined;
          if (proposal.task.kind === "apply" && proposal.task.remove) {
            const selectedProject = projectRegistrySnapshot().atPath(proposal.task.plan.project);
            if (selectedProject) {
              pinnedWorkers?.forget(selectedProject.id);
              releaseView = await views.remove(selectedProject.id);
            }
          }
          try {
            await tasks.run(proposal.task, undefined, undefined, () => {
              pending.delete(token);
            });
          } finally {
            releaseView?.();
            invalidate();
            const priority = proposal.task.kind === "apply" ? proposal.task.plan.project : undefined;
            if ([...clients.values()].includes("caches"))
              void inventories.read(true, false, priority).catch(() => undefined);
            overview.read();
          }
          redirect(response, "/projects");
          return;
        }
        send(response, 404, "text/plain", "Action not found");
        return;
      }
      if (request.method !== "GET") {
        response.setHeader("allow", "GET, POST");
        send(response, 405, "text/plain", "Method not allowed");
        return;
      }
      if (decoded?.route === Route.Cleanup) {
        const query = decoded.query;
        const token = query.token ?? "",
          proposal = pending.get(token);
        if (!proposal || proposal.expires < Date.now())
          throw new WebError(409, "Cleanup plan expired; prepare a new preview", {
            recovery: { href: routeURL(Route.Caches, {}), label: "Return to caches" },
          });
        send(response, 200, "text/html", cleanupPage(proposal, csrf, token));
        return;
      }
      if (decoded?.route === Route.ToolchainPins || decoded?.route === Route.ToolchainUpstream) {
        const controller = new AbortController();
        const cancel = () => {
          controller.abort();
        };
        response.once("close", cancel);
        try {
          if (decoded.route === Route.ToolchainUpstream) {
            const tools = decoded.query.tools?.split(",") ?? [];
            const upstream = await refreshPinUpstream(tools, { signal: controller.signal });
            send(
              response,
              200,
              "application/json",
              JSON.stringify(
                Object.fromEntries(
                  Object.entries(upstream).map(([tool, value]) => [tool, toolchainRelease(tool, value)]),
                ),
              ),
            );
          } else {
            const view = await tasks.run(
              {
                kind: "pins",
                distribution,
                ...(decoded.query.expand ? { expand: decoded.query.expand } : {}),
              },
              undefined,
              controller.signal,
            );
            send(response, 200, "text/html", toolchainPinsPage(view, decoded.query));
          }
        } finally {
          response.off("close", cancel);
        }
        return;
      }
      const query = decoded?.route === Route.Caches || decoded?.route === Route.Projects ? decoded.query : {};
      const priority =
        decoded?.route === Route.Caches
          ? (registeredProjects().find((project) => project.id === decoded.query.project)?.path ??
            decoded.query.owner ??
            undefined)
          : undefined;
      if (url.pathname === Route.Charters || url.pathname === Route.Projects) {
        const data = overview.read(query.refresh !== undefined);
        const metadata = await currentProjects(data);
        send(
          response,
          200,
          "text/html",
          projectDashboard(
            data,
            metadata.projects,
            csrf,
            reviews.read(availableProjects(metadata)),
            metadata,
            !!options.worker,
            await imageBuilds(),
          ),
        );
        return;
      }
      if (decoded?.route === Route.Caches) {
        const query = decoded.query;
        const data = await inventories.read(
          query.refresh !== undefined,
          query["refresh-sizes"] !== undefined,
          priority,
        );
        const metadata = await currentProjects(data),
          projects = metadata.projects;
        const owner = projects.find((entry) => entry.id === query.project)?.path ?? query.owner;
        send(
          response,
          200,
          "text/html",
          layout(
            "Caches",
            inventoryContent(
              inventoryPresentation(data, projects, csrf, "caches", owner, undefined, metadata, {
                ...(query.section ? { section: query.section } : {}),
                ...(query.offset === undefined ? {} : { offset: query.offset }),
              }),
            ),
            {
              active: "caches",
              ...(owner ? { buildOwner: owner } : {}),
              builds: await imageBuilds(owner ? imageHash(owner) : undefined),
            },
          ),
        );
        return;
      }
      send(response, 404, "text/plain", "Page not found");
    } catch (error) {
      if (isCanceledRead(error, request, response)) return;
      if (mutation) metrics.count("actionFailures");
      if (mutation)
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.WebAction,
          DiagnosticOutcome.Unconfirmed,
          { requestId, operation },
          error,
        );
      const { status, message: publicMessage, recovery } = errorResponse(error, requestId);
      logRequestFailure(request, response, status, error);
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (openingProject) {
        try {
          await showProjectStatus(response, openingProject, publicMessage);
          return;
        } catch (statusError) {
          if (isCanceledRead(statusError, request, response)) return;
          logRequestFailure(request, response, 500, statusError);
        }
      }
      if (request.headers.accept === "application/json") {
        send(
          response,
          status,
          "application/json",
          JSON.stringify({ error: publicMessage, requestId, ...(recovery ? { recovery } : {}) }),
        );
        return;
      }
      send(response, status, "text/html", hubErrorPage(publicMessage, recovery));
    } finally {
      try {
        if (mutation) {
          releaseMutation?.();
          if (response.statusCode < 400 && response.headersSent) {
            metrics.count(operation.endsWith(".preview") ? "previewsPrepared" : "mutationsApplied");
            diagnostic(LogLevel.Info, DiagnosticOperation.WebAction, DiagnosticOutcome.Completed, {
              requestId,
              operation,
            });
          }
        }
      } finally {
        admission?.release();
      }
    }
  };
  try {
    if (options.demo) await startDemo();
  } catch (error) {
    lifecycle.stop();
    clearInterval(heartbeat);
    unsubscribe();
    inventories.close();
    overview.close();
    await settleCleanup(
      [
        () => tasks.close(),
        () => reviews.close(),
        () => directory.close(),
        () => views.close(),
        () => demo?.close(),
        () => {
          generation.close();
        },
      ],
      error,
    );
    throw error;
  }
  const server = createLocalServer(handler, metrics);
  const transport = options.worker?.transport?.(server) ?? server;
  try {
    if (options.worker) await listenUnix(transport, options.worker.socket);
    else await listenPrivate(server, host, port);
  } catch (error) {
    lifecycle.stop();
    clearInterval(heartbeat);
    unsubscribe();
    inventories.close();
    overview.close();
    await settleCleanup(
      [
        () => tasks.close(),
        () => reviews.close(),
        () => directory.close(),
        () => views.close(),
        () => demo?.close(),
        () => {
          generation.close();
        },
      ],
      error,
    );
    throw error;
  }
  const address = transport.address();
  if (!address) throw new Error("Listener did not publish its address");
  if (typeof address !== "string")
    diagnostic(
      LogLevel.Info,
      DiagnosticOperation.WebService,
      DiagnosticOutcome.Listening,
      { host, port: address.port },
      undefined,
      "Listening for browser requests",
    );
  let closed: Promise<void> | undefined;
  const close = () => {
    closed ??= (async () => {
      if (!options.worker)
        diagnostic(
          LogLevel.Info,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Stopping,
          {},
          undefined,
          "Stopping the server after admitted actions finish",
        );
      lifecycle.stop();
      demoCancellation.abort();
      clearInterval(heartbeat);
      unsubscribe();
      inventories.close();
      overview.close();
      const phases = [
        [
          "cache admission",
          () => {
            tasks.cancelPending();
          },
        ],
        ["review summaries", () => reviews.close()],
        ["project directory", () => directory.close()],
        ["project views", () => views.close()],
        ["pinned project workers", () => pinnedWorkers?.close()],
        ["demonstration", () => demo?.close()],
        [
          "event streams",
          () => {
            for (const response of clients.keys()) response.end();
            clients.clear();
          },
        ],
        ["admitted requests", () => lifecycle.drain()],
        ["cache workers", () => tasks.close()],
        [
          "browser transport",
          async () => {
            if (transport === server) await closeLocalServer(server);
            else {
              server.closeAllConnections();
              await new Promise<void>((resolve, reject) => {
                transport.close((error) => {
                  if (error) reject(error);
                  else resolve();
                });
              });
            }
          },
        ],
        [
          "worker generation",
          () => {
            generation.close();
          },
        ],
      ] as const;
      await settleCleanup(
        phases.map(
          ([component, close]) =>
            () =>
              shutdownPhase(component, close, !!options.worker),
        ),
      );
      if (!options.worker)
        diagnostic(
          LogLevel.Info,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Stopped,
          {},
          undefined,
          "Server stopped",
        );
    })();
    return closed;
  };
  return {
    server: transport,
    close,
    signIn: { username: authentication.username, password: authentication.password },
    demonstration: () => (demo ? { root: demo.root, source: demo.source } : undefined),
    url:
      typeof address === "string"
        ? address
        : new URL(
            options.demo ? demonstrationBase : "/",
            `http://${host === "::1" ? "[::1]" : host}:${String(address.port)}`,
          ).href.replace(/\/$/, ""),
  };
}
