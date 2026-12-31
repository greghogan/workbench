import { required } from "../../../../src/core/runtime/invariants.ts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  executeHostedCISelection,
  executePreparedCISelection,
  runHostedCITarget,
} from "../../../../src/core/execution/ci/ci-hosted-target.ts";
import { ciTargets, type CITarget } from "../../../../src/core/execution/ci/ci-targets.ts";
import { ciDestination } from "../../../../src/core/execution/ci/ci-destinations.ts";
import { CIProvider } from "../../../../src/core/execution/ci/ci-hosting.ts";
import { readConfig } from "../../../../src/core/projects/project-configuration.ts";
import { acquireCIImage } from "../../../../src/core/execution/ci/ci-images.ts";
import { installContainerTools } from "../../../../src/core/toolchains/native/native-tools.ts";
import { withPreparedProfile } from "../../../../src/core/artifacts/offline-profiles.ts";
import { withExecutionEnvironment } from "../../../../src/core/execution/environments/execution-context.ts";
import { executeCITargets } from "../../../../src/core/execution/ci/support/ci-execution.mjs";
import {
  createRunReport,
  parseRunReport,
  writeRunReport,
} from "../../../../src/core/execution/ci/support/ci-results.mjs";
import { CIOperation } from "../../../../src/core/execution/ci/support/ci-operations.mjs";
import { executeCI } from "../../../../src/core/execution/ci/support/ci-lifecycle.mjs";
import type { AcquiredCIImage } from "../../../../src/core/execution/ci/support/ci-image-contract.mjs";
vi.mock("../../../../src/core/execution/ci/ci-targets.ts", async (original) => ({
  ...(await original<typeof import("../../../../src/core/execution/ci/ci-targets.ts")>()),
  ciTargets: vi.fn(),
}));
vi.mock("../../../../src/core/execution/ci/ci-destinations.ts", () => ({ ciDestination: vi.fn() }));
vi.mock("../../../../src/core/projects/project-configuration.ts", () => ({ readConfig: vi.fn() }));
vi.mock("../../../../src/core/execution/ci/ci-images.ts", () => ({ acquireCIImage: vi.fn() }));
vi.mock("../../../../src/core/toolchains/native/native-tools.ts", () => ({ installContainerTools: vi.fn() }));
vi.mock("../../../../src/core/artifacts/offline-profiles.ts", () => ({ withPreparedProfile: vi.fn() }));
vi.mock("../../../../src/core/execution/ci/support/ci-execution.mjs", () => ({ executeCITargets: vi.fn() }));
vi.mock("../../../../src/core/execution/ci/support/ci-lifecycle.mjs", async (original) => ({
  ...(await original<typeof import("../../../../src/core/execution/ci/support/ci-lifecycle.mjs")>()),
  executeCI: vi.fn().mockResolvedValue(""),
}));
vi.mock("../../../../src/core/projects/project-context.ts", () => ({ distributionRoot: () => "/distribution" }));
const roots: string[] = [];
let root: string;
let target: Extract<CITarget, { kind: "native" }>;
const executePreparedProfile = vi.fn<Parameters<Parameters<typeof withPreparedProfile>[3]>[0]>();
const image: AcquiredCIImage = {
  version: 1,
  profile: "native",
  platform: process.arch === "arm64" ? "linux-arm64" : "linux-x64",
  inputs: "a".repeat(64),
  image: `sha256:${"b".repeat(64)}`,
  reference: "registry.example/group/project/native:inputs",
  published: `registry.example/group/project/native@sha256:${"c".repeat(64)}`,
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "workbench-hosted-target-"));
  roots.push(root);
  target = {
    id: "selected",
    kind: "native",
    path: ".",
    os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform,
    architecture: process.arch,
    environment: "native",
    phases: ["native-install", "native-check", "integration", "release"],
    integration: true,
    release: true,
    checks: [],
  };
  vi.mocked(ciTargets).mockReturnValue([target]);
  vi.mocked(ciDestination).mockReturnValue({
    remote: "gitlab",
    provider: CIProvider.GitLab,
    repository: "https://gitlab.example/group/project",
    registries: { native: "registry.example/group/project/native" },
  });
  vi.mocked(readConfig).mockReturnValue({});
  vi.mocked(installContainerTools).mockResolvedValue();
  vi.mocked(withPreparedProfile).mockImplementation((_root, _profile, _options, action) =>
    action(executePreparedProfile),
  );
});
afterEach(() => {
  vi.resetAllMocks();
  for (const path of roots.splice(0)) rmSync(path, { recursive: true, force: true });
});
test("unknown and foreign platform selections cannot start target work", async () => {
  await expect(runHostedCITarget(root, "unknown", "gitlab", "reports")).rejects.toThrow(/Unknown CI target/);
  target.architecture = process.arch === "arm64" ? "x64" : "arm64";
  await expect(runHostedCITarget(root, target.id, "gitlab", "reports")).rejects.toThrow(/native OS and architecture/);
  expect(executeCITargets).not.toHaveBeenCalled();
  expect(acquireCIImage).not.toHaveBeenCalled();
});
test("native worker phases inherit the authorized snapshot runtime and checkout owner", async () => {
  const environment = {
    WORKBENCH_EPHEMERAL_CHECKOUT: "1",
    WORKBENCH_LOCAL_CONFIG_ROOT: "/registered",
    WORKBENCH_DISTRIBUTION_ROOT: root,
  };
  const run = createRunReport([target.id], join(root, "reports"));
  vi.mocked(executeCITargets).mockResolvedValueOnce(run);

  await expect(
    withExecutionEnvironment(environment, () =>
      executeHostedCISelection(root, [target], "reports", { operation: CIOperation.Checks }),
    ),
  ).rejects.toThrow(/CI target failed/);
  expect(vi.mocked(executeCITargets).mock.calls[0]?.[0].env).toEqual(environment);
});
test("native targets retain all selected phases and fail when their shared execution report fails", async () => {
  vi.mocked(executeCITargets).mockImplementation((options) => {
    const run = createRunReport(
      options.targets.map((t) => t.id),
      options.reports,
    );
    writeRunReport(options.resultFile, run);
    return Promise.resolve(run);
  });
  await expect(runHostedCITarget(root, target.id, "gitlab", "reports")).rejects.toThrow(/CI target failed/);
  expect(vi.mocked(executeCITargets).mock.calls[0]?.[0].targets[0]?.phases).toEqual(target.phases);
  expect(
    JSON.parse(
      readFileSync(
        required(vi.mocked(executeCITargets).mock.calls[0]?.[0].resultFile, "Expected retained native report"),
        "utf8",
      ),
    ) as unknown,
  ).toMatchObject({
    targets: [{ id: target.id, success: false }],
  });
  const passed = createRunReport([target.id], join(root, "reports"));
  for (const result of passed.targets) {
    result.success = true;
    result.started = result.finished = new Date().toISOString();
    delete result.error;
  }
  vi.mocked(executeCITargets).mockResolvedValueOnce(passed);
  await expect(runHostedCITarget(root, target.id, "gitlab", "reports")).resolves.toBeUndefined();
});
test.skipIf(process.platform !== "linux")(
  "unavailable prepared images cannot fall back to host installation",
  async () => {
    vi.mocked(readConfig).mockReturnValue({ ci: { images: { native: "native" } } });
    vi.mocked(acquireCIImage).mockRejectedValue(new Error("Required published image is unavailable"));
    await expect(runHostedCITarget(root, target.id, "gitlab", "reports")).rejects.toThrow(/published image/);
    expect(withPreparedProfile).not.toHaveBeenCalled();
    expect(installContainerTools).not.toHaveBeenCalled();
    expect(executeCITargets).not.toHaveBeenCalled();
  },
);
test.skipIf(process.platform !== "linux")(
  "prepared targets require complete results for the selected target",
  async () => {
    vi.mocked(readConfig).mockReturnValue({ ci: { images: { native: "native" } } });
    vi.mocked(acquireCIImage).mockResolvedValue(image);
    executePreparedProfile.mockImplementation((_command, options) => {
      writeFileSync(
        join(required(options?.reports, "Expected guest reports"), "guest-results.json"),
        JSON.stringify({ version: 1, targets: [], errors: [] }),
      );
      return Promise.resolve();
    });
    await expect(runHostedCITarget(root, target.id, "gitlab", "reports")).rejects.toThrow(/invalid target results/);
    expect(
      JSON.parse(
        readFileSync(
          join(
            required(executePreparedProfile.mock.calls[0]?.[1]?.reports, "Expected retained image report"),
            "image.json",
          ),
          "utf8",
        ),
      ) as unknown,
    ).toEqual(image);
    expect(executeCITargets).not.toHaveBeenCalled();
    executePreparedProfile.mockImplementation((_command, options) => {
      const passed = createRunReport([target.id], options?.reports ?? "");
      for (const result of passed.targets) {
        result.success = true;
        result.started = result.finished = new Date().toISOString();
        delete result.error;
      }
      writeRunReport(join(required(options?.reports, "Expected guest reports"), "guest-results.json"), passed);
      return Promise.resolve();
    });
    await expect(runHostedCITarget(root, target.id, "gitlab", "reports")).resolves.toBeUndefined();
    expect(installContainerTools).toHaveBeenCalledWith(root);
    vi.mocked(installContainerTools).mockRejectedValueOnce(new Error("Container companion acquisition failed"));
    const executions = executePreparedProfile.mock.calls.length;
    await expect(runHostedCITarget(root, target.id, "gitlab", "reports")).rejects.toThrow(
      /companion acquisition failed/,
    );
    expect(executePreparedProfile.mock.calls.length).toBe(executions);
    executePreparedProfile.mockResolvedValueOnce();
    await expect(runHostedCITarget(root, target.id, "gitlab", "reports")).rejects.toThrow(/ENOENT/);
  },
);

test("worker partitions reuse the prepared runtime and send each guest only its selected roots", async () => {
  const check = { name: "test", role: "test", command: ["test"], source: undefined };
  const selection = (["offline", "online"] as const).map((ciNetwork) => ({
    ...target,
    id: ciNetwork,
    path: ciNetwork,
    checks: [{ ...check, ciNetwork }],
  }));
  executePreparedProfile.mockImplementation((_command, options) => {
    const reports = required(options?.reports, "Expected guest reports");
    const network = required(options?.env?.WORKBENCH_CI_CHECK_NETWORK, "Expected guest network");
    expect(options?.network).toBe(network === "offline" ? "none" : "host");
    expect(options?.env?.WORKBENCH_CHECK_SCOPED).toBe("1");
    const sent = JSON.parse(readFileSync(join(reports, "targets.json"), "utf8")) as CITarget[];
    expect(sent.map(({ id }) => id)).toEqual([network]);
    const report = createRunReport([network], reports);
    for (const result of report.targets) {
      result.success = true;
      result.started = result.finished = new Date().toISOString();
      delete result.error;
    }
    writeRunReport(join(reports, "guest-results.json"), report);
    return Promise.resolve();
  });
  const run = await executePreparedCISelection(root, selection, join(root, "reports"), {
    operation: CIOperation.Checks,
    preparedRuntime: true,
    profile: "native",
    image: image.image,
  });
  expect(run.errors).toEqual([]);
  expect(run.targets.map(({ id, partitions }) => [id, partitions?.map(({ network }) => network)])).toEqual([
    ["offline", ["offline"]],
    ["online", ["online"]],
  ]);
});

test.each([CIOperation.Checks, CIOperation.Release])(
  "prepared %s reuse selected inputs and preserve release evidence",
  async (operation) => {
    const selected: CITarget = { ...target, path: "selected-root", toolchain: "alternate" };
    const candidate = join(root, "candidate");
    mkdirSync(candidate);
    writeFileSync(join(candidate, "archive"), "exact tested candidate");
    executePreparedProfile.mockImplementation((_command, options) => {
      const reports = required(options?.reports, "Expected guest reports");
      const report = createRunReport([selected.id], reports);
      for (const result of report.targets) {
        result.success = true;
        result.started = result.finished = new Date().toISOString();
        delete result.error;
      }
      writeRunReport(join(reports, "guest-results.json"), report);
      const packaged = join(reports, "candidate", "archive");
      if (operation === CIOperation.Release) {
        expect(options?.env?.WORKBENCH_CI_CANDIDATE).toBe("/reports/candidate");
        expect(readFileSync(packaged, "utf8")).toBe("exact tested candidate");
      } else {
        expect(options?.env?.WORKBENCH_CI_CANDIDATE).toBeUndefined();
        expect(existsSync(packaged)).toBe(false);
      }
      return Promise.resolve();
    });
    await executeHostedCISelection(root, [selected], "reports", { operation, profile: "native", image, candidate });
    expect(withPreparedProfile).toHaveBeenCalledExactlyOnceWith(
      root,
      "native",
      {
        image: image.image,
        selections: [{ path: "selected-root", toolchain: "alternate" }],
        timings: expect.any(Array) as unknown[],
      },
      expect.any(Function),
    );
    expect(
      executePreparedProfile.mock.calls.map(([, options]) => [
        options?.network,
        options?.env?.WORKBENCH_CI_CHECK_NETWORK,
      ]),
    ).toEqual(
      operation === CIOperation.Checks
        ? [
            ["none", "offline"],
            ["host", "online"],
          ]
        : [["none", "offline"]],
    );
  },
);

test("a language job passes prepared consumers to a disconnected container", async () => {
  target.path = "library";
  const directory = join(root, "reports"),
    candidate = join(root, "candidate");
  mkdirSync(candidate);
  writeFileSync(join(candidate, "archive"), "candidate package");
  let volume: string | undefined;
  executePreparedProfile.mockImplementation((command, options) => {
    const reports = required(options?.reports, "Expected guest reports");
    if (command.includes("--fixture-phase")) {
      expect(command).toContain("/run/workbench-consumer/fixtures");
      expect(command).toContain("/run/workbench-consumer/candidate");
      const output = join(reports, options?.network === "host" ? "prepare" : "check");
      mkdirSync(output, { recursive: true });
      writeFileSync(
        join(output, "results.json"),
        JSON.stringify({
          version: 3,
          kind: "workbench-consumer-integration",
          status: "passed",
          success: true,
          profiles: [
            {
              status: "passed",
              cases: ["go-new-project", "go-adoption"].map((name) => ({ name, status: "passed", durationMs: 1 })),
            },
          ],
        }),
      );
      const scratch = required(options?.consumerScratch, "Expected volume for consumer fixtures");
      if (options?.network === "host") {
        expect(command).toContain("prepare");
        expect(scratch.candidate).toBe(candidate);
        expect(options.githubAPI).toBe(true);
        volume = scratch.volume;
      } else {
        expect(options?.network).toBe("none");
        expect(command).toContain("check");
        expect(scratch).toEqual({ volume });
        expect(options?.githubAPI).toBe(false);
      }
    } else {
      const run = createRunReport([target.id], reports);
      const result = required(run.targets[0], "Expected the example result");
      result.success = true;
      result.started = result.finished = new Date().toISOString();
      delete result.error;
      writeRunReport(join(reports, "guest-results.json"), run);
    }
    return Promise.resolve();
  });
  const report = await executePreparedCISelection(root, [target], directory, {
    profile: "native",
    image: image.image,
    operation: CIOperation.Checks,
    candidate,
    consumerLanguage: "go",
  });
  expect(report.errors).toEqual([]);
  expect(executePreparedProfile.mock.calls.map(([, options]) => options?.network)).toEqual([
    "none",
    "host",
    "host",
    "none",
  ]);
  expect(existsSync(join(directory, "consumer/fixtures"))).toBe(false);
  expect(executeCI).toHaveBeenCalledWith("docker", ["volume", "create", volume], { capture: true });
  expect(executeCI).toHaveBeenCalledWith("docker", ["volume", "rm", volume]);
});

test.each(["offline", "online"])(
  "a failure in %s retains independent outcomes from both partitions",
  async (failed) => {
    target.checks = [
      { name: "Unit tests", role: "test", command: [], source: undefined, ciNetwork: "offline" },
      { name: "Locked advisory scan", role: "advisory", command: [], source: undefined, ciNetwork: "online" },
    ];
    const reports = join(root, "local-rehearsal");
    const began = new Date("2026-01-01T00:00:00Z").toISOString();
    const online = new Date("2026-01-01T00:01:00Z").toISOString();
    executePreparedProfile.mockImplementation((_command, options) => {
      const directory = required(options?.reports, "Expected guest reports");
      const result = createRunReport([target.id], directory);
      const outcome = required(result.targets[0], "Expected a target result");
      const network = options?.network === "none" ? "offline" : "online";
      outcome.success = network !== failed;
      outcome.started = network === "offline" ? began : online;
      outcome.finished = online;
      if (outcome.success) delete outcome.error;
      else outcome.error = `${failed} check failed`;
      writeRunReport(join(directory, "guest-results.json"), result);
      return outcome.success ? Promise.resolve() : Promise.reject(new Error("Container exited with status 1"));
    });
    const run = await executePreparedCISelection(root, [target], reports, {
      profile: image.profile,
      image: image.image,
      operation: CIOperation.Checks,
    });
    const result = required(run.targets[0], "Expected one combined target");
    expect(run.errors).toEqual([]);
    expect(result).toMatchObject({
      success: false,
      started: began,
      finished: online,
      error: `${failed} check failed`,
      partitions: [
        { network: "offline", success: failed !== "offline", checks: ["Unit tests"], started: began, finished: online },
        {
          network: "online",
          success: failed !== "online",
          checks: ["Locked advisory scan"],
          started: online,
          finished: online,
        },
      ],
    });
    for (const partition of ["offline", "online"])
      expect(existsSync(join(result.report, partition, "guest-results.json"))).toBe(true);
    expect(parseRunReport(JSON.parse(JSON.stringify(run)) as unknown, [target.id], reports)).toEqual(run);
  },
);

test("an online-only plan skips the empty offline container and retains phase timings", async () => {
  target.checks = [{ name: "Advisory scan", role: "advisory", command: [], source: undefined, ciNetwork: "online" }];
  const reports = join(root, "local-rehearsal");
  executePreparedProfile.mockImplementation((_command, options) => {
    const directory = required(options?.reports, "Expected guest reports");
    const report = createRunReport([target.id], directory);
    const result = required(report.targets[0], "Expected a target result");
    result.success = true;
    result.started = result.finished = new Date().toISOString();
    delete result.error;
    writeRunReport(join(directory, "guest-results.json"), report);
    return Promise.resolve();
  });
  const run = await executePreparedCISelection(root, [target], reports, {
    profile: image.profile,
    image: image.image,
    operation: CIOperation.Checks,
  });
  expect(executePreparedProfile).toHaveBeenCalledTimes(1);
  expect(executePreparedProfile.mock.calls[0]?.[1]?.network).toBe("host");
  expect(run.targets[0]?.partitions).toMatchObject([{ network: "online", checks: ["Advisory scan"] }]);
  expect(run.timings?.map(({ phase }) => phase)).toEqual(["dependency preparation", "online"]);
  expect(parseRunReport(JSON.parse(JSON.stringify(run)) as unknown, [target.id], reports)).toEqual(run);
});

test("failed dependency preparation retains its own timing and failure before any check starts", async () => {
  target.checks = ["Selected", "Other"].map((name) => ({
    name,
    role: "test",
    command: [],
    source: undefined,
    ciNetwork: "offline",
  }));
  vi.mocked(withPreparedProfile).mockRejectedValueOnce(new Error("dependency archive unavailable"));
  const run = await executePreparedCISelection(root, [target], join(root, "reports"), {
    profile: image.profile,
    image: image.image,
    operation: CIOperation.Checks,
    nativeCheck: "Selected",
  });
  expect(run.targets[0]?.partitions).toMatchObject([{ network: "offline", checks: ["Selected"], success: false }]);
  expect(run.errors).toEqual([{ phase: "dependency preparation", message: "dependency archive unavailable" }]);
  expect(run.timings?.map(({ phase }) => phase)).toEqual(["dependency preparation"]);
  expect(run.timings?.[0]?.milliseconds).toBeGreaterThanOrEqual(0);
  expect(run.targets[0]).toMatchObject({ success: false, error: "dependency archive unavailable" });
  expect(executePreparedProfile).not.toHaveBeenCalled();
});
