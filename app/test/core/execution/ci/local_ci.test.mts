import { repositoryTemplate } from "../../../fixtures/git-template.mts";
import { fixtureToolTable } from "../../../fixtures/project-pin.mts";
import { fixtureToolAsset } from "../../../fixtures/tool-asset.mjs";
import { registerProject } from "../../../../src/core/projects/project-registry.ts";
import { required } from "../../../../src/core/runtime/invariants.ts";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { ciJobGroups } from "../../../../src/core/execution/ci/ci-job-plan.ts";
import { CIOperation } from "../../../../src/core/execution/ci/support/ci-operations.mjs";
import { ciTargets } from "../../../../src/core/execution/ci/ci-targets.ts";
import { routedPlan } from "../../../../src/core/execution/ci/worker-plan.ts";
import { localCIPlan, listLocalCI, rehearsalDocker } from "../../../../src/core/execution/ci/local-ci.ts";
import {
  forkCapturedCIRepository,
  forkCapturedCIWorktree,
  removeCapturedCIWorktree,
  snapshotCIProject,
} from "../../../../src/core/execution/ci/ci-workspace.ts";
import { nativeTools } from "../../../../src/core/toolchains/native/native-assets.ts";
import { synchronize } from "../../../../src/core/records/sync.ts";
import * as assets from "../../../../src/core/toolchains/native/native-assets.ts";
import { collectReports, reportState } from "../../../../src/core/execution/ci/support/ci-reports.mjs";
import { CILifecycle } from "../../../../src/core/execution/ci/support/ci-lifecycle.mjs";

const repository = resolve(import.meta.dirname, "../../../../..");
const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", repository);
  const root = mkdtempSync(join(tmpdir(), "workbench-local-ci-test-"));
  temporary.push(root);
  return root;
}
function git(root: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}
const copyBaseline = repositoryTemplate();

function initialize(root: string, refFormat?: string) {
  copyBaseline(root, refFormat, (seed) => {
    git(seed, "init", "--quiet", ...(refFormat ? [`--ref-format=${refFormat}`] : []));
    git(seed, "config", "user.email", "fixture@example.invalid");
    git(seed, "config", "user.name", "Fixture");
    writeFileSync(join(seed, "tracked"), "original");
    git(seed, "add", ".");
    git(seed, "commit", "--quiet", "-m", "fixture");
  });
}

test("target reports exclude stale evidence and retain identical content freshly rewritten by the target", () => {
  const root = fixture();
  const coverage = join(root, "coverage");
  expect(reportState(coverage)).toEqual({});
  mkdirSync(coverage);
  writeFileSync(join(coverage, "coverage-summary.json"), "baseline");
  writeFileSync(join(coverage, "coverage-final.json"), "previous target");
  writeFileSync(join(coverage, "tests.json"), "same result");
  utimesSync(join(coverage, "tests.json"), 1, 1);
  const before = reportState(coverage);
  chmodSync(join(coverage, "coverage-final.json"), 0o600);
  writeFileSync(join(coverage, "tests.json"), "same result");
  mkdirSync(join(coverage, "nested"));
  writeFileSync(join(coverage, "nested/tests.xml"), "current target");
  const destination = join(root, "report");
  collectReports(coverage, destination, before);
  expect(readFileSync(join(destination, "tests.json"), "utf8")).toBe("same result");
  expect(readFileSync(join(destination, "nested/tests.xml"), "utf8")).toBe("current target");
  expect(existsSync(join(destination, "coverage-final.json"))).toBe(false);
  expect(existsSync(join(destination, "coverage-summary.json"))).toBe(false);
  expect(readFileSync(join(coverage, "coverage-final.json"), "utf8")).toBe("previous target");
  const unchanged = join(root, "unchanged");
  collectReports(coverage, unchanged, reportState(coverage));
  expect(existsSync(unchanged)).toBe(false);
  if (process.platform !== "win32") {
    symlinkSync("missing", join(coverage, "broken"));
    expect(() => reportState(coverage)).toThrow(/only real files/);
  }
});

test("local and hosted CI assign the same checks, network access and phases to each Linux x64 operation", () => {
  // The two planners group targets differently. Compare the work, independently of job labels and ordering.
  const units = (jobs: ReturnType<typeof localCIPlan>["operations"]) =>
    jobs
      .flatMap(({ operation, targets }) =>
        targets.map(({ id, checks, phases }) =>
          JSON.stringify([id, operation, phases, checks.map(({ name, role, ciNetwork }) => [name, role, ciNetwork])]),
        ),
      )
      .sort();
  const hosted = ciJobGroups(repository)
    .filter((group) => group.os === "linux" && group.architecture === "x64")
    .flatMap((group) => group.jobs);
  expect(units(localCIPlan(repository, { release: true }).operations)).toEqual(units(hosted));
});

test("local rehearsal preserves every configured Linux x64 native, compatibility, and managed target", () => {
  const all = ciTargets(repository);
  const plan = localCIPlan(repository, { release: true });
  const ordinary = localCIPlan(repository);
  expect(ordinary.selected.some((target) => target.release)).toBe(false);
  expect(plan.selected.map(({ id }) => id)).toEqual(
    all.filter((target) => target.os === "linux" && target.architecture === "x64").map(({ id }) => id),
  );
  expect(new Set(plan.selected.map(({ kind }) => kind))).toEqual(new Set(["native", "environment"]));
  expect(plan.selected.filter(({ kind }) => kind === "environment").map(({ environment }) => environment)).toEqual(
    expect.arrayContaining(["guix", "nix"]),
  );
  expect(plan.excluded.every(({ reason }) => reason.includes("no emulation"))).toBe(true);
  expect(new Set(all.map(({ id }) => id)).size).toBe(all.length);
  const native = plan.selected.find((target) => target.kind === "native" && target.release);
  const focused = localCIPlan(repository, {
    target: [required(native, "Expected fixture value: native").id],
  });
  expect(focused.selected).toEqual([
    {
      ...native,
      release: false,
      phases: ["native-install", "native-check", "integration"],
      checks: required(native, "Expected fixture value: native").checks.filter(
        (check) => !["release", "release-verify"].includes(check.role),
      ),
    },
  ]);
  expect(focused.excluded.some(({ reason }) => reason === "outside selected targets")).toBe(true);
  expect(focused.operations.map(({ operation }) => operation)).toEqual(["checks", "integration"]);
  const shared = required(
    plan.operations.find((job) => job.consumer?.kind === "shared"),
    "Missing shared consumer job",
  );
  expect(focused.operations.find((job) => job.operation === CIOperation.Integration)?.consumer).toEqual(
    shared.consumer,
  );
  expect(shared.consumer).toEqual({ kind: "shared", remaining: [] });
  expect(
    localCIPlan(repository, { path: "." }).operations.find((job) => job.operation === CIOperation.Integration)
      ?.consumer,
  ).toEqual(shared.consumer);
  expect(ordinary.packages).toEqual([]);
  expect(focused.packages).toEqual([]);
  expect(plan.packages.some(({ row }) => row.requirements.abi === "musl")).toBe(true);
  expect(plan.packages.some(({ row }) => row.builder === "guix")).toBe(true);
  const python = localCIPlan(repository, { path: "examples/languages/python", release: true });
  expect(python.selected.every(({ path }) => path === "examples/languages/python")).toBe(true);
  expect(python.excluded.some(({ reason }) => reason === "outside selected root")).toBe(true);
  expect(python.packages.map(({ row }) => row.profile).sort()).toEqual(["python-guix-portable", "python-nix-closure"]);
  expect(() => localCIPlan(repository, { target: ["missing"] })).toThrow(/configured CI target/);
  expect(() => localCIPlan(repository, { path: "missing" })).toThrow(/configured CI root/);
  expect(() => localCIPlan(repository, { target: [] })).toThrow(/no configured Linux x64 targets/);
  expect(() =>
    localCIPlan(repository, {
      target: [
        required(
          all.find((target) => target.os === "windows"),
          'Expected fixture value: all.find((target) => target.os === "windows")',
        ).id,
      ],
    }),
  ).toThrow(/no configured Linux x64 targets/);
});

test.skipIf(process.platform !== "linux" || process.arch !== "x64")(
  "the public CI command executes the advertised allocation without a single-job wrapper",
  () => {
    const root = fixture();
    initialize(root);
    mkdirSync(join(root, "workbench"));
    mkdirSync(join(root, "app"));
    mkdirSync(join(root, "clients"));
    writeFileSync(
      join(root, "workbench/config.toml"),
      `schema_version=1\n${fixtureToolTable}[compatibility]\nrequired=false\n[markdown]\nwrap_width=120\n[citations]\nlibrary_dir="library/citations"\n[ci]\noperating_systems=["linux"]\nenvironments=[]\n` +
        [".", "app"]
          .map(
            (path) =>
              `[[check]]\nname="Fixture ${path} test"\npath="${path}"\nrole="test"\ncommand=["node","-e","process.exit(0)"]\n`,
          )
          .join(""),
    );
    writeFileSync(
      join(root, "workbench/projects.toml"),
      '[[project]]\nid="fixture"\npath="."\n[[language_root]]\nlanguage="typescript"\npath="."\nci_compatibility=false\n[[language_root]]\nlanguage="typescript"\npath="app"\nci_compatibility=false\n',
    );
    for (const directory of [root, join(root, "app")]) {
      writeFileSync(join(directory, ".node-version"), process.versions.node);
      writeFileSync(join(directory, "package.json"), JSON.stringify({ engines: { node: ">=22.0.0" } }));
    }
    writeFileSync(
      join(root, "workbench/CHARTER.md"),
      readFileSync(join(repository, "app/resources/verification/CHARTER.md")),
    );
    synchronize(root);
    writeFileSync(join(root, "clients/docker"), '#!/bin/sh\necho "fixture Docker unavailable" >&2\nexit 2\n', {
      mode: 0o700,
    });
    const env = {
      ...process.env,
      PATH: join(root, "clients") + delimiter + (process.env.PATH ?? ""),
      WORKBENCH_PROJECT_ROOT: root,
      WORKBENCH_DISTRIBUTION_ROOT: repository,
      WORKBENCH_CONFIG_HOME: join(root, "preferences"),
      WORKBENCH_DATA_HOME: join(root, "data"),
      WORKBENCH_CPUS: undefined,
      WORKBENCH_MAX_JOBS: "8",
    };
    const invoke = (...args: string[]) =>
      spawnSync(process.execPath, [join(repository, "bundle/main.cjs"), "ci", ...args], {
        cwd: root,
        env,
        encoding: "utf8",
      });
    registerProject(root, "fixture");
    const advertised = invoke("--json");
    expect(advertised.status, advertised.stdout + advertised.stderr).toBe(0);
    const planned = JSON.parse(advertised.stdout) as ReturnType<typeof localCIPlan>;
    expect(planned.resources.cpusPerJob).toBe(planned.resources.availableCpus);
    expect(planned.resources.maxJobs).toBe(
      Math.min(
        planned.resources.availableCpus,
        planned.operations.reduce((count, job) => count + job.targets.length, 0),
      ),
    );
    const executed = invoke();
    expect(executed.status).not.toBe(0);
    const reports = /Local CI reports and release artifacts: (.+)/.exec(executed.stdout)?.[1];
    expect(reports).toBeTruthy();
    temporary.push(resolve(required(reports, "Expected fixture value"), ".."));
    expect(executed.stdout + executed.stderr).toContain("fixture Docker unavailable");
    const actual = JSON.parse(
      readFileSync(join(required(reports, "Expected fixture value"), "plan.json"), "utf8"),
    ) as ReturnType<typeof localCIPlan>;
    expect(actual.selected).toEqual(planned.selected);
    expect(actual.resources).toEqual(planned.resources);
  },
);

test("plan presentation is read only and exposes commands, provenance, exclusions, and platform limits", () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const selection = { path: "examples/languages/python" };
  const routed = routedPlan(repository, selection);
  listLocalCI(repository, selection, true);
  const json = JSON.parse(String(required(log.mock.calls[0], "Expected fixture value: log.mock.calls[0]")[0])) as
    ReturnType<typeof localCIPlan> | NonNullable<typeof routed>["plan"];
  const targets = json.selected.map((entry) => ("target" in entry ? entry.target : entry));
  expect(
    required(
      targets.find(({ kind }) => kind === "native"),
      "Expected fixture value",
    ).checks.some(
      ({ role, source }) =>
        role === "coverage" &&
        required(source, "Expected fixture value").replaceAll("\\", "/").includes("python/automation.toml"),
    ),
  ).toBe(true);
  expect(required(json.excluded[0], "Expected fixture value").reason).toBeTruthy();
  log.mockClear();
  listLocalCI(repository, { path: "examples/languages/python" });
  const table = log.mock.calls.flat().join("\n");
  if (routed) {
    expect(table).toContain(required(targets[0], "Expected a selected route").id);
    expect(table).toContain("source=");
    return;
  }
  expect(table).toContain("TARGET");
  expect(table).toContain("without emulation");
  expect(table).toContain("registry publication");
});

test.skipIf(process.platform === "win32")(
  "snapshots preserve staged and unstaged work, deletions, new inputs, summaries, and broken links without touching the index",
  async () => {
    const root = fixture();
    initialize(root);
    writeFileSync(join(root, "deleted"), "delete me");
    git(root, "add", "deleted");
    git(root, "commit", "--quiet", "-m", "delete fixture");
    writeFileSync(join(root, "tracked"), "staged");
    git(root, "add", "tracked");
    writeFileSync(join(root, "tracked"), "pending");
    rmSync(join(root, "deleted"));
    writeFileSync(join(root, "new"), "new input");
    mkdirSync(join(root, "coverage"));
    writeFileSync(join(root, "coverage/coverage-summary.json"), "baseline");
    git(root, "add", "coverage/coverage-summary.json");
    writeFileSync(join(root, ".gitignore"), "node_modules\ncoverage/coverage-final.json\n");
    writeFileSync(join(root, "coverage/coverage-final.json"), "ignored report");
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules/large"), "ignored dependency");
    symlinkSync("missing", join(root, "broken"));
    const before = readFileSync(join(root, ".git/index"));
    const destination = join(fixture(), "snapshot");
    await snapshotCIProject(root, destination);
    expect(readFileSync(join(root, ".git/index"))).toEqual(before);
    expect(readFileSync(join(root, "tracked"), "utf8")).toBe("pending");
    expect(git(root, "show", ":tracked")).toBe("staged");
    expect(readFileSync(join(destination, "tracked"), "utf8")).toBe("pending");
    expect(git(destination, "show", ":new")).toBe("new input");
    expect(readFileSync(join(destination, "coverage/coverage-summary.json"), "utf8")).toBe("baseline");
    expect(existsSync(join(destination, "deleted"))).toBe(false);
    expect(existsSync(join(destination, "node_modules"))).toBe(false);
    expect(existsSync(join(destination, "coverage/coverage-final.json"))).toBe(false);
    expect(lstatSync(join(destination, "broken")).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(destination, "broken"))).toBe("missing");
  },
);

test("snapshots preserve ordinary nested repositories and supply the independently installed runtime", async () => {
  const root = fixture();
  initialize(root);
  const dependency = join(root, "module");
  mkdirSync(dependency);
  initialize(dependency);
  git(root, "-c", "advice.addEmbeddedRepo=false", "add", "module");
  writeFileSync(join(dependency, "pending"), "draft module");
  const destination = join(fixture(), "snapshot");
  const trees = await snapshotCIProject(root, destination);
  expect(trees.map(({ path }) => path)).toEqual([".", "module"]);
  expect(required(trees[1], "Expected fixture value: trees[1]").tree).toBe(
    git(join(destination, "module"), "write-tree").trim(),
  );
  expect(git(join(destination, "module"), "show", ":pending")).toBe("draft module");
  expect(git(dependency, "status", "--porcelain")).toContain("?? pending");
  expect(existsSync(join(destination, ".git/workbench/runtime/bin/workbench.mjs"))).toBe(true);
  expect(git(destination, "ls-files", ".git/workbench/runtime").trim()).toBe("");
});

test("snapshots can read committed history after the shared object store becomes unavailable", async () => {
  const original = fixture();
  initialize(original);
  const workspace = fixture();
  git(workspace, "clone", "--quiet", "--shared", original, "checkout");
  const checkout = join(workspace, "checkout");
  const snapshot = join(workspace, "snapshot");
  const head = git(checkout, "rev-parse", "HEAD");
  writeFileSync(join(checkout, "tracked"), "pending");

  await snapshotCIProject(checkout, snapshot);
  rmSync(original, { recursive: true });

  expect(git(snapshot, "rev-parse", "HEAD")).toBe(head);
  expect(git(snapshot, "show", "HEAD:tracked")).toBe("original");
  expect(git(snapshot, "diff", "--cached", "--name-only", "HEAD")).toBe("tracked\n");
});

test("disposable linked checkouts keep separate writable indexes and lock their registration", async () => {
  const root = fixture();
  initialize(root);
  const destination = join(fixture(), "job");
  writeFileSync(join(root, "tracked"), "frozen input");
  git(root, "add", "tracked");
  const tree = git(root, "write-tree").trim();
  await forkCapturedCIWorktree(root, destination, tree);
  expect(git(root, "worktree", "list", "--porcelain")).toContain("\nlocked");
  expect(git(destination, "show", ":tracked")).toBe("frozen input");
  writeFileSync(join(destination, "tracked"), "updated by acquisition");
  git(destination, "add", "tracked");
  expect(git(root, "show", ":tracked")).toBe("frozen input");
  await removeCapturedCIWorktree(root, destination);
  expect(existsSync(destination)).toBe(false);
  expect(git(root, "worktree", "list", "--porcelain")).not.toContain(destination);
});

test.skipIf(process.platform === "win32").each(["files", "reftable"])(
  "snapshot index and private CI repositories preserve captured Git-filtered content from %s refs",
  async (format) => {
    const root = fixture();
    initialize(root, format);
    git(root, "config", "filter.fixture.clean", "sed 's/^worktree://'");
    git(root, "config", "filter.fixture.smudge", "sed 's/^/worktree:/'");
    writeFileSync(join(root, ".gitattributes"), "tracked filter=fixture\n");
    writeFileSync(join(root, "tracked"), "worktree:captured");
    const destination = join(fixture(), "snapshot");
    const [snapshot] = await snapshotCIProject(root, destination);
    const tree = required(snapshot, "Expected the captured tree").tree;
    expect(git(destination, "show", ":tracked")).toBe("captured");
    expect(readFileSync(join(destination, "tracked"), "utf8")).toBe("captured");
    const first = join(fixture(), "first");
    const second = join(fixture(), "second");
    await forkCapturedCIRepository(destination, first, tree);
    await forkCapturedCIRepository(destination, second, tree);
    git(first, "config", "workbench.fixture", "first");
    git(second, "config", "workbench.fixture", "second");
    expect(git(first, "config", "--local", "workbench.fixture").trim()).toBe("first");
    expect(git(second, "config", "--local", "workbench.fixture").trim()).toBe("second");
    expect(git(second, "show", ":tracked")).toBe("captured");
  },
);

test("a snapshot detects same-size edits with the original index timestamp", async () => {
  const root = fixture();
  initialize(root, "files");
  git(root, "config", "core.checkStat", "minimal");
  git(root, "config", "core.trustctime", "false");
  const tracked = join(root, "tracked");
  const index = join(root, ".git/index");
  utimesSync(tracked, 1000, 1000);
  git(root, "update-index", "--really-refresh");
  utimesSync(index, 1000, 1000);
  writeFileSync(tracked, "modified");
  utimesSync(tracked, 1000, 1000);

  const destination = join(fixture(), "snapshot");
  vi.stubEnv("GIT_INDEX_FILE", index);
  await snapshotCIProject(root, destination);
  vi.stubEnv("GIT_INDEX_FILE", undefined);
  expect(git(destination, "show", ":tracked")).toBe("modified");
  expect(git(root, "show", ":tracked")).toBe("original");
});

test("a rehearsal uses the bytes captured before cloning, even when the checkout changes", async () => {
  const root = fixture();
  initialize(root);
  const destination = join(fixture(), "snapshot");
  const base = git(root, "rev-parse", "HEAD");
  writeFileSync(join(root, "tracked"), "captured");
  const lifecycle = new CILifecycle();
  vi.spyOn(lifecycle, "checkpoint").mockImplementationOnce(() => {
    writeFileSync(join(root, "tracked"), "next edit");
    git(root, "commit", "--quiet", "--allow-empty", "-m", "concurrent commit");
    return Promise.resolve();
  });
  try {
    await snapshotCIProject(root, destination, lifecycle);
  } finally {
    lifecycle.close();
  }
  expect(git(destination, "rev-parse", "HEAD")).toBe(base);
  expect(readFileSync(join(destination, "tracked"), "utf8")).toBe("captured");
  expect(readFileSync(join(root, "tracked"), "utf8")).toBe("next edit");
});

test("named profiles resolve their selected authentication metadata without changing the development pin", () => {
  const root = fixture();
  mkdirSync(join(root, "workbench"));
  mkdirSync(join(root, "scripts/keys"), { recursive: true });
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="fixture"\npath="."\n[[language_root]]\nlanguage="typescript"\npath="."\n',
  );
  writeFileSync(
    join(root, "workbench/config.toml"),
    `schema_version=1\n${fixtureToolTable}[markdown]\nwrap_width=120\n[compatibility]\nrequired=false\n[[toolchains.profiles]]\nname="older-node"\npaths=["."]\ntools.node="22.5.0"\n`,
  );
  writeFileSync(join(root, ".node-version"), "28.1.2\n");
  const keys = "-----BEGIN PGP PUBLIC KEY BLOCK-----\nfixture metadata\n-----END PGP PUBLIC KEY BLOCK-----";
  writeFileSync(join(root, "scripts/keys/node.asc"), keys);
  const selected = fixtureToolAsset("node", "22.5.0");
  delete selected.authenticationUnavailable;
  selected.checksums = {
    url: "https://tools.example.test/SHASUMS256.txt",
    subject: "node.tar.gz",
    signature: {
      url: "https://tools.example.test/SHASUMS256.txt.sig",
      keys: "scripts/keys/node.asc",
      signers: ["A".repeat(40)],
    },
  };
  writeFileSync(
    join(root, "scripts/native-assets.json"),
    JSON.stringify({ node: { "22.5.0": { "linux-x64": selected } } }),
  );
  const node = required(
    nativeTools(root, root, { toolchain: "older-node" }).find(({ name }) => name === "node"),
    "Selected Node",
  );
  const resolved = required(assets.assetFor(root, node, root, "linux-x64"), "Selected artifact");
  expect(node.version).toBe("22.5.0");
  expect(resolved.sha256).toBe(selected.sha256);
  expect(resolved.checksums?.signature.keys).toBe(keys);
  expect(nativeTools(root, root).find(({ name }) => name === "node")?.version).toBe("28.1.2");
  expect(readFileSync(join(root, ".node-version"), "utf8")).toBe("28.1.2\n");
  expect(() => nativeTools(root, root, { toolchain: "missing" })).toThrow(/unknown tool profile/);
});

test.skipIf(process.platform === "win32")(
  "the scoped Docker adapter applies host networking to run and build while preserving other arguments",
  () => {
    const root = fixture();
    const client = join(root, "docker client'fixture");
    writeFileSync(client, `#!/bin/sh\nprintf '%s\\n' "$@"\n`, { mode: 0o700 });
    const adapter = join(root, "adapter");
    rehearsalDocker(adapter, client);
    for (const [args, expected] of [
      [
        ["run", "--rm", "image"],
        ["run", "--network=host", "--rm", "image"],
      ],
      [
        ["build", "context"],
        ["build", "--network=host", "context"],
      ],
      [
        ["buildx", "build", "--load", "context"],
        ["buildx", "build", "--network=host", "--load", "context"],
      ],
      [
        ["buildx", "version"],
        ["buildx", "version"],
      ],
      [
        ["inspect", "container"],
        ["inspect", "container"],
      ],
    ] as const) {
      const child = spawnSync(adapter, args, { encoding: "utf8" });
      expect(child.status, child.stderr).toBe(0);
      expect(child.stdout.trim().split("\n")).toEqual(expected);
    }
    expect(() => {
      rehearsalDocker(adapter, "relative-docker");
    }).toThrow(/absolute Docker client path/);
  },
);
