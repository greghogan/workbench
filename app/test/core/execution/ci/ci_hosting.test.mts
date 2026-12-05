import { executingToolPin } from "../../../../src/core/distribution/launcher-identity.ts";
import { checkoutTool } from "../../../../src/core/execution/ci/ci-bootstrap.ts";
import { toolPin } from "../../../../src/core/toolchains/tool-pin.ts";
import { selectFixtureExecutable } from "../../../fixtures/project-pin.mts";
import { RegistryProvider } from "../../../../src/core/artifacts/registry-management-contract.ts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { mkdtempSync, chmodSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { Command } from "commander";
import { parse as yamlParse } from "yaml";
import { registerCheckCommands } from "../../../../src/cli/checks.ts";
import { registerEnvironmentInternals } from "../../../../src/cli/environment-internals.ts";
import { CIProvider, repositoryIdentity, readCIDestinations } from "../../../../src/core/execution/ci/ci-hosting.ts";
import { setupCI, renderCIWorkflow, renderCIPipeline } from "../../../../src/core/execution/ci/ci-workflows.ts";
import { ciDestination, pushCIDestinations } from "../../../../src/core/execution/ci/ci-destinations.ts";
import { readConfig } from "../../../../src/core/projects/project-configuration.ts";
import * as offlineProfiles from "../../../../src/core/artifacts/offline-profiles.ts";
import { hostedImageInputs } from "../../../../src/core/execution/ci/ci-pipeline.ts";
import { acquisitionFile } from "../../../../src/core/execution/ci/ci-acquisition-files.ts";
import { ciJobGroups } from "../../../../src/core/execution/ci/ci-job-plan.ts";
import { operationPhases } from "../../../../src/core/execution/ci/support/ci-operations.mjs";
import { ciTargets } from "../../../../src/core/execution/ci/ci-targets.ts";
import { verifyCIImages } from "../../../../src/core/execution/ci/ci-images.ts";
import { registryImageDigest, registryImageStatus } from "../../../../src/core/artifacts/registry-images.ts";
import { record, records, string, strings } from "../../../../src/core/runtime/values.mjs";
vi.mock("../../../../src/core/artifacts/registry-images.ts", () => ({
  registryImageDigest: vi.fn(),
  registryImageStatus: vi.fn(),
}));
const roots: string[] = [];
const distribution = resolve(import.meta.dirname, "../../../../..");
beforeEach(() => {
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.mocked(registryImageStatus).mockResolvedValue({ state: "available" });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-hosting-"));
  roots.push(root);
  mkdirSync(join(root, "workbench"));
  mkdirSync(join(root, "bin"));
  mkdirSync(join(root, ".devcontainer"));
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="app"\npath="."\n[[language_root]]\nlanguage="javascript"\npath="."\n',
  );
  writeFileSync(
    join(root, "workbench/config.toml"),
    `schema_version=1\n[markdown]\nwrap_width=120\n[compatibility]\nrequired=false\n[ci]\noperating_systems=["linux","macos","windows"]\nenvironments=[]\n[ci.architectures]\nlinux=["x64","arm64"]\n[ci.images]\nnative="native"\n[[development.profiles]]\nname="native"\nbuilder="native"\nworkspace="host"\ncontainer_config=".devcontainer/config.json"\n[development.profiles.offline]\nregistry="ghcr.io/owner/project/development-native"\ninputs=["input.txt"]\nverify=["true"]\n[[check]]\nname="behavior"\nrole="test"\ncommand=["node","-e","process.exit(0)"]\nrequires_setup=false\n`,
  );
  writeFileSync(join(root, "bin/workbench.mjs"), "// Checkout launcher fixture.\n");
  const node = readFileSync(join(distribution, ".node-version"), "utf8").trim();
  writeFileSync(join(root, ".node-version"), node);
  writeFileSync(join(root, "package.json"), JSON.stringify({ engines: { node: `>=${node}` } }));
  writeFileSync(join(root, "input.txt"), "declared preparation input\n");
  writeFileSync(
    join(root, ".devcontainer/config.json"),
    JSON.stringify({ image: `example.invalid/base@sha256:${"a".repeat(64)}` }),
  );
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("remote", "add", "origin", "git@github.com:Owner/Project.git");
  git("remote", "add", "gitlab", "ssh://git@gitlab.com/group/subgroup/project.git");
  return { root, git };
}
test.each([
  ["git@github.com:owner/repo.git", "https://github.com/owner/repo"],
  ["ssh://git@gitlab.example:2222/team/nested/repo.git", "https://gitlab.example/team/nested/repo"],
  ["https://gitlab.example:8443/team/repo.git", "https://gitlab.example:8443/team/repo"],
])("transport identity normalizes %s", (input, expected) => {
  expect(repositoryIdentity(input)).toBe(expected);
});
test.each([
  "https://user:secret@gitlab.com/team/repo.git",
  "https://gitlab.com/team/repo?token=secret",
  "file:///private/repo",
  "git@gitlab.com:team/repo\ncommand",
])("unsafe remote identities are rejected without including credentials: %s", (input) => {
  expect(() => repositoryIdentity(input)).toThrow();
  try {
    repositoryIdentity(input);
  } catch (error) {
    expect(String(error)).not.toContain("secret");
    expect(String(error)).not.toContain("command");
  }
});
test("hosted consumers bootstrap from the checked-out tool table, independent of the record version", () => {
  const { root } = fixture();
  const executable = selectFixtureExecutable();
  setupCI(root, { remote: "origin" });
  setupCI(root, { remote: "gitlab" });
  const config = join(root, "workbench/config.toml");
  const base = readFileSync(config, "utf8");
  const render = (revision: string) => {
    writeFileSync(config, base + `\n[tool]\nrepository = "${executable.repository}"\nrevision = "${revision}"\n`);
    return ["origin", "gitlab"].map((remote) => renderCIWorkflow(root, ciDestination(root, remote)));
  };
  const generated = render(executable.revision);
  expect(render("b".repeat(40))).toEqual(generated);
  for (const workflow of generated) {
    expect(workflow).not.toContain(executable.revision);
    expect(workflow).not.toContain(executable.repository.replace(/^git\+/, ""));
    expect(workflow).toContain("workbench/config.toml");
    expect(workflow).toContain("tomllib.load");
    expect(workflow).toContain("checkout");
  }
});

test("the runner reads a changed executable pin and passes literal arguments to Git", () => {
  const { root } = fixture();
  const command = checkoutTool(".workbench-ci/tool");
  // Use the runner shell and real Git. Redirect the accepted remote to an isolated
  // local provider so the checkout test never needs network access or credentials.
  const shell = process.platform === "win32" ? "pwsh" : "bash";
  const provider = join(root, "provider");
  const destination = join(root, ".workbench-ci/tool");
  const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const repo = "https://example.com/project";
  const run = (tool: Record<string, string>) => {
    const config = Object.entries(tool)
      .map(([key, value]) => key + " = " + JSON.stringify(value))
      .join("\n");
    writeFileSync(join(root, "workbench/config.toml"), "[tool]\n" + config + "\n");
    const canonical = (() => {
      try {
        return toolPin(tool).repository.slice(4);
      } catch {
        return repo;
      }
    })();
    const env = {
      ...process.env,
      GIT_ALLOW_PROTOCOL: "file",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "url." + provider + ".insteadOf",
      GIT_CONFIG_VALUE_0: canonical,
    };
    return spawnSync(shell, process.platform === "win32" ? ["-NoProfile", "-Command", command] : ["-ec", command], {
      cwd: root,
      encoding: "utf8",
      env,
    });
  };
  for (const [url, format] of [
    ["https://EXAMPLE.com/a/../project", "sha1"],
    ["git+https://example.com:443/project", "sha1"],
    ["ssh://git@example.com:2222/project.git", "sha256"],
    ["https://example.com/repo;suffix", "sha1"],
  ] as const) {
    mkdirSync(provider);
    git(provider, "init", "--object-format=" + format, ".");
    writeFileSync(join(provider, "marker"), "pinned");
    git(provider, "add", "marker");
    git(
      provider,
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-qm",
      "pin",
    );
    const revision = git(provider, "rev-parse", "HEAD");
    const pin = toolPin({ repository: url, revision });
    const result = run({ repository: url, revision });
    if (result.stderr.includes("requires Python 3.11")) {
      expect(result.status).not.toBe(0);
      expect(existsSync(destination)).toBe(false);
      return;
    }
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Workbench bootstrap using");
    expect(git(destination, "rev-parse", "HEAD")).toBe(revision);
    expect(executingToolPin(destination)).toEqual(pin);
    expect(git(destination, "config", "--get", "remote.origin.url")).toBe(pin.repository.slice(4));
    expect(readFileSync(join(destination, "marker"), "utf8")).toBe("pinned");
    rmSync(destination, { recursive: true });
    rmSync(provider, { recursive: true });
  }
  const valid = { repository: "https://example.com/project", revision: "b".repeat(40) };
  for (const invalid of [
    { ...valid, revision: "main" },
    { ...valid, extra: "surprise" },
    ...[
      "http://example.com",
      "https://example.com/path?",
      "https://example.com/path#",
      "https://example.com:70000/path",
      "https://name@example.com/repo",
      "ssh://user:secret@example.com/path",
      "https://example.com/a\\b",
    ].map((repository) => ({ ...valid, repository })),
  ]) {
    expect(() => toolPin(invalid)).toThrow();
    const refused = run(invalid);
    expect(refused.status).not.toEqual(0);
    expect(existsSync(destination)).toBe(false);
    expect(refused.stderr).not.toContain("secret");
  }
});

test("setup previews without mutation, saves paired defaults and preserves an explicit registry override", () => {
  const { root } = fixture();
  const original = readFileSync(join(root, "workbench/config.toml"));
  setupCI(root, { remote: "gitlab", plan: true });
  expect(readFileSync(join(root, "workbench/config.toml"))).toEqual(original);
  expect(existsSync(join(root, ".gitlab-ci.yml"))).toBe(false);
  setupCI(root, { remote: "gitlab" });
  setupCI(root, { remote: "origin" });
  expect(ciDestination(root, "origin").registries.native).toBe("ghcr.io/owner/project/development-native");
  expect(ciDestination(root, "gitlab").registries.native).toBe(
    "registry.gitlab.com/group/subgroup/project/development-native",
  );
  expect(readConfig(root).ci?.images).toEqual({ native: "native" });
  expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("/.workbench-ci/");
  setupCI(root, { remote: "gitlab", registry: "harbor.example/tools/project" });
  expect(ciDestination(root, "gitlab").registries.native).toBe("harbor.example/tools/project/development-native");
});
test("push selection follows the destination URL, including renamed aliases, and rejects a moved remote", () => {
  const { root, git } = fixture();
  setupCI(root, { remote: "origin" });
  setupCI(root, { remote: "gitlab" });
  expect(
    pushCIDestinations(root, "renamed", "https://gitlab.com/group/subgroup/project.git").map((d) => d?.provider),
  ).toEqual([CIProvider.GitLab]);
  git("remote", "set-url", "gitlab", "git@gitlab.com:another/project.git");
  expect(() => pushCIDestinations(root, "gitlab")).toThrow(/no CI declaration/);
  expect(pushCIDestinations(root)).toHaveLength(2);
});
test("push manifest checks inspect only the selected destination and preserve the shared input identity", async () => {
  const { root } = fixture();
  setupCI(root, { remote: "origin" });
  setupCI(root, { remote: "gitlab" });
  await verifyCIImages(root, "gitlab", "git@gitlab.com:group/subgroup/project.git");
  const gitlab = vi.mocked(registryImageStatus).mock.calls.map(([ref]) => ref);
  expect(gitlab).toHaveLength(2);
  expect(gitlab.every((ref) => ref.startsWith("registry.gitlab.com/group/subgroup/project/"))).toBe(true);
  vi.mocked(registryImageStatus).mockClear();
  await verifyCIImages(root, "origin", "git@github.com:Owner/Project.git");
  expect(vi.mocked(registryImageStatus).mock.calls.map(([ref]) => ref.slice(ref.lastIndexOf(":") + 1))).toEqual(
    gitlab.map((ref) => ref.slice(ref.lastIndexOf(":") + 1)),
  );
});

test("CI planning and push checks require the catalog's OCI variant for every selected Linux architecture", async () => {
  const { root } = fixture();
  const config = join(root, "workbench/config.toml");
  writeFileSync(
    config,
    readFileSync(config, "utf8").replace('native="native"', 'native="ci-tools"') +
      `
[[development.profiles]]
name="ci-tools"
builder="native"
workspace="host"
container_config=".devcontainer/config.json"
[development.profiles.offline]
kind="toolchain"
registry="ghcr.io/owner/project/toolchain-native"
inputs=["input.txt"]
verify=["true"]
`,
  );
  const catalog = join(root, "workbench/profiles.toml");
  const variant = (target: string) => `{target="${target}",kind="toolchain",recipe="tools",formats=["oci"]}`;
  const declare = (targets: string[]) => {
    writeFileSync(
      catalog,
      `schema_version=1
[targets.linux-x64]
platform="linux-x64"
[targets.linux-arm64]
platform="linux-arm64"
[recipes.tools]
owner="app"
offline_profile="ci-tools"
[profiles.native]
builder="native"
projects=["app"]
variants=[${targets.map(variant).join(",")}]
`,
    );
  };
  declare(["linux-x64"]);
  expect(() => ciJobGroups(root)).toThrow(/ci-tools.*toolchain OCI artifact for linux-arm64/);
  await expect(verifyCIImages(root)).rejects.toThrow(/ci-tools.*linux-arm64/);
  expect(registryImageStatus).not.toHaveBeenCalled();

  declare(["linux-x64", "linux-arm64"]);
  const valid = readFileSync(catalog, "utf8");
  writeFileSync(catalog, valid.replace('kind="toolchain"', 'kind="development"'));
  expect(() => ciJobGroups(root)).toThrow(/recipe 'tools' selects a native toolchain profile/);
  writeFileSync(catalog, valid);
  expect(
    ciJobGroups(root)
      .filter((group) => group.os === "linux")
      .map(({ architecture, profile }) => ({ architecture, profile })),
  ).toEqual([
    { architecture: "x64", profile: "ci-tools" },
    { architecture: "arm64", profile: "ci-tools" },
  ]);
  await verifyCIImages(root);
  expect(vi.mocked(registryImageStatus).mock.calls.map(([reference]) => reference)).toEqual([
    offlineProfiles.offlineImageReference(root, "ci-tools", "x64"),
    offlineProfiles.offlineImageReference(root, "ci-tools", "arm64"),
  ]);
  setupCI(root, { remote: "origin" });
  setupCI(root, { remote: "gitlab" });
  expect(ciDestination(root, "origin").registries.native).toBe("ghcr.io/owner/project/toolchain-native");
  expect(ciDestination(root, "gitlab").registries.native).toBe(
    "registry.gitlab.com/group/subgroup/project/toolchain-native",
  );
});

test("both pipeline adapters preserve every configured phase exactly once with one preparation dependency per group", () => {
  const { root } = fixture();
  setupCI(root, { remote: "origin" });
  setupCI(root, { remote: "gitlab" });
  const targets = ciTargets(root),
    groups = ciJobGroups(root);
  const github = record(JSON.parse(renderCIPipeline(root, ciDestination(root, "origin"))), "matrix");
  expect(records(github.include, "matrix").map((row) => row.id)).toEqual(groups.map((group) => group.id));
  const expected = targets.flatMap((target) => target.phases.map((phase) => JSON.stringify([target.id, phase]))).sort();
  const actual = groups
    .flatMap((group) =>
      group.jobs.flatMap((job) =>
        job.targets.flatMap((target) =>
          operationPhases(target, job.operation).map((phase) => JSON.stringify([target.id, phase])),
        ),
      ),
    )
    .sort();
  expect(actual).toEqual(expected);
  const destination = ciDestination(root, "gitlab");
  destination.runners = { "linux-x64": ["custom-linux", "x64"] };
  const gitlab = record(yamlParse(renderCIPipeline(root, destination)), "pipeline");
  for (const group of groups) {
    expect(record(gitlab[`prepare-${group.id}`], "preparation").stage).toBe("prepare");
    for (const job of group.jobs) {
      const rendered = record(gitlab[`check-${group.id}-${job.artifact}`], "job");
      expect(rendered.needs).toEqual([{ job: `prepare-${group.id}`, artifacts: true }]);
      expect(record(rendered.artifacts, "artifacts").when).toBe("always");
      expect(rendered.tags).toEqual(
        destination.runners[`${group.os}-${group.architecture}`] ?? [`workbench-${group.os}-${group.architecture}`],
      );
    }
    expect(
      records(
        record(JSON.parse(renderCIPipeline(root, destination, group.id)), "operations").include,
        "operations",
      ).map((row) => row.id),
    ).toEqual(group.jobs.map((job) => job.artifact));
  }
  const workflow = record(yamlParse(renderCIWorkflow(root, destination)), "workflow");
  expect(record(record(workflow["workbench-checks"], "child").trigger, "trigger").strategy).toBe("mirror");
});

test.each(["origin", "gitlab"])("ci pipeline for %s emits exactly the rendered document to stdout", async (remote) => {
  const { root } = fixture();
  setupCI(root, { remote });
  const cli = new Command().exitOverride();
  registerCheckCommands(cli, root);
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.mocked(console.log).mockClear();
  const args = ["ci", "pipeline", "--destination", remote, "--output"];
  const pipeline = renderCIPipeline(root, ciDestination(root, remote));
  await cli.parseAsync([...args, "-"], { from: "user" });
  expect(stdout.mock.calls).toEqual([[pipeline]]);
  expect(stderr).not.toHaveBeenCalled();
  expect(console.log).not.toHaveBeenCalled();
  expect(existsSync(join(root, "-"))).toBe(false);

  const output = "pipeline";
  writeFileSync(join(root, output), "previous contents");
  stdout.mockClear();
  await cli.parseAsync([...args, output], { from: "user" });
  expect(readFileSync(join(root, output), "utf8")).toBe(pipeline);
  expect(stdout).not.toHaveBeenCalled();
});

test("ci pipeline emits image resolution diagnostics on stderr with one JSON document on stdout", async () => {
  const { root, git } = fixture();
  setupCI(root, { remote: "origin" });
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-m", "fixture");
  vi.mocked(registryImageDigest).mockRejectedValueOnce(new Error("fixture registry unavailable"));
  const cli = new Command().exitOverride();
  registerCheckCommands(cli, root);
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  vi.mocked(console.log).mockClear();
  await cli.parseAsync(["ci", "pipeline", "--destination", "origin", "--resolve-images", "--output", "-"], {
    from: "user",
  });
  expect(stdout).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toHaveProperty("include");
  expect(stderr.mock.calls.map(([chunk]) => String(chunk)).join("")).toContain("fixture registry unavailable");
  expect(console.log).not.toHaveBeenCalled();
  expect(existsSync(join(root, "-"))).toBe(false);
});

test("CI image output commands emit single JSON handoffs to stdout", async () => {
  const { root } = fixture();
  const digest = `sha256:${"b".repeat(64)}`;
  vi.mocked(registryImageDigest).mockImplementation((reference) =>
    Promise.resolve(`${reference.slice(0, reference.lastIndexOf(":"))}@${digest}`),
  );
  const cli = new Command().exitOverride();
  registerEnvironmentInternals(cli, root);
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await cli.parseAsync(["ci-image-plan", "--output", "-"], { from: "user" });
  expect(stdout).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toHaveProperty("linux-x64");
  stdout.mockClear();
  await cli.parseAsync(["ci-image-acquire", "native", "--manifest-only", "--output", "-"], { from: "user" });
  expect(stdout).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toMatchObject({ profile: "native" });
});

test("self-hosted setup is explicit and existing project-owned workflows are preserved", () => {
  const { root, git } = fixture();
  git("remote", "set-url", "gitlab", "git@git.example:team/project.git");
  expect(() => {
    setupCI(root, { remote: "gitlab" });
  }).toThrow(/--provider/);
  expect(() => {
    setupCI(root, { remote: "gitlab", provider: CIProvider.GitLab });
  }).toThrow(/--registry/);
  writeFileSync(join(root, ".gitlab-ci.yml"), "# Existing team workflow\n");
  const config = readFileSync(join(root, "workbench/config.toml"));
  expect(() => {
    setupCI(root, { remote: "gitlab", provider: CIProvider.GitLab, registry: "registry.example/team/project" });
  }).toThrow(/already exists/);
  expect(readFileSync(join(root, "workbench/config.toml"))).toEqual(config);
  expect(readFileSync(join(root, ".gitlab-ci.yml"), "utf8")).toBe("# Existing team workflow\n");
  expect(() =>
    readCIDestinations([{ remote: "gitlab", provider: "other", repository: "https://git.example/team/project" }]),
  ).toThrow(/provider/);
});

test("GitHub matrix output is executable shell with a complete JSON line, and workflow components are immutable", () => {
  const { root } = fixture();
  setupCI(root, { remote: "origin" });
  const destination = ciDestination(root, "origin");
  const workflow = record(yamlParse(renderCIWorkflow(root, destination)), "workflow");
  const jobs = record(workflow.jobs, "jobs");
  const plan = record(jobs.plan, "plan");
  const matrix = JSON.parse(renderCIPipeline(root, destination)) as unknown;
  mkdirSync(join(root, ".workbench-ci"));
  writeFileSync(join(root, ".workbench-ci/matrix.json"), JSON.stringify(matrix));
  const step = records(plan.steps, "steps").find((step) => step.id === "matrix");
  const result = spawnSync("bash", ["-eu", "-c", String(step?.run)], {
    cwd: root,
    env: { ...process.env, GITHUB_OUTPUT: join(root, "output") },
    encoding: "utf8",
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(readFileSync(join(root, "output"), "utf8")).toBe(`matrix=${JSON.stringify(matrix)}\n`);
  const platform = record(
    yamlParse(readFileSync(join(root, ".github/workflows/workbench-platform.yml"), "utf8")),
    "platform",
  );
  for (const job of [plan, ...Object.values(record(platform.jobs, "platform jobs"))])
    for (const step of records(record(job, "job").steps, "steps"))
      if (step.uses) expect(step.uses).toMatch(/@[a-f0-9]{40}$/);
});

test("publication triggers are opt-in and generated jobs run after checks with their own ref filters", () => {
  const { root } = fixture();
  mkdirSync(join(root, "scripts"));
  writeFileSync(join(root, "scripts/setup-development.mjs"), "// Source checkout bootstrap.\n");
  setupCI(root, { remote: "origin" });
  setupCI(root, { remote: "gitlab" });
  const github = ciDestination(root, "origin");
  const gitlab = ciDestination(root, "gitlab");
  expect(renderCIWorkflow(root, github)).not.toContain("publish-tag:");
  expect(renderCIPipeline(root, gitlab)).not.toContain("publish-branch:");
  writeFileSync(
    join(root, "workbench/profiles.toml"),
    `
schema_version = 1
[targets.linux]
platform = "linux-x64"
[targets.arm]
platform = "linux-arm64"
[recipes.image]
owner = "app"
offline_profile = "native"
[recipes.files]
owner = "app"
inputs = ["input.txt"]
build = ["true"]
verify = ["true"]
[profiles.native]
builder = "native"
projects = ["app"]
variants = [
  { target = "linux", kind = "development", formats = ["oci"], recipe = "image" },
  { target = "arm", kind = "development", formats = ["oci"], recipe = "image" },
  { target = "linux", kind = "release", formats = ["archive"], recipe = "files" },
  { target = "arm", kind = "release", formats = ["archive"], recipe = "files" },
]
[destinations.images]
kind = "registry"
repository = "ghcr.io/owner/project/branch"
[destinations.releases]
kind = "github"
repository = "Owner/Project"
[publication.branch]
refs = ["main", "release/*"]
profiles = ["native"]
kind = "development"
target = "linux"
destination = "images"
[publication.tag]
refs = ["v*"]
profiles = ["native"]
targets = ["linux", "arm"]
destination = "releases"
`,
  );
  const host = record(yamlParse(renderCIWorkflow(root, github)), "GitHub workflow");
  const jobs = record(host.jobs, "GitHub jobs");
  const matrix = record(JSON.parse(renderCIPipeline(root, github)), "GitHub matrix");
  expect(
    records(matrix.include, "platforms")
      .filter(({ verifyPackages }) => verifyPackages)
      .map(({ id }) => id),
  ).toEqual(["linux-x64-native", "linux-arm64-native"]);
  const platform = record(
    yamlParse(readFileSync(join(root, ".github/workflows/workbench-platform.yml"), "utf8")),
    "Generated platform workflow",
  );
  const packages = record(record(platform.jobs, "Platform jobs").packages, "Native package job");
  expect(packages.if).toBe("fromJSON(inputs.platform).verifyPackages");
  expect(records(packages.steps, "Package steps").some(({ run }) => String(run).includes("ci verify-packages"))).toBe(
    true,
  );
  const branch = record(jobs["publish-branch"], "branch publication");
  expect(branch.if).toContain("refs/heads/release/");
  expect(branch).toMatchObject({
    needs: ["prepare-branch-images"],
    permissions: { packages: "write", contents: "read" },
    env: { GH_TOKEN: "" },
    environment: "workbench-publication-images",
  });
  const branchPreparation = record(jobs["prepare-branch-images"], "branch image preparation");
  expect(branchPreparation).toMatchObject({
    if: branch.if,
    needs: ["platforms"],
    permissions: { contents: "read", packages: "read" },
  });
  const preparationSteps = records(branchPreparation.steps, "Branch preparation steps");
  expect(preparationSteps.flatMap(({ run }) => (String(run).includes("node ") ? [run] : [])).slice(0, 2)).toEqual([
    "node scripts/setup-development.mjs --build-only",
    "node bin/workbench.mjs project add .",
  ]);
  expect(branchPreparation.env).toBeUndefined();
  const imageBuildStep = preparationSteps.find(({ run }) => String(run).includes("artifact build"));
  expect(imageBuildStep?.run).toContain("--format oci --export");
  expect(imageBuildStep?.env).toEqual({ DOCKER_CONFIG: "${{ runner.temp }}/workbench-docker-auth" });
  const transfer = { name: "workbench-branch-images", path: "${{ runner.temp }}/workbench-branch-images" };
  expect(preparationSteps).toContainEqual(
    expect.objectContaining({ with: { ...transfer, "if-no-files-found": "error" } }),
  );
  const branchReports = ".workbench-ci/reports/branch-publication";
  const branchSteps = records(branch.steps, "Branch publication steps");
  expect(branchSteps).toContainEqual(expect.objectContaining({ with: transfer }));
  expect(JSON.stringify(preparationSteps)).not.toContain("WORKBENCH_IMAGE_SIGNING_SUBKEYS");
  const signedPublication = branchSteps.find(({ run }) => String(run).includes("gpg --batch"));
  expect(signedPublication?.env).toMatchObject({
    WORKBENCH_IMAGE_SIGNING_SUBKEYS: "${{ secrets.WORKBENCH_IMAGE_SIGNING_SUBKEYS }}",
  });
  const work = branchSteps.flatMap(
    ({ run }) => /artifact (build|import|publish)|docker login/.exec(String(run))?.[0] ?? [],
  );
  expect(work).toEqual(["artifact import", "docker login", "artifact publish"]);
  if (process.platform === "linux") {
    const command = string(
      branchSteps.find(({ run }) => String(run).includes("artifact import"))?.run,
      "Image import step",
    );
    const temp = join(root, "runner temp");
    const images = join(temp, "workbench-branch-images");
    const digest = "f".repeat(64);
    const args = join(temp, "import-arguments.json");
    mkdirSync(images, { recursive: true });
    writeFileSync(
      join(root, "bin/workbench.mjs"),
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(args)}, JSON.stringify(process.argv.slice(2)));`,
    );
    const runImport = (verification: "verified" | "unverified") => {
      writeFileSync(
        join(images, "native.json"),
        JSON.stringify([
          {
            profile: "native",
            target: "linux",
            kind: "development",
            format: "oci",
            delivered: { directory: "/build-host/only", manifestSha256: digest, verification },
          },
        ]),
      );
      return spawnSync("bash", ["-e", "-c", command], { cwd: root, env: { ...process.env, RUNNER_TEMP: temp } });
    };
    expect(runImport("unverified").status).toBe(1);
    expect(existsSync(args)).toBe(false);
    expect(runImport("verified").status).toBe(0);
    expect(JSON.parse(readFileSync(args, "utf8"))).toEqual([
      "artifact",
      "import",
      "native",
      join(images, "native", `image-${digest}`),
      "--target",
      "linux",
      "--kind",
      "development",
      "--format",
      "oci",
      "--sha256",
      digest,
    ]);
  }
  expect(branchSteps.find(({ run }) => String(run).includes("artifact publish"))?.run).toContain(
    `--json > '${branchReports}/image-native.pending' && mv '${branchReports}/image-native.pending' '${branchReports}/image-native.json'`,
  );
  expect(branchSteps).toContainEqual(
    expect.objectContaining({
      if: "always()",
      with: { name: "published-branch-images", path: `${branchReports}/*.json` },
    }),
  );
  const tag = record(jobs["publish-tag"], "tag publication");
  expect(tag.if).toContain("refs/tags/v");
  expect(tag).toMatchObject({
    needs: ["package-release-linux", "package-release-arm"],
    permissions: { contents: "write", packages: "read" },
  });
  for (const [target, runner] of [
    ["linux", "ubuntu-26.04"],
    ["arm", "ubuntu-26.04-arm"],
  ] as const) {
    const build = record(jobs[`package-release-${target}`], "target packaging");
    expect(build).toMatchObject({
      if: tag.if,
      "runs-on": runner,
      needs: ["platforms"],
      permissions: { contents: "read", packages: "read" },
    });
    const upload = records(build.steps, "build steps").find((step) =>
      String(step.uses).startsWith("actions/upload-artifact@"),
    );
    expect(upload?.with).toMatchObject({ name: `release-transfer-${target}` });
    expect(records(build.steps, "build steps").map((step) => step.with)).toContainEqual({
      name: `packages-linux-${target === "linux" ? "x64" : "arm64"}-native`,
      path: ".workbench-ci/verified-packages",
    });
    const download = records(tag.steps, "publisher steps").filter((step) =>
      String(step.uses).startsWith("actions/download-artifact@"),
    );
    expect(download.map((step) => step.with)).toContainEqual({
      name: `release-transfer-${target}`,
      path: `.workbench-ci/release-transfers/${target}`,
    });
  }
  const child = record(yamlParse(renderCIPipeline(root, gitlab)), "GitLab child workflow");
  expect(child.stages).toEqual(["prepare", "check", "package", "publish"]);
  expect(child["verify-packages-linux-arm64-native"]).toMatchObject({
    stage: "check",
    tags: ["workbench-linux-arm64"],
    needs: [{ job: "prepare-linux-arm64-native", artifacts: false }],
  });
  const childBranch = record(child["publish-branch"], "publish-branch");
  const prepareBranch = record(child["prepare-branch-images"], "GitLab branch preparation");
  expect(prepareBranch).toMatchObject({
    stage: "package",
    rules: childBranch.rules,
    artifacts: { access: "developer", paths: [".workbench-ci/branch-transfers/"], expire_in: "1 day" },
  });
  expect(childBranch).toMatchObject({
    environment: { name: "workbench-publication-images" },
    needs: [{ job: "prepare-branch-images", artifacts: true }],
  });
  const gitlabPrepare = strings(prepareBranch.script, "GitLab preparation script");
  const gitlabPublish = strings(childBranch.script, "GitLab publication script");
  expect(gitlabPrepare.some((command) => command.includes("artifact build") && command.includes("--export"))).toBe(
    true,
  );
  expect(gitlabPrepare.join("\n")).not.toContain("WORKBENCH_PUBLISH_REGISTRY_PASSWORD");
  expect(
    gitlabPublish.flatMap((command) => /artifact (build|import|publish)|docker login/.exec(command)?.[0] ?? []),
  ).toEqual(["artifact import", "docker login", "artifact publish"]);
  if (process.platform === "linux") {
    const registryGuard = string(
      gitlabPrepare.find((command) => command.includes("CI_REGISTRY_IMAGE")),
      "GitLab registry ownership guard",
    );
    const check = (CI_REGISTRY_IMAGE: string) =>
      spawnSync("bash", ["-e", "-c", registryGuard], { env: { ...process.env, CI_REGISTRY_IMAGE } });
    expect(check("ghcr.io/owner/project").status).toBe(1);
    expect(check("ghcr.io/owner/project-source").status).toBe(0);
  }
  expect(childBranch.artifacts).toMatchObject({ when: "always", paths: [`${branchReports}/*.json`] });
  const rules = records(childBranch.rules, "publish rules");
  expect(rules[0]?.if).toContain('WORKBENCH_PARENT_SOURCE == "push"');
  const publisher = record(child["publish-tag"], "publish-tag");
  expect(publisher).toMatchObject({
    needs: [
      { job: "package-release-linux", artifacts: true },
      { job: "package-release-arm", artifacts: true },
    ],
  });
  expect(publisher.script).toContain(
    "node bin/workbench.mjs ci publish-release --tag \"$CI_COMMIT_TAG\" --input '.workbench-ci/release-transfers'",
  );
  expect(child["package-release-arm"]).toMatchObject({
    stage: "package",
    dependencies: ["verify-packages-linux-arm64-native"],
    rules: publisher.rules,
    tags: ["workbench-linux-arm64"],
    artifacts: { paths: [".workbench-ci/release-transfers/arm/"] },
  });
  expect(record(child["package-release-arm"], "package-release-arm").needs).toBeUndefined();
});

test.skipIf(process.platform === "win32")(
  "GitLab job credentials are isolated, cleaned up, and never replace runner credentials",
  () => {
    const { root } = fixture();
    setupCI(root, { remote: "gitlab" });
    const jobs = record(yamlParse(renderCIPipeline(root, ciDestination(root, "gitlab"))), "pipeline");
    const scripts = Object.entries(jobs)
      .filter(([name]) => name.startsWith("check-"))
      .flatMap(([, job]) => strings(record(job, "job").script, "script"));
    const login = scripts.find((line) => line.includes("docker login"));
    expect(login).toBeDefined();
    const commands = join(root, "commands");
    mkdirSync(commands);
    const docker = join(commands, "docker");
    writeFileSync(
      docker,
      '#!/bin/sh\ncat > "$DOCKER_CONFIG/config.json"\nprintf "%s" "$DOCKER_CONFIG" > "$AUTH_RESULT"\n',
    );
    chmodSync(docker, 0o755);
    const user = join(root, "user-docker");
    mkdirSync(user);
    writeFileSync(join(user, "config.json"), "preserved runner credentials");
    const result = spawnSync("bash", ["-eu", "-c", String(login)], {
      cwd: root,
      env: {
        ...process.env,
        PATH: commands + ":" + (process.env.PATH ?? ""),
        DOCKER_CONFIG: user,
        CI_REGISTRY: "registry.gitlab.com",
        CI_REGISTRY_USER: "fixture",
        CI_REGISTRY_PASSWORD: "fixture-token",
        AUTH_RESULT: join(root, "auth-result"),
      },
      encoding: "utf8",
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    const temporary = readFileSync(join(root, "auth-result"), "utf8");
    expect(temporary).not.toBe(user);
    expect(existsSync(temporary)).toBe(false);
    expect(readFileSync(join(user, "config.json"), "utf8")).toBe("preserved runner credentials");
    expect(result.stdout + result.stderr).not.toContain("fixture-token");
  },
);

test("reconfiguring a moved remote selects its new provider and registry defaults", () => {
  const { root, git } = fixture();
  setupCI(root, { remote: "origin" });
  git("remote", "set-url", "origin", "git@gitlab.com:team/replacement.git");
  setupCI(root, { remote: "origin" });
  expect(ciDestination(root, "origin")).toMatchObject({
    provider: CIProvider.GitLab,
    repository: "https://gitlab.com/team/replacement",
    registries: { native: "registry.gitlab.com/team/replacement/development-native" },
  });
});
test("GitLab planning uses a configured native runner instead of requiring an extra Linux runner", () => {
  const { root } = fixture();
  const path = join(root, "workbench/config.toml");
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace('operating_systems=["linux","macos","windows"]', 'operating_systems=["macos"]'),
  );
  setupCI(root, { remote: "gitlab" });
  const workflow = record(yamlParse(readFileSync(join(root, ".gitlab-ci.yml"), "utf8")), "workflow");
  expect(record(workflow["workbench-plan"], "plan").tags).toEqual(["workbench-macos-arm64"]);
});

test("explicit SSH transport bindings preserve aliases and ports independently of the API project identity", () => {
  const { root, git } = fixture();
  git("remote", "set-url", "gitlab", "ssh://git@work-alias:2222/team/project.git");
  setupCI(root, {
    remote: "gitlab",
    provider: CIProvider.GitLab,
    repository: "https://gitlab.example:8443/team/project",
    registry: "harbor.example/team/project",
  });
  expect(ciDestination(root, "gitlab")).toMatchObject({
    repository: "https://gitlab.example:8443/team/project",
    transports: ["ssh://git@work-alias:2222/team/project"],
  });
  const file = join(root, "workbench/config.toml");
  writeFileSync(
    file,
    readFileSync(file, "utf8").replace(
      "ssh://git@work-alias:2222/team/project",
      "ssh://git@work-alias:2222/team/project.git",
    ),
  );
  expect(pushCIDestinations(root, "renamed", "ssh://git@work-alias:2222/team/project.git")[0]?.remote).toBe("gitlab");
  expect(pushCIDestinations(root, "renamed", "https://gitlab.example:8443/team/project.git")[0]?.remote).toBe("gitlab");
  expect(() => pushCIDestinations(root, "renamed", "ssh://git@work-alias:2223/team/project.git")).toThrow(
    /no CI declaration/,
  );
  setupCI(root, { remote: "gitlab" });
  expect(ciDestination(root, "gitlab").repository).toBe("https://gitlab.example:8443/team/project");
});

test("manifest verification hashes each unique profile/platform once across roots and destinations", async () => {
  const { root } = fixture();
  setupCI(root, { remote: "origin" });
  setupCI(root, { remote: "gitlab" });
  const computed = vi.spyOn(offlineProfiles, "offlineInputs");
  await verifyCIImages(root);
  expect(computed.mock.calls.map(([, profile, architecture]) => [profile.name, architecture]).sort()).toEqual([
    ["native", "arm64"],
    ["native", "x64"],
  ]);
  expect(vi.mocked(registryImageStatus).mock.calls).toHaveLength(4);
});

test("setup binds cross-host registry management only with an explicit API identity", () => {
  const { root } = fixture();
  expect(() => {
    setupCI(root, {
      remote: "origin",
      registry: "registry.gitlab.example/team/project",
      registryManagement: RegistryProvider.GitLab,
    });
  }).toThrow(/registry-api-host/);
  setupCI(root, {
    remote: "origin",
    registry: "registry.gitlab.example/team/project",
    registryManagement: RegistryProvider.GitLab,
    registryApiHost: "gitlab.example:8443",
    registryProject: "independent/project",
  });
  expect(readConfig(root).ci?.registry_management?.["registry.gitlab.example/team/project/development-native"]).toEqual(
    { provider: "gitlab", host: "gitlab.example:8443", project: "independent/project" },
  );
});

test("acquisition keys follow manifests and the images assigned to the group", () => {
  for (const file of ["pkg.cabal", "pkg.opam.locked", "app.nimble", "info.rkt", "gradle.lockfile", "mix.lock"])
    expect(acquisitionFile("example/" + file, file)).toBe(true);
  expect(acquisitionFile("example/pkg.ml", "pkg.ml")).toBe(false);
  const images = ["nix", "native", "guix"].map(
    (profile) =>
      ({ version: 1, platform: "linux-x64", profile, inputs: "pin", reference: "tag", published: "digest" }) as const,
  );
  const packages = [
    { profile: "nix", architecture: "x64" },
    { profile: "guix", architecture: "arm64" },
  ];
  expect(
    hostedImageInputs(images, { profile: "native", architecture: "x64", environment: "native" }, packages).map(
      (item) => item.profile,
    ),
  ).toEqual(["native", "nix"]);
  expect(
    hostedImageInputs(images, { profile: "guix", architecture: "x64", environment: "guix" }, packages).map(
      (item) => item.profile,
    ),
  ).toEqual(["guix"]);
});
