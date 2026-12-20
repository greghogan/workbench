import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";

const [output = process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_DIST_DIR, distribution = process.env.WORKBENCH_DISTRIBUTION_ROOT] =
  process.argv.slice(2);
if (!output || !distribution) throw new Error("Select the packaged Gradle outputs and the Workbench installation");

const { withManagedProcesses } = await import(pathToFileURL(join(distribution, "scripts/managed-process.mjs")).href);
const packages = resolve(output);
await withManagedProcesses(async ({ run, defer }) => {
  const cwd = mkdtempSync(join(tmpdir(), "workbench-kotlin-packages-"));
  defer(() => rmSync(cwd, { recursive: true, force: true }));
  const check = async (name, command, args) => {
    const result = await run(command, args, { cwd, capture: true, timeout: 30_000 });
    assert.equal(result, "3", `${name} package returned an unexpected word count`);
  };
  const backend = join(packages, "backend");
  await check("backend", "java", [
    "-cp",
    [join(backend, "workbench-count.jar"), join(backend, "lib", "*")].join(delimiter),
    "MainKt",
  ]);
  for (const [name, module] of [
    ["nodeRuntime", "node-runtime"],
    ["wasmWeb", "wasm-web"],
    ["wasmCommand", "wasm-command"],
  ]) {
    await check(name, process.execPath, [join(packages, name, `workbench-kotlin-reference-${module}.mjs`)]);
  }
});
