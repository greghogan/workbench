import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const module = process.argv[2];
const scratch = mkdtempSync(join(dirname(dirname(module)), "browser-"));
try {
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
  const timeout = 30_000;
  const browser = spawnSync(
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
    { encoding: "utf8", timeout },
  );
  if (browser.error?.code === "ETIMEDOUT")
    throw new Error(`Kotlin browser did not finish within ${timeout} ms.\n${browser.stdout}\n${browser.stderr}`, {
      cause: browser.error,
    });
  if (browser.error) throw browser.error;
  if (browser.status !== 0 || !browser.stdout.includes('<output id="result">3</output>')) {
    throw new Error(
      `Kotlin browser verification failed (${browser.signal ?? `exit ${browser.status}`})\n${browser.stdout}\n${browser.stderr}`,
    );
  }
  console.log("Kotlin JavaScript returned 3 in Chromium");
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
