import { CILifecycle, executeCI } from "../app/src/core/execution/ci/support/ci-lifecycle.mjs";
import { readHostedCIImage } from "../app/src/core/execution/ci/support/ci-image-contract.mjs";
import { runCIEntry } from "./ci-errors.mts";
import { CIOperation } from "../app/src/core/execution/ci/support/ci-operations.mjs";
import {
  errorFrom,
  required,
  record,
  records,
  string,
  strings,
  stringRecord,
} from "../app/src/core/runtime/values.mjs";

interface HostedMatrix {
  paths: string[];
  os?: string;
  architecture?: string;
  environment?: string;
  runtime?: string;
  version?: string;
}
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { targetEnvironment, targetPhases, readCITargets } from "../app/src/core/execution/ci/support/ci-contract.mjs";
import { readWorkerReport } from "../app/src/core/execution/ci/support/ci-worker-results.mjs";
import { ciEvidenceEnvironment, writeCheckQualification } from "../app/src/core/execution/ci/support/ci-reports.mjs";
import {
  createRunReport,
  runReportedTargetAsync,
  runSucceeded,
  writeRunReport,
} from "../app/src/core/execution/ci/support/ci-results.mjs";

const lifecycle = new CILifecycle();
await runCIEntry("Hosted CI operation", async () => {
  try {
    const raw = record(JSON.parse(required(process.env.CI_MATRIX, "CI_MATRIX is required")), "Invalid hosted matrix");
    const matrix: HostedMatrix = { paths: strings(raw.paths, "Missing matrix paths") };
    for (const name of ["os", "architecture", "environment", "runtime", "version"] as const)
      if (raw[name] !== undefined) matrix[name] = string(raw[name], "Invalid matrix field");
    const kind = process.argv[2];
    if (kind === "environment") {
      const architecture = matrix.environment === "devcontainer" ? "x64" : matrix.architecture;
      if (process.platform !== "linux" || architecture !== process.arch)
        throw new Error("Hosted environments require their declared native Linux architecture");
      matrix.architecture = architecture;
    }
    const cli = join(process.cwd(), "bin/workbench.mjs");
    const inspect = (...args: string[]) => executeCI(process.execPath, [cli, ...args], { capture: true });
    async function run(args: string[], env = process.env) {
      await lifecycle.checkpoint();
      await executeCI(process.execPath, args, { env });
    }
    await run([cli, "project", "add", process.cwd()]);
    const catalog = readCITargets(JSON.parse(await inspect("check", "matrix", "--targets")));
    const targets = catalog.filter((target) => {
      if (!matrix.paths.includes(target.path)) return false;
      if (kind === "native" && target.kind === "compatibility")
        return target.os === matrix.os && target.architecture === matrix.architecture;
      if (target.kind !== kind) return false;
      if (kind === "native") return target.os === matrix.os && target.architecture === matrix.architecture;
      if (kind === "environment")
        return target.environment === matrix.environment && target.architecture === matrix.architecture;
      return (
        target.runtime === matrix.runtime &&
        target.version === matrix.version &&
        target.architecture === (matrix.architecture ?? "x64")
      );
    });
    if (!targets.length) throw new Error("Hosted job has no configured targets");
    const encoded = (await inspect("config", "get", "ci.images", "--scope", "project")).trim();
    const images = encoded === "<unset>" ? {} : stringRecord(JSON.parse(encoded), "Invalid CI images");
    const builder =
      kind === "environment"
        ? matrix.environment === "nix-docker"
          ? "nix"
          : required(matrix.environment, "Missing matrix environment")
        : "native";
    const profile = process.platform === "linux" ? images[builder] : undefined;
    if (["nix", "guix"].includes(builder) && !profile)
      throw new Error(`${builder} CI requires a prepared profile in ci.images`);
    const reports = join(required(process.env.RUNNER_TEMP, "RUNNER_TEMP is required"), "workbench-reports");
    mkdirSync(reports, { recursive: true });
    if (profile) {
      const selection = join(reports, "targets.json");
      writeFileSync(selection, JSON.stringify(targets));
      const prepared = raw.images === undefined ? undefined : join(reports, "image.json");
      if (prepared) {
        const image = records(raw.images, "Invalid CI image handoff")
          .map(readHostedCIImage)
          .find((entry) => entry.profile === profile && entry.platform === `linux-${process.arch}`);
        if (!image) throw new Error(`CI pipeline did not resolve the image for '${profile}'`);
        if ("failure" in image) throw new Error(image.failure);
        writeFileSync(prepared, JSON.stringify(image) + "\n");
      }
      const resultFile = join(reports, "results.json");
      let failure: Error | undefined;
      try {
        await run([
          cli,
          "ci-image-job",
          profile,
          "--targets",
          selection,
          "--reports",
          reports,
          "--result",
          resultFile,
          ...(prepared ? ["--prepared", prepared] : []),
          ...(kind === "environment" ? ["--operation", CIOperation.Checks] : []),
        ]);
      } catch (error) {
        failure = errorFrom(error);
      }
      const result = readWorkerReport(
        resultFile,
        targets.map(({ id }) => id),
        reports,
        kind ?? "hosted checks",
        failure,
      );
      writeCheckQualification(
        reports,
        required(process.env.GITHUB_SHA, "Missing revision"),
        kind ?? "checks",
        targets,
        result,
      );
      if (failure) throw failure;
      if (!runSucceeded(result)) throw new Error("Hosted image checks did not complete successfully");
    } else {
      if (builder === "devcontainer") await run([cli, "tools", "install", "--devcontainer"]);
      const result = createRunReport(
        targets.map((target) => target.id),
        reports,
      );
      const save = () => {
        writeRunReport(join(reports, "results.json"), result);
      };
      save();
      for (const target of targets) {
        await runReportedTargetAsync(
          result,
          target.id,
          join(process.cwd(), target.path, "coverage"),
          async (report) => {
            const env = {
              ...process.env,
              ...targetEnvironment(target),
              ...ciEvidenceEnvironment(join(process.cwd(), target.path), report),
              RUNNER_TEMP: report,
            };
            for (const phase of targetPhases(target)) await run(["scripts/ci-run.mjs", phase], env);
          },
        );
        save();
      }
      writeCheckQualification(
        reports,
        required(process.env.GITHUB_SHA, "Missing revision"),
        kind ?? "checks",
        targets,
        result,
      );
      if (!runSucceeded(result))
        throw new Error(
          result.targets
            .filter((target) => !target.success)
            .map((target) => `${target.id}: ${target.error ?? "operation failed"}; reports: ${target.report}`)
            .join("\n"),
        );
    }
  } finally {
    lifecycle.close();
  }
});
