import { expect, test, vi } from "vitest";
import * as caches from "../../../src/core/execution/ci/cache-hosts.ts";
import { projectIdentity } from "../../../src/core/projects/project-registry.ts";
import { projectHubFixtures } from "../../fixtures/project-hub.mjs";
import { hiddenValue } from "../../fixtures/web.mjs";

const { start, project, browse, post } = projectHubFixtures();

test("cache hosts load saved measurements and apply one reviewed selection once", async () => {
  const root = await project();
  const projectId = projectIdentity(root);
  vi.spyOn(caches, "cacheHosts").mockReturnValue(["local", "build-arm"]);
  vi.spyOn(caches, "savedHostCaches").mockReturnValue([
    { host: "local", measured: "2026-01-01", freeBytes: 5000 },
    { host: "build-arm" },
  ]);
  const selected = [
    {
      host: "local",
      token: "server-private",
      groups: [{ type: "tools", bytes: 8000, reclaimable: 2000, protected: 1, unknown: 2 }],
    },
    { host: "build-arm", error: "Host unreachable" },
  ];
  const inspect = vi.spyOn(caches, "inspectHostCaches").mockResolvedValue(selected);
  const apply = vi.spyOn(caches, "applyHostCaches").mockResolvedValue([
    { host: "local", removedBytes: 2000, freeChange: -500 },
    { host: "build-arm", error: "Host unreachable" },
  ]);
  const web = await start();
  const view = await (await browse(web.url + "/caches/hosts?project=" + projectId)).text();
  expect(view).toContain("2026-01-01");
  expect(view).toContain("5.0 kB");
  expect(inspect).not.toHaveBeenCalled();
  const csrf = hiddenValue(view, "csrf");
  const action = web.url + "/caches/hosts/action";
  const fields = { csrf, project: projectId, host: "*", dependencies: "0" };
  expect((await post(action, { ...fields, mode: "preview", host: "worker/unknown" })).status).toBe(400);
  expect(inspect).not.toHaveBeenCalled();
  inspect.mockResolvedValueOnce([{ host: "build-arm", skipped: "Inspection only" }]);
  const readonly = await (await post(action, { ...fields, mode: "preview", host: "worker/build-arm" })).text();
  expect(readonly).toContain("Inspection only");
  expect(readonly).not.toContain("Apply reviewed cleanup");
  const refresh = await post(action, { ...fields, mode: "refresh", host: "worker/build-arm" });
  expect(refresh.status).toBe(200);
  expect(inspect).toHaveBeenCalledWith(root, expect.objectContaining({ worker: "build-arm", fresh: true }));
  const preview = await (await post(action, { ...fields, mode: "preview" })).text();
  expect(preview).toContain("Host unreachable");
  expect(preview).toContain("2.0 kB");
  expect(preview).not.toContain("server-private");
  const confirmation = { csrf, token: hiddenValue(preview, "token"), mode: "apply" };
  expect((await post(action, confirmation)).status).toBe(400);
  expect(apply).not.toHaveBeenCalled();
  const reviewed = { ...confirmation, reviewed: "yes" };
  const result = await (await post(action, reviewed)).text();
  expect(result).toContain("Removed 2.0 kB");
  expect(result).toContain("−500 B");
  expect(result).toContain("Host unreachable");
  expect((await post(action, reviewed)).status).toBe(409);
  expect(apply).toHaveBeenCalledExactlyOnceWith(
    root,
    expect.objectContaining({ all: false, dependencies: false }),
    selected,
  );
});
