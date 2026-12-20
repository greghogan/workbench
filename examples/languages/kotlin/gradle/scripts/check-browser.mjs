import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const [target, module] = process.argv.slice(2);
const distribution = process.env.WORKBENCH_DISTRIBUTION_ROOT;
if (!target || !module || !distribution) throw new Error("Select a prepared Workbench Kotlin browser target");
const { withManagedProcesses } = await import(pathToFileURL(join(distribution, "scripts/managed-process.mjs")).href);
await withManagedProcesses(async ({ run, defer }) => {
  const scratch = mkdtempSync(join(dirname(dirname(module)), "browser-"));
  defer(() => rmSync(scratch, { recursive: true, force: true }));
  const site = join(scratch, "site");
  cpSync(dirname(module), site, { recursive: true });
  const page = join(site, "index.html");
  writeFileSync(
    page,
    `<!doctype html>
<html lang="en">
<title>Kotlin browser verification</title>
<output id="result">Pending</output>
<script>
  const report = document.querySelector("#result");
  console.log = (result) => { report.textContent = result; };
  addEventListener("unhandledrejection", (event) => { report.textContent = String(event.reason); });
</script>
<script type="module" src="./${basename(module)}"></script>
`,
  );
  // Scoped Linux checks and offline containers already isolate this local
  // fixture, and can prevent Chromium from creating a nested user namespace.
  const linux = process.platform === "linux";
  const offlineContainer =
    linux && process.env.WORKBENCH_DEVCONTAINER === "1" && process.env.WORKBENCH_OFFLINE === "1";
  const isolated = offlineContainer || (linux && process.env.WORKBENCH_CHECK_SCOPED === "1");
  const rendered = await run(
    "chrome-headless-shell",
    [
      ...(isolated ? ["--no-sandbox"] : []),
      // Direct child startup also works under user-mode emulation.
      ...(offlineContainer ? ["--no-zygote"] : []),
      "--allow-file-access-from-files",
      "--disable-background-networking",
      "--virtual-time-budget=5000",
      "--dump-dom",
      "--user-data-dir=" + join(scratch, "profile"),
      pathToFileURL(page).href,
    ],
    { capture: true, timeout: 30_000, limit: 1024 * 1024 },
  );
  if (!rendered.includes('<output id="result">3</output>'))
    throw new Error(`Kotlin ${target} returned an unexpected result in Chromium.\n${rendered}`);
  console.log(`Kotlin ${target} returned 3 in Chromium`);
});
