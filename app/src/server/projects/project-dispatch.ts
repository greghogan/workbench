import { pinnedProjectBase, pinnedProjectMount, projectBase } from "./project-mounts.js";
import { PinnedWorkers } from "./pinned-workers.js";
import type { ToolPin } from "../../core/toolchains/tool-pin.js";
import { projectRequestPin, executionSelection } from "../../core/distribution/launcher-identity.js";
import type { ServerResponse } from "node:http";
import { type RegisteredProject } from "../../core/projects/project-registry.js";
import { WebError } from "../http/errors.js";
import { ProjectViews } from "./hub-lifecycle.js";
import { ProjectReviews } from "./project-reviews.js";

/** Route an authorized mount without exposing its release prefix to the application.
 * Only navigation may follow a changed pin. Never replay a mutation into a different release.
 */
export function projectDispatch(
  views: ProjectViews,
  pinned: ToolPin | undefined,
  pinnedRevision: string | undefined,
  pinnedWorkers: PinnedWorkers | undefined,
  reviews: Pick<ProjectReviews, "invalidate">,
) {
  return async (
    request: import("node:http").IncomingMessage,
    response: ServerResponse,
    project: RegisteredProject,
    mount: ReturnType<typeof pinnedProjectMount>,
    search: string,
    opening: boolean,
  ): Promise<string | undefined> => {
    const original = request.url;
    let forwarded = false;
    try {
      if (pinned) {
        const current = await projectRequestPin(project.path, request.method);
        if (mount.revision !== pinnedRevision || executionSelection(current, pinned) !== "current")
          throw new WebError(409, "The project's Workbench pin changed. Reload the project before continuing.");
      } else {
        const requested = await pinnedWorkers?.selection(project, request.method);
        if (requested?.release !== mount.revision) {
          if (
            (request.method !== "GET" && request.method !== "HEAD") ||
            (mount.revision && mount.path.startsWith("/assets/"))
          )
            throw new WebError(409, "The project's Workbench pin changed. Reload the project before continuing.");
          const base = requested ? pinnedProjectBase(project.id, requested.release) : projectBase(project.id);
          response.writeHead(303, { location: base + mount.path + search });
          response.end();
          return;
        }
        if (requested && pinnedWorkers) {
          forwarded = true;
          await pinnedWorkers.forward(requested.pin, requested.release, request, response);
          return;
        }
      }
      const application = await views.use(project, response);
      if (opening && !application.monitor.index) {
        return application.monitor.problem || "The project workspace is unavailable.";
      }
      request.url = mount.path + search;
      forwarded = true;
      await application.handle(request, response);
      return;
    } finally {
      request.url = original;
      if (forwarded && request.method === "POST") reviews.invalidate(project.id);
    }
  };
}
