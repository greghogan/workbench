import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "../app/src/core/projects/project-configuration.ts";
import { ciTargets, preparedTargetInputs } from "../app/src/core/execution/ci/ci-targets.ts";
import { ciPlatform } from "../app/src/core/execution/ci/ci-hosting.ts";
import { acquireCIImage } from "../app/src/core/execution/ci/ci-images.ts";
import { withPreparedProfile } from "../app/src/core/artifacts/offline-profiles.ts";
import { installContainerTools } from "../app/src/core/toolchains/native/native-tools.ts";
import { withCIJobOwner } from "../app/src/core/execution/ci/ci-workspace.ts";
import { executeCI } from "../app/src/core/execution/ci/support/ci-lifecycle.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import { diagnosticFiles } from "./ci-diagnostic-groups.mts";
import { candidateRevision, hostTarget } from "./ci-candidate-source.mts";
import { runCIEntry } from "./ci-errors.mts";
import { isMainScript } from "./script-entry.mts";

export function planDiagnostic(root: string, target: string, profile: string, group: string) {
  const files = diagnosticFiles(group, target);
  const config = readConfig(root);
  const toolchain = profile === "development" ? undefined : profile;
  const selected = ciTargets(root).find(
    (item) =>
      item.kind === "native" &&
      item.path === "." &&
      `${item.os}-${item.architecture}` === target &&
      item.toolchain === toolchain &&
      item.checks.some((check) => check.role === "test" || check.role === "coverage"),
  );
  if (!selected) throw new Error(`Diagnostic target ${target} and profile ${profile} are not configured for tests`);
  const platform = ciPlatform(selected.os, selected.architecture);
  const node = toolchain
    ? config.toolchains?.profiles?.find((entry) => entry.name === toolchain)?.tools?.node
    : readFileSync(join(root, ".node-version"), "utf8").trim();
  if (!node) throw new Error(`Diagnostic profile ${profile} needs an exact Node pin`);
  return {
    selection: preparedTargetInputs(selected),
    runner: platform.github,
    architecture: platform.architecture,
    node,
    files,
    image: selected.os === "linux" ? config.ci?.images?.native : undefined,
  };
}

if (isMainScript(import.meta.url))
  await runCIEntry("Native diagnostics", async () => {
    const mode = process.argv[2];
    const root = process.cwd();
    const target = required(process.env.DIAGNOSTIC_TARGET, "Missing diagnostic target");
    const profile = required(process.env.DIAGNOSTIC_PROFILE, "Missing diagnostic profile");
    const group = required(process.env.DIAGNOSTIC_GROUP, "Missing diagnostic group");
    const plan = planDiagnostic(root, target, profile, group);
    if (mode === "plan") {
      appendFileSync(
        required(process.env.GITHUB_OUTPUT, "Missing workflow output"),
        `runner=${plan.runner}\narchitecture=${plan.architecture}\nnode=${plan.node}\nimage=${plan.image ?? ""}\n`,
      );
      return;
    }
    if (mode !== "run") throw new Error("Select diagnostic plan or run");
    if (target !== hostTarget()) throw new Error(`Expected native ${target}, got ${hostTarget()}`);
    const revision = candidateRevision();
    if (revision !== process.env.GITHUB_SHA) throw new Error("Diagnostic checkout differs from the selected revision");
    const reports = join(required(process.env.RUNNER_TEMP, "Missing runner scratch"), "native-diagnostics");
    mkdirSync(reports, { recursive: true });
    const start = performance.now();
    writeFileSync(
      join(reports, "selection.json"),
      JSON.stringify({ revision, target, profile, group, ...plan }) + "\n",
    );
    console.log(`Diagnostic ${revision} · ${target} · Node ${plan.node} · ${plan.files.join(", ")}`);
    const toolchain = plan.selection.toolchain ? ["--toolchain", plan.selection.toolchain] : [];
    const shell = ["bin/workbench.mjs", "shell", "--path", ".", "--environment", "native", ...toolchain, "--", "node"];
    const command = ["scripts/ci-diagnostic-tests.mts", group, target, plan.node];
    const prepared = () => {
      const milliseconds = performance.now() - start;
      writeFileSync(join(reports, "preparation-time.json"), JSON.stringify({ milliseconds }) + "\n");
      console.log(`Diagnostic preparation: ${(milliseconds / 1000).toFixed(1)}s`);
    };
    await executeCI(process.execPath, ["bin/workbench.mjs", "project", "add", "."]);
    const imageProfile = plan.image;
    if (imageProfile) {
      const image = await acquireCIImage(root, imageProfile);
      await installContainerTools(root);
      await withCIJobOwner(root, () =>
        withPreparedProfile(
          root,
          imageProfile,
          { image: image.image, selections: [plan.selection] },
          async (execute) => {
            prepared();
            await execute(
              ["sh", "-euc", 'node "$1" project add .; exec node "$@"', "workbench", ...shell, ...command, "/reports"],
              { reports, network: "none" },
            );
          },
        ),
      );
      return;
    }
    for (const args of [
      ["tools", "install", "--path", ".", "--exclude-tool", "miri", ...toolchain],
      ["prepare", "--path", ".", "--environment", "native", ...toolchain],
    ])
      await executeCI(process.execPath, ["bin/workbench.mjs", ...args]);
    prepared();
    await executeCI(process.execPath, [...shell, ...command, reports]);
  });
