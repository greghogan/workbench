import { expect, test } from "vitest";
import type { CITarget } from "../../../../src/core/execution/ci/ci-targets.ts";
import {
  CIOperation,
  focusCIJobs,
  ciJobTargets,
  plannedCIJobs,
  consumerJourneys,
} from "../../../../src/core/execution/ci/support/ci-operations.mts";
import { ciBottlenecks } from "../../../../src/core/execution/ci/support/ci-results.mts";
test("focused execution keeps consumer coverage on its original platform owner", () => {
  const base = {
    kind: "native" as const,
    os: "linux",
    architecture: "x64",
    environment: "native",
    release: false,
    checks: [],
  };
  const targets: CITarget[] = [
    { ...base, id: "application", path: ".", integration: true, phases: ["native-check", "integration"] },
    { ...base, id: "java-a", path: "examples/a", phases: ["native-check"] },
    { ...base, id: "java-b", path: "examples/b", phases: ["native-check"] },
  ];
  const jobs = plannedCIJobs(
    targets,
    new Map([
      ["examples/a", "java"],
      ["examples/b", "java"],
    ]),
    ["java", "zig"],
  );
  const consumers = (selection: typeof jobs) =>
    selection.flatMap((job) =>
      ciJobTargets(job).flatMap(({ target, consumer }) =>
        consumer ? [[target.id, ...consumerJourneys(consumer)]] : [],
      ),
    );
  expect(consumers(focusCIJobs(jobs, targets))).toEqual(consumers(jobs));
  const shared = jobs.find((job) => job.operation === CIOperation.Integration);
  expect(shared?.consumer).toEqual({ kind: "shared", remaining: ["zig"] });
  for (const target of targets) {
    const subset = focusCIJobs(jobs, [target]);
    expect(consumers(subset)).toEqual(consumers(jobs).filter((entry) => entry[0] === target.id));
  }
});
test("longest setup and scheduling waits do not add overlapping consumer spans", () => {
  const summary = ciBottlenecks([
    { phase: "language/wait for native", milliseconds: 3510 },
    { phase: "app/worker admission", milliseconds: 2189 },
    { phase: "app/worker setup", milliseconds: 1702 },
    { phase: "language/worker elapsed", milliseconds: 8397 },
    { phase: "language/cleanup", milliseconds: 600 },
  ]);
  expect(summary).toEqual([
    "wait language/wait for native 3.5 s",
    "setup app/worker setup 1.7 s",
    "execution language/worker elapsed 8.4 s",
    "cleanup language/cleanup 0.6 s",
  ]);
});
