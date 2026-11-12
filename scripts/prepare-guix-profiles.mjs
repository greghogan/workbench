// Generated from prepare-guix-profiles.mts; edit the TypeScript source.
import { isMainScript } from "./script-entry.mjs";
import { required, strings } from "../app/src/core/runtime/values.mjs";
import { withManagedProcesses } from "./managed-process.mjs";
import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  guixChannelGroups,
  validateManagedPlan
} from "../app/src/core/execution/environments/managed/managed-contract.mjs";
import { managedSystem, writeGuixSystemFile } from "../app/src/core/execution/environments/managed/managed-system.mjs";
function link(target, path) {
  const temporary = `${path}.${randomUUID()}.partial`;
  try {
    symlinkSync(realpathSync(target), temporary);
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
async function prepareGuixProfiles(value, scope) {
  const plan = validateManagedPlan(value);
  if (plan.builder !== "guix") throw new Error("Expected Guix preparation plan");
  const groups = required(plan.guix, "Missing Guix channel groups");
  const runtimeProfile = required(plan.runtime, "Missing Guix runtime");
  const profiles = new Array(plan.roots.length);
  const options = [`--cores=${String(plan.cores)}`, `--max-jobs=${String(plan.maxJobs)}`];
  const bootstrap = join(import.meta.dirname, "ci-guix-bootstrap.scm");
  for (const group of groups)
    scope.defer(() => {
      rmSync(group.imageRoot, { force: true });
    });
  for (let offset = 0; offset < groups.length; offset += plan.maxJobs) {
    const results = await Promise.allSettled(
      groups.slice(offset, offset + plan.maxJobs).map(async (group, position) => {
        const index = offset + position;
        const manager = await scope.run("guix", ["time-machine", "-C", group.channels, ...options], { capture: true });
        link(manager, group.manager);
        const guix = join(group.manager, "bin/guix");
        await scope.run(guix, ["repl", bootstrap, "register-roots", group.manager]);
        const runtime = plan.system === managedSystem(process.arch) ? manager : await scope.run(
          guix,
          ["repl", bootstrap, "profile-for-system", group.channels, plan.system, String(plan.cores)],
          { capture: true }
        );
        link(runtime, group.runtime);
        await scope.run(guix, ["repl", bootstrap, "register-roots", group.runtime]);
        const rootsFile = join(plan.output, `guix-roots-${String(index)}.json`);
        writeFileSync(
          rootsFile,
          JSON.stringify(group.roots.map((root) => required(plan.roots[root], "Missing Guix root").path))
        );
        const env = {
          ...process.env,
          GUIX_BUILD_OPTIONS: void 0,
          WORKBENCH_ROOTS_FILE: rootsFile,
          WORKBENCH_GUIX_PROFILES_FILE: void 0,
          WORKBENCH_GUIX_TIME_MACHINE_PROFILE: realpathSync(group.runtime)
        };
        rmSync(group.imageRoot, { force: true });
        const definition = join(plan.output, `guix-environments-${String(index)}.scm`);
        writeGuixSystemFile(definition, join(process.cwd(), ".devcontainer/guix/environments.scm"), plan.system);
        const environments = await scope.run(
          guix,
          ["build", ...options, `--system=${plan.system}`, `--root=${group.imageRoot}`, "-f", definition],
          { capture: true, env }
        );
        for (const [local, root] of group.roots.entries()) {
          const profile = required(plan.roots[root], "Missing Guix root");
          link(join(environments, "share/workbench/environments", String(local)), profile.profile);
          profiles[root] = {
            path: profile.path,
            profile: realpathSync(profile.profile),
            runtime: realpathSync(group.runtime),
            manager: realpathSync(group.manager)
          };
        }
        await scope.run(guix, [
          "repl",
          bootstrap,
          "register-roots",
          ...group.roots.map((root) => required(plan.roots[root], "Missing Guix root").profile)
        ]);
        rmSync(group.imageRoot, { force: true });
      })
    );
    const failures = results.filter((result) => result.status === "rejected").map((result) => result.reason);
    if (failures.length) throw new AggregateError(failures, failures.map(String).join("; "));
  }
  const file = join(plan.output, "guix-profiles.json");
  writeFileSync(file, JSON.stringify(profiles));
  writeFileSync(join(plan.output, "guix-runtime"), realpathSync(runtimeProfile));
  writeFileSync(join(plan.output, "guix-manager"), realpathSync(required(groups[0], "Missing Guix group").manager));
  return {
    ...process.env,
    GUIX_BUILD_OPTIONS: void 0,
    WORKBENCH_GUIX_PROFILES_FILE: file,
    WORKBENCH_GUIX_TIME_MACHINE_PROFILE: realpathSync(runtimeProfile),
    WORKBENCH_GUIX_MANAGER: realpathSync(required(groups[0], "Missing Guix group").manager)
  };
}
if (isMainScript(import.meta.url)) {
  const output = process.env.WORKBENCH_MANAGED_OUTPUT ?? "/output";
  const paths = strings(
    JSON.parse(readFileSync(required(process.env.WORKBENCH_ROOTS_FILE, "Missing roots file"), "utf8")),
    "Invalid managed roots"
  );
  const roots = paths.map((path, index) => ({
    path,
    profile: join(output, "profiles", String(index))
  }));
  mkdirSync(join(output, "profiles"), { recursive: true });
  const guix = guixChannelGroups(process.cwd(), roots).map((group, index) => ({
    ...group,
    manager: join(output, `manager-${String(index)}`),
    runtime: join(output, `runtime-${String(index)}`),
    imageRoot: join(output, `environments-${String(index)}`)
  }));
  const plan = validateManagedPlan({
    builder: "guix",
    system: managedSystem(),
    cores: Number(process.env.WORKBENCH_MANAGED_CORES),
    maxJobs: Number(process.env.WORKBENCH_MANAGED_JOBS),
    output,
    runtimeOwner: output,
    roots,
    guix,
    runtime: guix[0]?.runtime,
    imageRoot: join(output, "image-root")
  });
  await withManagedProcesses(async (scope) => {
    await prepareGuixProfiles(plan, scope);
  });
}
export {
  prepareGuixProfiles
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInByZXBhcmUtZ3VpeC1wcm9maWxlcy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgaXNNYWluU2NyaXB0IH0gZnJvbSBcIi4vc2NyaXB0LWVudHJ5Lm1qc1wiO1xuaW1wb3J0IHsgcmVxdWlyZWQsIHN0cmluZ3MgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgdHlwZSBNYW5hZ2VkUHJvY2Vzc1Njb3BlLCB3aXRoTWFuYWdlZFByb2Nlc3NlcyB9IGZyb20gXCIuL21hbmFnZWQtcHJvY2Vzcy5tanNcIjtcbmltcG9ydCB7IHJhbmRvbVVVSUQgfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IHJlYWRGaWxlU3luYywgcmVhbHBhdGhTeW5jLCByZW5hbWVTeW5jLCBybVN5bmMsIHN5bWxpbmtTeW5jLCB3cml0ZUZpbGVTeW5jLCBta2RpclN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7XG4gIGd1aXhDaGFubmVsR3JvdXBzLFxuICB2YWxpZGF0ZU1hbmFnZWRQbGFuLFxufSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9tYW5hZ2VkLWNvbnRyYWN0Lm1qc1wiO1xuaW1wb3J0IHsgbWFuYWdlZFN5c3RlbSwgd3JpdGVHdWl4U3lzdGVtRmlsZSB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtc3lzdGVtLm1qc1wiO1xuXG5mdW5jdGlvbiBsaW5rKHRhcmdldDogc3RyaW5nLCBwYXRoOiBzdHJpbmcpIHtcbiAgY29uc3QgdGVtcG9yYXJ5ID0gYCR7cGF0aH0uJHtyYW5kb21VVUlEKCl9LnBhcnRpYWxgO1xuICB0cnkge1xuICAgIHN5bWxpbmtTeW5jKHJlYWxwYXRoU3luYyh0YXJnZXQpLCB0ZW1wb3JhcnkpO1xuICAgIHJlbmFtZVN5bmModGVtcG9yYXJ5LCBwYXRoKTtcbiAgfSBmaW5hbGx5IHtcbiAgICBybVN5bmModGVtcG9yYXJ5LCB7IGZvcmNlOiB0cnVlIH0pO1xuICB9XG59XG5cbi8qKiBFdmFsdWF0ZSBlYWNoIGdyb3VwIHdpdGggaXRzIHBpbm5lZCBHdWl4OyBvbmx5IHJlYWxpemVkIHN0b3JlIHByb2ZpbGVzIGNyb3NzIGludG8gZmluYWwgaW1hZ2UgYXNzZW1ibHkuICovXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gcHJlcGFyZUd1aXhQcm9maWxlcyh2YWx1ZTogdW5rbm93biwgc2NvcGU6IE1hbmFnZWRQcm9jZXNzU2NvcGUpIHtcbiAgY29uc3QgcGxhbiA9IHZhbGlkYXRlTWFuYWdlZFBsYW4odmFsdWUpO1xuICBpZiAocGxhbi5idWlsZGVyICE9PSBcImd1aXhcIikgdGhyb3cgbmV3IEVycm9yKFwiRXhwZWN0ZWQgR3VpeCBwcmVwYXJhdGlvbiBwbGFuXCIpO1xuICBjb25zdCBncm91cHMgPSByZXF1aXJlZChwbGFuLmd1aXgsIFwiTWlzc2luZyBHdWl4IGNoYW5uZWwgZ3JvdXBzXCIpO1xuICBjb25zdCBydW50aW1lUHJvZmlsZSA9IHJlcXVpcmVkKHBsYW4ucnVudGltZSwgXCJNaXNzaW5nIEd1aXggcnVudGltZVwiKTtcbiAgY29uc3QgcHJvZmlsZXMgPSBuZXcgQXJyYXk8eyBwYXRoOiBzdHJpbmc7IHByb2ZpbGU6IHN0cmluZzsgcnVudGltZTogc3RyaW5nOyBtYW5hZ2VyOiBzdHJpbmcgfT4ocGxhbi5yb290cy5sZW5ndGgpO1xuICBjb25zdCBvcHRpb25zID0gW2AtLWNvcmVzPSR7U3RyaW5nKHBsYW4uY29yZXMpfWAsIGAtLW1heC1qb2JzPSR7U3RyaW5nKHBsYW4ubWF4Sm9icyl9YF07XG4gIGNvbnN0IGJvb3RzdHJhcCA9IGpvaW4oaW1wb3J0Lm1ldGEuZGlybmFtZSwgXCJjaS1ndWl4LWJvb3RzdHJhcC5zY21cIik7XG4gIGZvciAoY29uc3QgZ3JvdXAgb2YgZ3JvdXBzKVxuICAgIHNjb3BlLmRlZmVyKCgpID0+IHtcbiAgICAgIHJtU3luYyhncm91cC5pbWFnZVJvb3QsIHsgZm9yY2U6IHRydWUgfSk7XG4gICAgfSk7XG4gIGZvciAobGV0IG9mZnNldCA9IDA7IG9mZnNldCA8IGdyb3Vwcy5sZW5ndGg7IG9mZnNldCArPSBwbGFuLm1heEpvYnMpIHtcbiAgICBjb25zdCByZXN1bHRzID0gYXdhaXQgUHJvbWlzZS5hbGxTZXR0bGVkKFxuICAgICAgZ3JvdXBzLnNsaWNlKG9mZnNldCwgb2Zmc2V0ICsgcGxhbi5tYXhKb2JzKS5tYXAoYXN5bmMgKGdyb3VwLCBwb3NpdGlvbikgPT4ge1xuICAgICAgICBjb25zdCBpbmRleCA9IG9mZnNldCArIHBvc2l0aW9uO1xuICAgICAgICBjb25zdCBtYW5hZ2VyID0gYXdhaXQgc2NvcGUucnVuKFwiZ3VpeFwiLCBbXCJ0aW1lLW1hY2hpbmVcIiwgXCItQ1wiLCBncm91cC5jaGFubmVscywgLi4ub3B0aW9uc10sIHsgY2FwdHVyZTogdHJ1ZSB9KTtcbiAgICAgICAgbGluayhtYW5hZ2VyLCBncm91cC5tYW5hZ2VyKTtcbiAgICAgICAgY29uc3QgZ3VpeCA9IGpvaW4oZ3JvdXAubWFuYWdlciwgXCJiaW4vZ3VpeFwiKTtcbiAgICAgICAgYXdhaXQgc2NvcGUucnVuKGd1aXgsIFtcInJlcGxcIiwgYm9vdHN0cmFwLCBcInJlZ2lzdGVyLXJvb3RzXCIsIGdyb3VwLm1hbmFnZXJdKTtcbiAgICAgICAgY29uc3QgcnVudGltZSA9XG4gICAgICAgICAgcGxhbi5zeXN0ZW0gPT09IG1hbmFnZWRTeXN0ZW0ocHJvY2Vzcy5hcmNoKVxuICAgICAgICAgICAgPyBtYW5hZ2VyXG4gICAgICAgICAgICA6IGF3YWl0IHNjb3BlLnJ1bihcbiAgICAgICAgICAgICAgICBndWl4LFxuICAgICAgICAgICAgICAgIFtcInJlcGxcIiwgYm9vdHN0cmFwLCBcInByb2ZpbGUtZm9yLXN5c3RlbVwiLCBncm91cC5jaGFubmVscywgcGxhbi5zeXN0ZW0sIFN0cmluZyhwbGFuLmNvcmVzKV0sXG4gICAgICAgICAgICAgICAgeyBjYXB0dXJlOiB0cnVlIH0sXG4gICAgICAgICAgICAgICk7XG4gICAgICAgIGxpbmsocnVudGltZSwgZ3JvdXAucnVudGltZSk7XG4gICAgICAgIGF3YWl0IHNjb3BlLnJ1bihndWl4LCBbXCJyZXBsXCIsIGJvb3RzdHJhcCwgXCJyZWdpc3Rlci1yb290c1wiLCBncm91cC5ydW50aW1lXSk7XG4gICAgICAgIGNvbnN0IHJvb3RzRmlsZSA9IGpvaW4ocGxhbi5vdXRwdXQsIGBndWl4LXJvb3RzLSR7U3RyaW5nKGluZGV4KX0uanNvbmApO1xuICAgICAgICB3cml0ZUZpbGVTeW5jKFxuICAgICAgICAgIHJvb3RzRmlsZSxcbiAgICAgICAgICBKU09OLnN0cmluZ2lmeShncm91cC5yb290cy5tYXAoKHJvb3QpID0+IHJlcXVpcmVkKHBsYW4ucm9vdHNbcm9vdF0sIFwiTWlzc2luZyBHdWl4IHJvb3RcIikucGF0aCkpLFxuICAgICAgICApO1xuICAgICAgICBjb25zdCBlbnYgPSB7XG4gICAgICAgICAgLi4ucHJvY2Vzcy5lbnYsXG4gICAgICAgICAgR1VJWF9CVUlMRF9PUFRJT05TOiB1bmRlZmluZWQsXG4gICAgICAgICAgV09SS0JFTkNIX1JPT1RTX0ZJTEU6IHJvb3RzRmlsZSxcbiAgICAgICAgICBXT1JLQkVOQ0hfR1VJWF9QUk9GSUxFU19GSUxFOiB1bmRlZmluZWQsXG4gICAgICAgICAgV09SS0JFTkNIX0dVSVhfVElNRV9NQUNISU5FX1BST0ZJTEU6IHJlYWxwYXRoU3luYyhncm91cC5ydW50aW1lKSxcbiAgICAgICAgfTtcbiAgICAgICAgcm1TeW5jKGdyb3VwLmltYWdlUm9vdCwgeyBmb3JjZTogdHJ1ZSB9KTtcbiAgICAgICAgY29uc3QgZGVmaW5pdGlvbiA9IGpvaW4ocGxhbi5vdXRwdXQsIGBndWl4LWVudmlyb25tZW50cy0ke1N0cmluZyhpbmRleCl9LnNjbWApO1xuICAgICAgICB3cml0ZUd1aXhTeXN0ZW1GaWxlKGRlZmluaXRpb24sIGpvaW4ocHJvY2Vzcy5jd2QoKSwgXCIuZGV2Y29udGFpbmVyL2d1aXgvZW52aXJvbm1lbnRzLnNjbVwiKSwgcGxhbi5zeXN0ZW0pO1xuICAgICAgICBjb25zdCBlbnZpcm9ubWVudHMgPSBhd2FpdCBzY29wZS5ydW4oXG4gICAgICAgICAgZ3VpeCxcbiAgICAgICAgICBbXCJidWlsZFwiLCAuLi5vcHRpb25zLCBgLS1zeXN0ZW09JHtwbGFuLnN5c3RlbX1gLCBgLS1yb290PSR7Z3JvdXAuaW1hZ2VSb290fWAsIFwiLWZcIiwgZGVmaW5pdGlvbl0sXG4gICAgICAgICAgeyBjYXB0dXJlOiB0cnVlLCBlbnYgfSxcbiAgICAgICAgKTtcbiAgICAgICAgZm9yIChjb25zdCBbbG9jYWwsIHJvb3RdIG9mIGdyb3VwLnJvb3RzLmVudHJpZXMoKSkge1xuICAgICAgICAgIGNvbnN0IHByb2ZpbGUgPSByZXF1aXJlZChwbGFuLnJvb3RzW3Jvb3RdLCBcIk1pc3NpbmcgR3VpeCByb290XCIpO1xuICAgICAgICAgIGxpbmsoam9pbihlbnZpcm9ubWVudHMsIFwic2hhcmUvd29ya2JlbmNoL2Vudmlyb25tZW50c1wiLCBTdHJpbmcobG9jYWwpKSwgcHJvZmlsZS5wcm9maWxlKTtcbiAgICAgICAgICBwcm9maWxlc1tyb290XSA9IHtcbiAgICAgICAgICAgIHBhdGg6IHByb2ZpbGUucGF0aCxcbiAgICAgICAgICAgIHByb2ZpbGU6IHJlYWxwYXRoU3luYyhwcm9maWxlLnByb2ZpbGUpLFxuICAgICAgICAgICAgcnVudGltZTogcmVhbHBhdGhTeW5jKGdyb3VwLnJ1bnRpbWUpLFxuICAgICAgICAgICAgbWFuYWdlcjogcmVhbHBhdGhTeW5jKGdyb3VwLm1hbmFnZXIpLFxuICAgICAgICAgIH07XG4gICAgICAgIH1cbiAgICAgICAgYXdhaXQgc2NvcGUucnVuKGd1aXgsIFtcbiAgICAgICAgICBcInJlcGxcIixcbiAgICAgICAgICBib290c3RyYXAsXG4gICAgICAgICAgXCJyZWdpc3Rlci1yb290c1wiLFxuICAgICAgICAgIC4uLmdyb3VwLnJvb3RzLm1hcCgocm9vdCkgPT4gcmVxdWlyZWQocGxhbi5yb290c1tyb290XSwgXCJNaXNzaW5nIEd1aXggcm9vdFwiKS5wcm9maWxlKSxcbiAgICAgICAgXSk7XG4gICAgICAgIHJtU3luYyhncm91cC5pbWFnZVJvb3QsIHsgZm9yY2U6IHRydWUgfSk7XG4gICAgICB9KSxcbiAgICApO1xuICAgIGNvbnN0IGZhaWx1cmVzID0gcmVzdWx0cy5maWx0ZXIoKHJlc3VsdCkgPT4gcmVzdWx0LnN0YXR1cyA9PT0gXCJyZWplY3RlZFwiKS5tYXAoKHJlc3VsdCk6IHVua25vd24gPT4gcmVzdWx0LnJlYXNvbik7XG4gICAgaWYgKGZhaWx1cmVzLmxlbmd0aCkgdGhyb3cgbmV3IEFnZ3JlZ2F0ZUVycm9yKGZhaWx1cmVzLCBmYWlsdXJlcy5tYXAoU3RyaW5nKS5qb2luKFwiOyBcIikpO1xuICB9XG4gIGNvbnN0IGZpbGUgPSBqb2luKHBsYW4ub3V0cHV0LCBcImd1aXgtcHJvZmlsZXMuanNvblwiKTtcbiAgd3JpdGVGaWxlU3luYyhmaWxlLCBKU09OLnN0cmluZ2lmeShwcm9maWxlcykpO1xuICB3cml0ZUZpbGVTeW5jKGpvaW4ocGxhbi5vdXRwdXQsIFwiZ3VpeC1ydW50aW1lXCIpLCByZWFscGF0aFN5bmMocnVudGltZVByb2ZpbGUpKTtcbiAgd3JpdGVGaWxlU3luYyhqb2luKHBsYW4ub3V0cHV0LCBcImd1aXgtbWFuYWdlclwiKSwgcmVhbHBhdGhTeW5jKHJlcXVpcmVkKGdyb3Vwc1swXSwgXCJNaXNzaW5nIEd1aXggZ3JvdXBcIikubWFuYWdlcikpO1xuICByZXR1cm4ge1xuICAgIC4uLnByb2Nlc3MuZW52LFxuICAgIEdVSVhfQlVJTERfT1BUSU9OUzogdW5kZWZpbmVkLFxuICAgIFdPUktCRU5DSF9HVUlYX1BST0ZJTEVTX0ZJTEU6IGZpbGUsXG4gICAgV09SS0JFTkNIX0dVSVhfVElNRV9NQUNISU5FX1BST0ZJTEU6IHJlYWxwYXRoU3luYyhydW50aW1lUHJvZmlsZSksXG4gICAgV09SS0JFTkNIX0dVSVhfTUFOQUdFUjogcmVhbHBhdGhTeW5jKHJlcXVpcmVkKGdyb3Vwc1swXSwgXCJNaXNzaW5nIEd1aXggZ3JvdXBcIikubWFuYWdlciksXG4gIH07XG59XG5cbi8vIFRoZSBmYWxsYmFjayBidWlsZGVyIGhhcyBpdHMgb3duIHBlcnNpc3RlbnQgc3RvcmU7IGl0cyB0ZW1wb3JhcnkgbGlua3MgYmVsb25nIHRvIHRoYXQgYnVpbGRlcidzIG91dHB1dCBkaXJlY3RvcnkuXG5pZiAoaXNNYWluU2NyaXB0KGltcG9ydC5tZXRhLnVybCkpIHtcbiAgY29uc3Qgb3V0cHV0ID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX01BTkFHRURfT1VUUFVUID8/IFwiL291dHB1dFwiO1xuICBjb25zdCBwYXRocyA9IHN0cmluZ3MoXG4gICAgSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMocmVxdWlyZWQocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JPT1RTX0ZJTEUsIFwiTWlzc2luZyByb290cyBmaWxlXCIpLCBcInV0ZjhcIikpLFxuICAgIFwiSW52YWxpZCBtYW5hZ2VkIHJvb3RzXCIsXG4gICk7XG4gIGNvbnN0IHJvb3RzID0gcGF0aHMubWFwKChwYXRoLCBpbmRleCkgPT4gKHtcbiAgICBwYXRoLFxuICAgIHByb2ZpbGU6IGpvaW4ob3V0cHV0LCBcInByb2ZpbGVzXCIsIFN0cmluZyhpbmRleCkpLFxuICB9KSk7XG4gIG1rZGlyU3luYyhqb2luKG91dHB1dCwgXCJwcm9maWxlc1wiKSwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gIGNvbnN0IGd1aXggPSBndWl4Q2hhbm5lbEdyb3Vwcyhwcm9jZXNzLmN3ZCgpLCByb290cykubWFwKChncm91cCwgaW5kZXgpID0+ICh7XG4gICAgLi4uZ3JvdXAsXG4gICAgbWFuYWdlcjogam9pbihvdXRwdXQsIGBtYW5hZ2VyLSR7U3RyaW5nKGluZGV4KX1gKSxcbiAgICBydW50aW1lOiBqb2luKG91dHB1dCwgYHJ1bnRpbWUtJHtTdHJpbmcoaW5kZXgpfWApLFxuICAgIGltYWdlUm9vdDogam9pbihvdXRwdXQsIGBlbnZpcm9ubWVudHMtJHtTdHJpbmcoaW5kZXgpfWApLFxuICB9KSk7XG4gIGNvbnN0IHBsYW4gPSB2YWxpZGF0ZU1hbmFnZWRQbGFuKHtcbiAgICBidWlsZGVyOiBcImd1aXhcIixcbiAgICBzeXN0ZW06IG1hbmFnZWRTeXN0ZW0oKSxcbiAgICBjb3JlczogTnVtYmVyKHByb2Nlc3MuZW52LldPUktCRU5DSF9NQU5BR0VEX0NPUkVTKSxcbiAgICBtYXhKb2JzOiBOdW1iZXIocHJvY2Vzcy5lbnYuV09SS0JFTkNIX01BTkFHRURfSk9CUyksXG4gICAgb3V0cHV0LFxuICAgIHJ1bnRpbWVPd25lcjogb3V0cHV0LFxuICAgIHJvb3RzLFxuICAgIGd1aXgsXG4gICAgcnVudGltZTogZ3VpeFswXT8ucnVudGltZSxcbiAgICBpbWFnZVJvb3Q6IGpvaW4ob3V0cHV0LCBcImltYWdlLXJvb3RcIiksXG4gIH0pO1xuICBhd2FpdCB3aXRoTWFuYWdlZFByb2Nlc3Nlcyhhc3luYyAoc2NvcGUpID0+IHtcbiAgICBhd2FpdCBwcmVwYXJlR3VpeFByb2ZpbGVzKHBsYW4sIHNjb3BlKTtcbiAgfSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLG9CQUFvQjtBQUM3QixTQUFTLFVBQVUsZUFBZTtBQUNsQyxTQUFtQyw0QkFBNEI7QUFDL0QsU0FBUyxrQkFBa0I7QUFDM0IsU0FBUyxjQUFjLGNBQWMsWUFBWSxRQUFRLGFBQWEsZUFBZSxpQkFBaUI7QUFDdEcsU0FBUyxZQUFZO0FBQ3JCO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBQ1AsU0FBUyxlQUFlLDJCQUEyQjtBQUVuRCxTQUFTLEtBQUssUUFBZ0IsTUFBYztBQUMxQyxRQUFNLFlBQVksR0FBRyxJQUFJLElBQUksV0FBVyxDQUFDO0FBQ3pDLE1BQUk7QUFDRixnQkFBWSxhQUFhLE1BQU0sR0FBRyxTQUFTO0FBQzNDLGVBQVcsV0FBVyxJQUFJO0FBQUEsRUFDNUIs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LElBQ0wsR0FBRyxRQUFRO0FBQUEsSUFDWCxvQkFBb0I7QUFBQSxJQUNwQiw4QkFBOEI7QUFBQSxJQUM5QixxQ0FBcUMsYUFBYSxjQUFjO0FBQUEsSUFDaEUsd0JBQXdCLGFBQWEsU0FBUyxPQUFPLENBQUMsR0FBRyxvQkFBb0IsRUFBRSxPQUFPO0FBQUEsRUFDeEY7QUFDRjtBQUdBLElBQUksYUFBYSxZQUFZLEdBQUcsR0FBRztBQUNqQyxRQUFNLFNBQVMsUUFBUSxJQUFJLDRCQUE0QjtBQUN2RCxRQUFNLFFBQVE7QUFBQSxJQUNaLEtBQUssTUFBTSxhQUFhLFNBQVMsUUFBUSxJQUFJLHNCQUFzQixvQkFBb0IsR0FBRyxNQUFNLENBQUM7QUFBQSxJQUNqRztBQUFBLEVBQ0Y7QUFDQSxRQUFNLFFBQVEsTUFBTSxJQUFJLENBQUMsTUFBTSxXQUFXO0FBQUEsSUFDeEM7QUFBQSxJQUNBLFNBQVMsS0FBSyxRQUFRLFlBQVksT0FBTyxLQUFLLENBQUM7QUFBQSxFQUNqRCxFQUFFO0FBQ0YsWUFBVSxLQUFLLFFBQVEsVUFBVSxHQUFHLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFDdkQsUUFBTSxPQUFPLGtCQUFrQixRQUFRLElBQUksR0FBRyxLQUFLLEVBQUUsSUFBSSxDQUFDLE9BQU8sV0FBVztBQUFBLElBQzFFLEdBQUc7QUFBQSxJQUNILFNBQVMsS0FBSyxRQUFRLFdBQVcsT0FBTyxLQUFLLENBQUMsRUFBRTtBQUFBLElBQ2hELFNBQVMsS0FBSyxRQUFRLFdBQVcsT0FBTyxLQUFLLENBQUMsRUFBRTtBQUFBLElBQ2hELFdBQVcsS0FBSyxRQUFRLGdCQUFnQixPQUFPLEtBQUssQ0FBQyxFQUFFO0FBQUEsRUFDekQsRUFBRTtBQUNGLFFBQU0sT0FBTyxvQkFBb0I7QUFBQSxJQUMvQixTQUFTO0FBQUEsSUFDVCxRQUFRLGNBQWM7QUFBQSxJQUN0QixPQUFPLE9BQU8sUUFBUSxJQUFJLHVCQUF1QjtBQUFBLElBQ2pELFNBQVMsT0FBTyxRQUFRLElBQUksc0JBQXNCO0FBQUEsSUFDbEQ7QUFBQSxJQUNBLGNBQWM7QUFBQSxJQUNkO0FBQUEsSUFDQTtBQUFBLElBQ0EsU0FBUyxLQUFLLENBQUMsR0FBRztBQUFBLElBQ2xCLFdBQVcsS0FBSyxRQUFRLFlBQVk7QUFBQSxFQUN0QyxDQUFDO0FBQ0QsUUFBTSxxQkFBcUIsT0FBTyxVQUFVO0FBQzFDLFVBQU0sb0JBQW9CLE1BQU0sS0FBSztBQUFBLEVBQ3ZDLENBQUM7QUFDSDsiLCJuYW1lcyI6W10sImZpbGUiOiJzY3JpcHRzL3ByZXBhcmUtZ3VpeC1wcm9maWxlcy5tanMifQ==
