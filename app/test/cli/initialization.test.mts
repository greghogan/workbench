import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { initializeProject as initialize, type InitOptions } from "../../src/cli/initialization.ts";
import { setConfiguration } from "../../src/core/configuration/config-command.ts";
import { readConfig, readLanguageRoots } from "../../src/core/projects/project-configuration.ts";
import { catalog, detected } from "../../src/core/toolchains/languages.ts";
import { ProjectEdits } from "../../src/core/projects/project-edits.ts";
import { checkCommit } from "../../src/core/git/commit.ts";
import { readChecks } from "../../src/core/execution/checks/check-configuration.ts";
import { acquisitionInputs } from "../../src/core/toolchains/maven/maven-policy.ts";
import { mavenBootstrapPlugin } from "../../src/core/toolchains/maven/maven-bootstrap.ts";
import { goStarterDistribution } from "../fixtures/go-starter.mjs";
import * as fs from "node:fs";
vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, writeFileSync: vi.fn(actual.writeFileSync), linkSync: vi.fn(actual.linkSync) };
});

const distribution = resolve(import.meta.dirname, "../../..");
// Starter and file-publication cases own no policy; collection adoption has separate end-to-end fixtures.
const initializeProject = async (root: string, options: InitOptions) => {
  if (options.language !== "go" || options.adopt) return initialize(root, { ...options, workbenchCollection: false });
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", goStarterDistribution(distribution, base));
  try {
    await initialize(root, { ...options, workbenchCollection: false });
  } finally {
    vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  }
};
let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "workbench-init-"));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.mocked(fs.writeFileSync).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

test("initialization pins the executable and selecting Docker-backed Nix adds its image", async () => {
  const root = join(base, "consumer");
  await initializeProject(root, { recordsOnly: true });
  const config = readConfig(root);
  expect(config.tool?.revision).toMatch(/^[0-9a-f]{40,64}$/);
  expect(config.checks?.nix_docker_image).toBeUndefined();
  setConfiguration(root, "checks.environment", "nix-docker");
  expect(readConfig(root).checks?.nix_docker_image).toMatch(/^nixos\/nix@sha256:[0-9a-f]{64}$/);
  const custom = `example/nix@sha256:${"a".repeat(64)}`;
  setConfiguration(root, "checks.nix_docker_image", custom);
  setConfiguration(root, "ci.environments", '["nix-docker"]');
  expect(readConfig(root).checks?.nix_docker_image).toBe(custom);
});

test.each(["empty", "python"])(
  "the init CLI detects %s projects without asking for a mode or replacing application files",
  (kind) => {
    const root = join(base, "consumer");
    mkdirSync(root);
    const application = "[project]\nname = 'existing-app'\nversion = '0.1.0'\n";
    if (kind === "python") writeFileSync(join(root, "pyproject.toml"), application);
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [join(distribution, "bundle/main.cjs"), "init", ...args], {
        cwd: root,
        encoding: "utf8",
        env: {
          ...process.env,
          WORKBENCH_PROJECT_ROOT: root,
          WORKBENCH_DISTRIBUTION_ROOT: distribution,
          ...Object.fromEntries(
            ["CONFIG", "DATA", "CACHE", "STATE"].map((type) => [`WORKBENCH_${type}_HOME`, join(base, type)]),
          ),
        },
      });
    const result = run("--no-workbench-collection");
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(readFileSync(join(root, "workbench/CHARTER.md"), "utf8")).toBe("");
    expect(existsSync(join(root, ".git"))).toBe(true);
    expect(result.stdout).toContain("Directory");
    expect(result.stdout).toContain("Next steps");
    expect(result.stdout).not.toContain("Language ID");
    expect(existsSync(join(root, "Makefile"))).toBe(kind === "python");
    if (kind === "python") {
      expect(readFileSync(join(root, "pyproject.toml"), "utf8")).toBe(application);
      expect(readLanguageRoots(root)).toEqual([expect.objectContaining({ language: "python", path: "." })]);
    } else {
      const hooks = run("--hooks");
      expect(hooks.status, hooks.stdout + hooks.stderr).toBe(0);
      expect(hooks.stdout).toContain("Workbench gates enabled");
      expect(existsSync(join(root, ".githooks/pre-commit"))).toBe(true);
      const hookPath = spawnSync("git", ["config", "--local", "--get", "core.hooksPath"], {
        cwd: root,
        encoding: "utf8",
      });
      expect(hookPath.stdout.trim()).toBe(".githooks");
      expect(existsSync(join(root, "Makefile"))).toBe(false);
      expect(readLanguageRoots(root)).toEqual([]);
      const hook = join(root, ".githooks/pre-commit");
      if (process.platform !== "win32") fs.chmodSync(hook, 0o644);
      const again = run("--hooks");
      expect(again.status, again.stderr).toBe(0);
      expect(again.stdout).toContain("Workbench documents only");
      if (process.platform !== "win32") expect(fs.statSync(hook).mode & 0o100).toBeTruthy();
      writeFileSync(join(root, "pyproject.toml"), application);
      const adopt = run("--adopt", "--language", "python", "--check", "python -m pytest");
      expect(adopt.status, adopt.stderr).toBe(0);
      expect(adopt.stdout).toContain("Application checks configured");
      expect(readConfig(root).checks?.allow_empty).toBeUndefined();
    }
  },
);

test.each([
  ["Java", 'plugins { java } // kotlin("jvm")', false],
  ["documentation", 'val example = """kotlin("jvm")"""', false],
  ["Kotlin", 'plugins { kotlin("jvm") version "2.5.0" }', true],
  ["catalog alias", "plugins { alias(libs.plugins.kotlin.jvm) }", true],
])("automatic adoption distinguishes %s Gradle projects", async (_kind, plugins, kotlin) => {
  const root = join(base, "gradle-project");
  mkdirSync(root);
  writeFileSync(join(root, "settings.gradle.kts"), 'rootProject.name = "adopted"\n');
  mkdirSync(join(root, "gradle"));
  writeFileSync(
    join(root, "gradle/libs.versions.toml"),
    '[plugins]\nkotlin-jvm = { id = "org.jetbrains.kotlin.jvm", version = "2.5.0" }\n',
  );
  writeFileSync(join(root, "build.gradle.kts"), plugins);
  await initializeProject(root, { adopt: true, plan: true });
  expect(existsSync(join(root, "workbench"))).toBe(false);
  await initializeProject(root, { adopt: true });
  expect(readLanguageRoots(root)).toEqual(
    kotlin ? [expect.objectContaining({ language: "kotlin", build_system: "gradle", path: "." })] : [],
  );
  expect(readFileSync(join(root, "build.gradle.kts"), "utf8")).toBe(plugins);
});

test.each(["typescript", "javascript", "java", "rust", "python", "c", "cpp", "go", "ruby", "php"])(
  "%s can preview and initialize a new consuming project without prerequisites or authored policy",
  async (language) => {
    const root = join(base, language);
    await initializeProject(root, { language, plan: true });
    expect(existsSync(root)).toBe(false);
    await initializeProject(root, { language });
    expect(readLanguageRoots(root)).toEqual([expect.objectContaining({ language, path: "." })]);
    expect(readConfig(root).check_suite).toEqual([{ language, path: "." }]);
    expect(existsSync(join(root, ".git"))).toBe(true);
    expect(existsSync(join(root, ".githooks"))).toBe(false);
    expect(readFileSync(join(root, "workbench/CHARTER.md"), "utf8")).toBe("");
    const definition = catalog(root).find((entry) => entry.id === language);
    for (const file of definition?.starter ?? []) expect(existsSync(join(root, file)), file).toBe(true);
    const checks = readChecks(root);
    expect(
      checks
        .filter((check) => ["acquire", "build", "smoke"].includes(check.role))
        .map((check) => check.role)
        .sort(),
    ).toEqual(["acquire", "build", "smoke"]);
    expect(checks.find((check) => check.role === "smoke")?.stages).toEqual([]);
    expect(checks.find((check) => check.role === "docs")?.stages).toEqual(["commit", "ci"]);
    const guide = readFileSync(join(root, "README.md"), "utf8");
    expect(guide).toContain("## Native build and run");
    expect(guide).toContain(language === "php" ? "smoke test" : "Run the tests");
    expect(guide).toContain("workbench prepare");
    expect(guide).toContain("## Starter checks");
    if (language === "ruby") expect(existsSync(join(root, "test/coverage_helper.rb"))).toBe(true);
    if (language === "java") {
      const inputs = acquisitionInputs(root);
      expect(inputs.keys.size).toBeGreaterThan(0);
      expect(() => mavenBootstrapPlugin(readFileSync(join(root, "pom.xml")), inputs.config.resolver)).not.toThrow();
    }
    if (["c", "cpp"].includes(language)) expect(readLanguageRoots(root)[0]?.compilers?.clang?.minimum).toBe("21.1.8");
    const message = join(base, "message");
    writeFileSync(message, "Retain my existing commit conventions\n");
    expect(() => {
      checkCommit(root, message);
    }).not.toThrow();
  },
);
test.each([
  { language: "perl", guidance: ".perlcriticrc" },
  { language: "raku", guidance: "TAP suite" },
  { language: "lua", guidance: ".luacheckrc" },
  { language: "kotlin", buildSystem: "maven", guidance: "JaCoCo" },
  { language: "kotlin", buildSystem: "gradle", guidance: "Gradle" },
])("$language $buildSystem installs portable check instructions", async ({ language, buildSystem, guidance }) => {
  const root = join(base, "consumer");
  const path = "worker application";
  await initializeProject(root, { language, ...(buildSystem ? { buildSystem } : {}), root: path });
  const guide = readFileSync(join(root, path, "README.md"), "utf8");
  expect(guide).toContain(`workbench check --path '${path}'`);
  expect(guide).toContain("## Starter checks");
  expect(guide).toContain(guidance);
  expect(guide).not.toContain("examples/languages/");
  if (guidance.endsWith("rc")) expect(existsSync(join(root, path, guidance))).toBe(true);
});
test("a C starter includes portable usage from the reference guide", async () => {
  const root = join(base, "consumer");
  await initializeProject(root, { language: "c" });
  const guide = readFileSync(join(root, "README.md"), "utf8");
  expect(guide).toContain("./build/native/count a banana");
  expect(guide).not.toContain("$WORKBENCH_BUILD_DIR");
});

test("setup ignore additions compose with a root starter and a second independent language root", async () => {
  const root = join(base, "mixed");
  await initializeProject(root, { recordsOnly: true });
  expect(existsSync(join(root, "Makefile"))).toBe(false);
  writeFileSync(join(root, ".gitignore"), "# User policy\n/private/\n");
  await initializeProject(root, { language: "typescript" });
  expect(readFileSync(join(root, "Makefile"), "utf8")).toBe(readFileSync(join(distribution, "Makefile"), "utf8"));
  await initializeProject(root, { language: "go", root: "worker" });
  expect(readConfig(root).input_groups?.["starter-go-worker"]?.paths).toEqual(["worker"]);
  expect(readFileSync(join(root, ".gitignore"), "utf8")).toContain("# User policy\n/private/\n");
  expect(readLanguageRoots(root).map((entry) => [entry.language, entry.path])).toEqual([
    ["typescript", "."],
    ["go", "worker"],
  ]);
  await expect(initializeProject(root, { language: "typescript" })).rejects.toThrow(/already registered/);
});

test.each(["worker application", "worker 雪"])(
  "language roots accept %s while package identifiers remain valid",
  async (path) => {
    const root = join(base, "consumer");
    await initializeProject(root, { language: "typescript", root: path });
    expect(readLanguageRoots(root)[0]?.path).toBe(path);
    const metadata = JSON.parse(readFileSync(join(root, path, "package.json"), "utf8")) as { name: string };
    expect(metadata.name).toMatch(/^[a-z][a-z0-9_-]*$/);
    expect(readFileSync(join(root, path, "README.md"), "utf8")).toContain(`--path '${path}'`);
  },
);
test.each(["typescript", "javascript", "java", "rust", "python", "c", "cpp", "go", "ruby", "php"])(
  "%s starters and check roots support a directory containing spaces and Unicode",
  async (language) => {
    const root = join(base, "consumer"),
      path = "worker 雪";
    await initializeProject(root, { language, root: path });
    expect(readLanguageRoots(root)[0]?.path).toBe(path);
    const definition = catalog(root).find((entry) => entry.id === language);
    for (const file of definition?.starter ?? []) expect(existsSync(join(root, path, file)), file).toBe(true);
    expect(readFileSync(join(root, path, "README.md"), "utf8")).toContain(`--path '${path}'`);
  },
);
test("a conflict is diagnosed before Git, scaffold or other starter files are published", async () => {
  const root = join(base, "existing");
  mkdirSync(root);
  writeFileSync(join(root, "package.json"), '{"private":true}\n');
  await expect(initializeProject(root, { language: "typescript" })).rejects.toThrow(/package.json already exists/);
  expect(existsSync(join(root, ".git"))).toBe(false);
  expect(existsSync(join(root, "workbench"))).toBe(false);
  expect(existsSync(join(root, "LICENSE"))).toBe(false);
  await expect(initializeProject(root, { language: "bogus" })).rejects.toThrow(/unsupported language/);
  await expect(initializeProject(root, { language: "go", root: "../elsewhere" })).rejects.toThrow(
    /unsafe language root/,
  );
  await expect(initializeProject(root, { language: "java", root: "package.json", adopt: true })).rejects.toThrow(
    /language root must be a real directory/,
  );
  expect(existsSync(join(root, "workbench"))).toBe(false);
});
test("adoption preserves guidance, hooks, manifests and TOML comments while adding explicit checks", async () => {
  const root = join(base, "adoption");
  mkdirSync(root);
  expect(spawnSync("git", ["-C", root, "init", "-q"]).status).toBe(0);
  expect(spawnSync("git", ["-C", root, "config", "core.hooksPath", ".custom-hooks"]).status).toBe(0);
  writeFileSync(join(root, "AGENTS.md"), "# Existing guidance\n\nKeep this exact text.\n");
  writeFileSync(join(root, "pyproject.toml"), '[project]\nname="existing"\n');
  await initializeProject(root, { adopt: true, language: "python", check: ["python -m unittest"] });
  expect(readFileSync(join(root, "pyproject.toml"), "utf8")).toBe('[project]\nname="existing"\n');
  expect(readConfig(root).check?.[0]?.command).toEqual(["sh", "-c", "python -m unittest"]);
  const configPath = join(root, "workbench/config.toml");
  writeFileSync(configPath, "# Retain this comment\n" + readFileSync(configPath, "utf8"));
  copyFileSync(join(distribution, "app/resources/verification/CHARTER.md"), join(root, "workbench/CHARTER.md"));
  await initializeProject(root, { adopt: true, commitStyle: "conventional" });
  expect(readFileSync(configPath, "utf8")).toContain("# Retain this comment");
  expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toMatch(
    /^# Existing guidance\n\nKeep this exact text\.\n\n<!-- workbench:context:start -->/,
  );
  expect(spawnSync("git", ["-C", root, "config", "core.hooksPath"], { encoding: "utf8" }).stdout.trim()).toBe(
    ".custom-hooks",
  );
  await expect(initializeProject(root, { adopt: true, hooks: true })).rejects.toThrow(/core.hooksPath/);
});
test.each(["c", "cpp"])("CMake short and explicit declarations detect %s independently", (language) => {
  const root = join(base, "cmake");
  mkdirSync(root);
  for (const form of [language === "c" ? "C" : "CXX", language === "c" ? "LANGUAGES C" : "LANGUAGES CXX"]) {
    writeFileSync(join(root, "CMakeLists.txt"), `# project(decoy LANGUAGES C CXX)\nproject(consumer ${form})\n`);
    expect(detected(root, ".").map(([id]) => id)).toEqual([language]);
  }
});
test("a file plan detects concurrent changes and unsafe destination parents", () => {
  const edits = new ProjectEdits(base);
  edits.write("one.txt", "first\n");
  edits.write("one.txt", "second\n");
  edits.apply();
  expect(readFileSync(join(base, "one.txt"), "utf8")).toBe("second\n");
  const concurrent = new ProjectEdits(base);
  concurrent.write("one.txt", "third\n");
  writeFileSync(join(base, "one.txt"), "user edit\n");
  expect(() => {
    concurrent.apply();
  }).toThrow(/changed during initialization/);
  expect(readFileSync(join(base, "one.txt"), "utf8")).toBe("user edit\n");
  const elsewhere = join(base, "elsewhere");
  mkdirSync(elsewhere);
  symlinkSync(elsewhere, join(base, "linked"), "junction");
  expect(() => {
    edits.create("linked/wrong.txt", "wrong");
  }).toThrow(/real project path/);
});

test("a failed file publication rolls back owned writes and retains the original error", () => {
  const first = join(base, "first.bin"),
    second = join(base, "second.bin");
  const original = Buffer.from([0, 255, 128, 10]);
  writeFileSync(first, original);
  const edits = new ProjectEdits(base);
  edits.write("first.bin", Buffer.from([1, 254]));
  edits.create("second.bin", "second");
  const failure = new Error("disk full during publication");
  const link = vi.mocked(fs.linkSync).getMockImplementation();
  if (!link) throw new Error("missing filesystem fixture implementation");
  vi.mocked(fs.linkSync).mockImplementation((source, destination) => {
    if (destination === second) throw failure;
    link(source, destination);
  });
  expect(() => {
    edits.apply();
  }).toThrow(failure);
  expect(readFileSync(first)).toEqual(original);
  expect(existsSync(second)).toBe(false);
});

test("direnv conflicts are caught before publishing", async () => {
  const root = join(base, "conflict");
  fs.mkdirSync(join(root, ".envrc"), { recursive: true });
  const opts = { adopt: true, language: "go", check: ["go test ./..."] };
  for (const plan of [true, false]) {
    await expect(initializeProject(root, { ...opts, direnv: true, plan })).rejects.toThrow(/envrc|regular file/);
    expect(existsSync(join(root, ".git"))).toBe(false);
  }
});
test("repeating adoption keeps existing commands and adds new ones once", async () => {
  const root = join(base, "adopted");
  fs.mkdirSync(root, { recursive: true });
  const opts = { adopt: true, language: "go", check: ["go test ./..."] };
  await initializeProject(root, opts);
  await initializeProject(root, { ...opts, check: ["go test ./...", "go vet ./..."] });
  expect(readConfig(root).check?.map((check) => check.command)).toEqual([
    ["sh", "-c", "go test ./..."],
    ["sh", "-c", "go vet ./..."],
  ]);
});

test.each(["zig", "elixir", "racket", "ocaml", "nim", "haskell"])(
  "%s retains its starter usage guidance",
  async (language) => {
    const root = join(base, language);
    await initializeProject(root, { language });
    const guide = readFileSync(join(root, "README.md"), "utf8");
    expect(guide).toMatch(/^## (Starter checks|Checks)$/m);
    expect(guide).toContain("workbench check");
  },
);
