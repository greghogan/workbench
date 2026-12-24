import { onLinux, onMacOS, onWindows } from "../../../fixtures/prerequisite.mts";
import { fixtureExecutablePin } from "../../../fixtures/project-pin.mts";
import { platformHostDirectories } from "../../../../src/core/execution/environments/host-environment.ts";
import { registerProject } from "../../../../src/core/projects/project-registry.ts";
import { configuredCheck, checkPlan } from "../../../fixtures/checks.mjs";
import { required } from "../../../../src/core/runtime/invariants.ts";
import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { stringify } from "smol-toml";
import {
  checkBaseEnvironment,
  checkHostPath,
  nativeCheckEnvironment,
  checkConfigurationFiles,
} from "../../../../src/core/execution/checks/check-environment.ts";
import { runCommand } from "../../../../src/core/execution/checks/check-command.ts";
import { checkInvocation } from "../../../../src/core/execution/checks/check-invocation.ts";
import { checkFingerprint, changedConfigurationFiles } from "../../../../src/core/execution/checks/check-inputs.ts";
import { withDevelopmentSelection } from "../../../../src/core/execution/environments/environments.ts";
import { configFromData } from "../../../../src/core/projects/project-configuration.ts";
import { consumerEnvironment } from "../../../integration/consumers/consumer-environment.ts";

vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  return {
    ...actual,
    spawnSync: vi.fn((command: string, args: readonly string[] = [], options?: SpawnSyncOptionsWithStringEncoding) =>
      command === process.execPath && args.length === 1 && args[0] === "--version"
        ? { status: 0, stdout: `${process.version}\n`, stderr: "" }
        : actual.spawnSync(command, args, options),
    ),
  };
});
const distribution = resolve(import.meta.dirname, "../../../../..");
const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture(languages: string[] = [], pass: string[] = []) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "workbench-check-contract-"))),
    root = join(base, "project");
  temporary.push(base);
  mkdirSync(join(root, "workbench"), { recursive: true });
  writeFileSync(
    join(root, "workbench/config.toml"),
    stringify({
      schema_version: 1,
      tool: fixtureExecutablePin,
      markdown: { wrap_width: 120 },
      compatibility: { required: false },
      checks: { pass_environment: pass },
    }),
  );
  writeFileSync(
    join(root, "workbench/projects.toml"),
    stringify({
      project: [{ id: "fixture", path: "." }],
      language_root: languages.map((language) => ({ language, path: "." })),
    }),
  );
  for (const [key, val] of Object.entries({
    WORKBENCH_DISTRIBUTION_ROOT: distribution,
    WORKBENCH_CACHE_HOME: join(base, "cache"),
    WORKBENCH_CONFIG_HOME: join(base, "config"),
    WORKBENCH_DATA_HOME: join(base, "data"),
    WORKBENCH_STATE_HOME: join(base, "state"),
    WORKBENCH_STORAGE_EXTERNAL: "false",
    WORKBENCH_STORAGE_ROOT: undefined,
    WORKBENCH_LOCAL_CONFIG_ROOT: undefined,
    WORKBENCH_EPHEMERAL_CHECKOUT: undefined,
  }))
    vi.stubEnv(key, val);
  registerProject(root, "fixture");
  return { base, root };
}

test.each(["nix", "guix"] as const)(
  "offline %s checks use an existing prepared profile and explain how to prepare a missing one",
  onLinux,
  (manager) => {
    const { root } = fixture();
    for (const file of ["flake.nix", "flake.lock", "channels.scm", "manifest.scm"]) writeFileSync(join(root, file), "");
    const profile = join(root, "prepared-profile");
    vi.stubEnv("WORKBENCH_OFFLINE", "1");
    vi.stubEnv("WORKBENCH_PREPARED", undefined);
    vi.stubEnv("WORKBENCH_ENVIRONMENTS", undefined);
    vi.stubEnv("WORKBENCH_DEVCONTAINER", undefined);
    const command = () =>
      checkInvocation(root, manager, ["node", "--version"], root, undefined, undefined, undefined, profile);
    expect(command).toThrow(`workbench prepare --environment ${manager}`);
    writeFileSync(profile, "prepared");
    const invocation = command();
    expect(invocation).toContain(manager === "guix" ? `--profile=${profile}` : profile);
    if (manager === "guix") expect(invocation).not.toContain("--emulate-fhs");
    expect(invocation.slice(-3)).toEqual([manager === "guix" ? "--" : "--command", "node", "--version"]);
  },
);

test("Nix Docker carries self-hosted identity only for the Workbench checkout", onLinux, () => {
  const { root } = fixture();
  for (const file of ["flake.nix", "flake.lock"]) writeFileSync(join(root, file), "");
  const image = `nixos/nix@sha256:${"0".repeat(64)}`;
  const invocation = () => checkInvocation(root, "nix-docker", ["node", "--version"], root, image);
  expect(invocation()).not.toContain("WORKBENCH_SELF_HOSTED_SOURCE=/work");

  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/workbench.mjs"), "");
  mkdirSync(join(root, "languages"));
  writeFileSync(join(root, "languages/index.toml"), "");
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", root);
  const command = invocation();
  expect(command).toEqual(
    expect.arrayContaining(["WORKBENCH_EPHEMERAL_CHECKOUT=1", "WORKBENCH_SELF_HOSTED_SOURCE=/work"]),
  );
  expect(command.join(" ")).toContain("--keep WORKBENCH_EPHEMERAL_CHECKOUT --keep WORKBENCH_SELF_HOSTED_SOURCE");
});

test.each(["guix", "nix", "nix-docker"] as const)(
  "%s preserves the launcher identity only for the matching self-hosted snapshot",
  onLinux,
  (manager) => {
    const { root } = fixture();
    for (const file of ["channels.scm", "manifest.scm", "flake.nix", "flake.lock"]) writeFileSync(join(root, file), "");
    vi.stubEnv("WORKBENCH_OFFLINE", undefined);
    vi.stubEnv("WORKBENCH_PREPARED", undefined);
    vi.stubEnv("WORKBENCH_ENVIRONMENTS", undefined);
    vi.stubEnv("WORKBENCH_EPHEMERAL_CHECKOUT", "1");
    const invocation = () =>
      checkInvocation(root, manager, ["node", "--version"], root, `nixos/nix@sha256:${"0".repeat(64)}`).join(" ");
    vi.stubEnv("WORKBENCH_SELF_HOSTED_SOURCE", distribution);
    expect(invocation()).not.toContain("WORKBENCH_SELF_HOSTED_SOURCE");
    vi.stubEnv("WORKBENCH_SELF_HOSTED_SOURCE", root);
    expect(invocation()).toContain("WORKBENCH_SELF_HOSTED_SOURCE");
  },
);

test("native signing tools precede the MSYS GnuPG on PATH", onWindows, () => {
  const { base, root } = fixture();
  const msys = join(base, "msys"),
    native = join(base, "native");
  for (const directory of [msys, native]) {
    mkdirSync(directory);
    for (const executable of ["gpg.exe", "gpgconf.exe", "gpg-agent.exe"])
      writeFileSync(join(directory, executable), "");
  }
  writeFileSync(join(msys, "msys-2.0.dll"), "");
  const inputPath = [msys, native].join(delimiter);
  vi.stubEnv("PATH", inputPath);
  const path = checkHostPath({ PATH: inputPath }).split(delimiter);
  expect(path[1]).toBe(realpathSync(native));
  expect(checkBaseEnvironment(root, root).PATH?.split(delimiter)[1]).toBe(realpathSync(native));
});

test("OCaml preparation and scoped checks use the canonical addresses of configured compiler tools", onLinux, () => {
  const { base, root } = fixture(["ocaml"], ["CC", "LD"]);
  const alias = join(base, "compiler-alias");
  symlinkSync(process.execPath, alias);
  vi.stubEnv("CC", alias);
  vi.stubEnv("LD", "ld");

  const environment = checkBaseEnvironment(root, root);
  expect(environment.CC).toBe(realpathSync(process.execPath));
  expect(environment.LD).toBe("ld");
});

test("native tools receive the declared environment rather than the caller environment", () => {
  const { root } = fixture([], ["APPLICATION_MODE"]);
  vi.stubEnv("CODEX_SESSION_ID", "private-session");
  vi.stubEnv("UNDECLARED_RESOURCE_LIMIT", "1234");
  vi.stubEnv("UNDECLARED_SECRET", "not passed");
  vi.stubEnv("MSYSTEM", "UCRT64");
  vi.stubEnv("APPLICATION_MODE", "literal value with $ and spaces");
  const output = join(root, "environment.json");
  runCommand(
    root,
    "environment fixture",
    [
      process.execPath,
      "-e",
      `require('node:fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.env)); require('node:fs').writeFileSync('arguments.json',JSON.stringify(process.argv.slice(1)))`,
      "C:\\users\\literal $HOME 'quoted'",
    ],
    "native",
    root,
  );
  const actual = JSON.parse(readFileSync(output, "utf8")) as Record<string, string>;
  expect(JSON.parse(readFileSync(join(root, "arguments.json"), "utf8"))).toEqual(["C:\\users\\literal $HOME 'quoted'"]);
  expect(actual.APPLICATION_MODE).toBe("literal value with $ and spaces");
  if (process.platform === "win32") {
    const git = spawnSync("git", ["--exec-path"], { env: actual, encoding: "utf8" });
    expect(git.status, git.stderr).toBe(0);
    expect(actual.MSYSTEM).toBe(basename(resolve(git.stdout.trim(), "../..")).toUpperCase());
  } else expect(actual.MSYSTEM).toBe("UCRT64");
  expect(JSON.stringify(vi.mocked(spawnSync).mock.calls.map(([command, args]) => [command, args]))).not.toContain(
    "literal value with $ and spaces",
  );
  for (const name of ["CODEX_SESSION_ID", "UNDECLARED_RESOURCE_LIMIT", "UNDECLARED_SECRET"])
    expect(actual).not.toHaveProperty(name);
  expect(actual.WORKBENCH_PROJECT_ROOT).toBe(root);
  expect(process.env.CODEX_SESSION_ID).toBe("private-session");
});

test("native tool installation preserves literal arguments and explicit execution context", () => {
  const { root } = fixture();
  const output = join(root, "installation.json");
  const args = ["writer's notes", "space 雪", 'literal "quote"', "", "$HOME;$(false)"];
  runCommand(
    root,
    "bootstrap argument fixture",
    [
      process.execPath,
      "-e",
      `require('node:fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify({args:process.argv.slice(1),root:process.env.WORKBENCH_PROJECT_ROOT,distribution:process.env.WORKBENCH_DISTRIBUTION_ROOT}))`,
      ...args,
    ],
    "native",
    root,
    undefined,
    false,
  );
  expect(JSON.parse(readFileSync(output, "utf8"))).toEqual({ args, root, distribution });
});

test("language settings are scoped to their registered root and generated selections remain authoritative", () => {
  const { root } = fixture(["typescript"]);
  vi.stubEnv("WORKBENCH_CPUS", undefined);
  vi.stubEnv("WORKBENCH_CPU_BUDGET", "1");
  vi.stubEnv("NODE_OPTIONS", "--no-warnings");
  vi.stubEnv("RUSTFLAGS", "-C opt-level=2");
  vi.stubEnv("GOFLAGS", "-tags=custom");
  const env = nativeCheckEnvironment(root, root, {}, 2);
  expect(env).not.toHaveProperty("NODE_OPTIONS");
  for (const name of ["RUSTFLAGS", "GOFLAGS", "CARGO_BUILD_JOBS", "GOMAXPROCS"]) expect(env).not.toHaveProperty(name);
  expect(env.WORKBENCH_CPU_BUDGET).toBe("1");
  expect(env.UV_THREADPOOL_SIZE).toBe("1");
  writeFileSync(
    join(root, "workbench/projects.toml"),
    stringify({ project: [{ id: "fixture", path: "." }], language_root: [{ language: "go", path: "." }] }),
  );
  const go = nativeCheckEnvironment(root, root, {}, 2);
  expect(go.GOFLAGS).toBe("-p=1");
  expect(go.GOTOOLCHAIN).toBe("local");
  expect(go.GOENV).toBe("off");
  expect(go).not.toHaveProperty("NODE_OPTIONS");
});

test("Python checks retain their managed interpreter location without forwarding it to other languages", () => {
  const { base, root } = fixture(["python"]);
  const location = join(base, "managed-python"),
    cache = join(base, "python-downloads");
  vi.stubEnv("UV_PYTHON_INSTALL_DIR", location);
  vi.stubEnv("UV_PYTHON_CACHE_DIR", cache);
  expect(checkBaseEnvironment(root, root)).toMatchObject({
    UV_PYTHON_INSTALL_DIR: location,
    UV_PYTHON_CACHE_DIR: cache,
  });
  writeFileSync(
    join(root, "workbench/projects.toml"),
    stringify({ project: [{ id: "fixture", path: "." }], language_root: [{ language: "typescript", path: "." }] }),
  );
  expect(checkBaseEnvironment(root, root)).not.toHaveProperty("UV_PYTHON_INSTALL_DIR");
  expect(checkBaseEnvironment(root, root)).not.toHaveProperty("UV_PYTHON_CACHE_DIR");
});

test("Python build storage appends cache options only to declared caller test options", () => {
  const { root } = fixture(["python"]);
  vi.stubEnv("WORKBENCH_STORAGE_EXTERNAL", "true");
  vi.stubEnv("PYTEST_ADDOPTS", "--ignore=tests");
  const generated = nativeCheckEnvironment(root, root).PYTEST_ADDOPTS;
  expect(generated).toContain("-o cache_dir=");
  expect(generated).not.toContain("--ignore=tests");
  const { root: explicit } = fixture(["python"], ["PYTEST_ADDOPTS"]);
  vi.stubEnv("WORKBENCH_STORAGE_EXTERNAL", "true");
  expect(nativeCheckEnvironment(explicit, explicit).PYTEST_ADDOPTS).toContain("--ignore=tests -o cache_dir=");
});

test("Rust checks retain isolated manager locations and the Windows SDK linker contract", () => {
  const { base, root } = fixture(["rust"]);
  const settings = {
    CARGO_HOME: join(base, "cargo"),
    RUSTUP_HOME: join(base, "rustup"),
    CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER: join(base, "sdk", "link.exe"),
    LIB: join(base, "sdk", "lib"),
  };
  for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);
  expect(checkBaseEnvironment(root, root)).toMatchObject(settings);
});

test("nested integration roots retain manager stores without inheriting unrelated language options", () => {
  const { base, root } = fixture(["typescript"]);
  const roots = [
    { language: "typescript", path: "." },
    { language: "rust", path: "rust" },
    { language: "python", path: "python" },
  ];
  for (const { path } of roots) mkdirSync(join(root, path), { recursive: true });
  writeFileSync(
    join(root, "workbench/projects.toml"),
    stringify({ project: [{ id: "fixture", path: "." }], language_root: roots }),
  );
  const locations = {
    CARGO_HOME: join(base, "cargo"),
    RUSTUP_HOME: join(base, "rustup"),
    UV_PYTHON_INSTALL_DIR: join(base, "python"),
    UV_PYTHON_CACHE_DIR: join(base, "python-downloads"),
  };
  const outer = checkBaseEnvironment(root, root, {
    ...process.env,
    ...locations,
    RUSTFLAGS: "caller flags",
    PYTHONPATH: "caller imports",
  });
  expect(outer).toMatchObject(locations);
  expect(outer).not.toHaveProperty("RUSTFLAGS");
  expect(outer).not.toHaveProperty("PYTHONPATH");
  for (const { path } of roots) expect(checkBaseEnvironment(root, join(root, path), outer)).toMatchObject(locations);
});

test.each([
  ["c", ["CC", "CXX", "CFLAGS", "CPPFLAGS", "LDFLAGS", "CPATH", "C_INCLUDE_PATH", "LIBRARY_PATH"]],
  ["cpp", ["CXXFLAGS", "CPLUS_INCLUDE_PATH", "LD_LIBRARY_PATH", "CMAKE_PREFIX_PATH", "PKG_CONFIG_PATH"]],
  [
    "rust",
    ["RUSTFLAGS", "CARGO_ENCODED_RUSTFLAGS", "RUSTDOCFLAGS", "CARGO_INCREMENTAL", "RUSTC_WRAPPER", "CROSS_BUILD_OPTS"],
  ],
  ["typescript", ["NODE_ENV", "NODE_OPTIONS"]],
  ["javascript", ["NODE_ENV", "NODE_OPTIONS"]],
  ["python", ["PYTHONPATH", "PYTHONHASHSEED", "PYTEST_ADDOPTS"]],
  ["go", ["GOFLAGS", "GOOS", "GOARCH", "CGO_ENABLED", "CC", "CXX", "CGO_CFLAGS", "CGO_LDFLAGS"]],
  ["java", ["MAVEN_OPTS", "JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS"]],
  ["ruby", ["RUBYOPT", "RUBYLIB", "CFLAGS", "LDFLAGS"]],
  ["php", ["PHPRC", "PHP_INI_SCAN_DIR"]],
] satisfies [string, string[]][])(
  "%s ignores ambient build overrides unless the project declares them",
  (language, names) => {
    const { root } = fixture([language]);
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !names.includes(name)));
    const caller = { ...clean, ...Object.fromEntries(names.map((name) => [name, "user-specific override"])) };
    expect(checkBaseEnvironment(root, root, caller)).toEqual(checkBaseEnvironment(root, root, clean));
    const { root: explicit } = fixture([language], names);
    for (const name of names)
      expect(checkBaseEnvironment(explicit, explicit, caller)[name]).toBe("user-specific override");
  },
);

test("agent compiler selections and terminal include paths produce identical check inputs and child environments", async () => {
  const { root } = fixture(["c", "cpp"]);
  expect(spawnSync("git", ["init", "--quiet"], { cwd: root }).status).toBe(0);
  const names = ["CC", "CXX", "C_INCLUDE_PATH", "CPLUS_INCLUDE_PATH", "LIBRARY_PATH"];
  for (const name of names) vi.stubEnv(name, undefined);
  vi.stubEnv("CC", "agent-cc");
  vi.stubEnv("CXX", "agent-cxx");
  const plan = checkPlan(root, [configuredCheck({ command: [process.execPath, "-e", "process.exit(0)"] })]);
  const before = await checkFingerprint(root, {}, plan);
  vi.stubEnv("CC", undefined);
  vi.stubEnv("CXX", undefined);
  for (const name of names.slice(2)) vi.stubEnv(name, "/user/include-or-libraries");
  expect(await checkFingerprint(root, {}, plan)).toEqual(before);
  const output = join(root, "child.json");
  const command = [
    process.execPath,
    "-e",
    `require('node:fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify(process.env))`,
  ];
  runCommand(root, "compiler environment fixture", command, "native", root);
  const child = JSON.parse(readFileSync(output, "utf8")) as Record<string, string>;
  for (const name of names) expect(child).not.toHaveProperty(name);
  const delegated = spawnSync(
    process.execPath,
    [join(distribution, "bin/workbench.mjs"), "native-exec", root, "--", ...command],
    { cwd: root, encoding: "utf8" },
  );
  expect(delegated.status, delegated.stderr).toBe(0);
  const delegatedChild = JSON.parse(readFileSync(output, "utf8")) as Record<string, string>;
  for (const name of names) expect(delegatedChild).not.toHaveProperty(name);
  mkdirSync(join(root, ".devcontainer"));
  writeFileSync(join(root, ".devcontainer/devcontainer.json"), "{}");
  vi.stubEnv("WORKBENCH_DEVCONTAINER", "1");
  runCommand(root, "inside native container fixture", command, "devcontainer", root);
  const containerChild = JSON.parse(readFileSync(output, "utf8")) as Record<string, string>;
  for (const name of names) expect(containerChild).not.toHaveProperty(name);
});

test("unrelated PATH additions and profile symlink spelling do not select a different host tool environment", () => {
  const { base, root } = fixture();
  const empty = join(base, "unrelated-agent-bin");
  mkdirSync(empty);
  const original = checkHostPath(process.env);
  const source = { ...process.env, PATH: empty + delimiter + (process.env.PATH ?? ""), CODEX_THREAD_ID: "another" };
  expect(checkHostPath(source)).toBe(original);
  expect(checkBaseEnvironment(root, root, source)).toEqual(checkBaseEnvironment(root, root));
});

test("native gates ignore caller Git and shell replacements, including while identifying cached inputs", async () => {
  const { base, root } = fixture();
  expect(spawnSync("git", ["init", "--quiet"], { cwd: root }).status).toBe(0);
  expect(spawnSync("git", ["add", "."], { cwd: root }).status).toBe(0);
  const plan = checkPlan(root, [configuredCheck({ command: [process.execPath, "-e", "process.exit(0)"] })]);
  const clean = checkBaseEnvironment(root, root);
  const before = await checkFingerprint(root, {}, plan);
  const poison = join(base, "caller-tools");
  mkdirSync(poison);
  for (const name of ["git", "bash", "sh", "env"])
    writeFileSync(join(poison, name + (process.platform === "win32" ? ".exe" : "")), "untrusted caller replacement", {
      mode: 0o755,
    });
  vi.stubEnv("PATH", poison + delimiter + (process.env.PATH ?? ""));
  const actual = checkBaseEnvironment(root, root);
  expect(actual).toEqual(clean);
  expect(actual.PATH?.split(delimiter)).not.toContain(poison);
  expect(spawnSync("git", ["--version"], { env: actual, encoding: "utf8" }).status).toBe(0);
  expect(await checkFingerprint(root, {}, plan)).toEqual(before);
});

test("a project can explicitly forward its caller PATH instead of using pristine host discovery", () => {
  const { root, base } = fixture([], ["PATH"]);
  const selected = join(base, "chosen-tools") + delimiter + join(base, "chosen-fallback");
  expect(checkBaseEnvironment(root, root, { ...process.env, PATH: selected }).PATH).toBe(selected);
});

test("Windows pristine discovery includes Git, PowerShell and the native prerequisite installer locations", () => {
  const paths = platformHostDirectories(
    { SystemRoot: "D:\\Windows", ProgramFiles: "D:\\Applications", LOCALAPPDATA: "D:\\Users\\fixture\\AppData\\Local" },
    "win32",
  );
  expect(paths).toEqual(
    expect.arrayContaining([
      "D:\\Applications\\Git\\cmd",
      "D:\\Windows\\System32",
      "D:\\Windows\\System32\\WindowsPowerShell\\v1.0",
      "D:\\Applications\\PowerShell\\7",
      "D:\\Users\\fixture\\AppData\\Local\\Programs\\Git\\cmd",
      "C:\\msys64\\ucrt64\\bin",
      "C:\\msys64\\usr\\bin",
    ]),
  );
  expect(platformHostDirectories({ PATH: "arbitrary caller toolchain" }, "darwin")).toEqual(
    platformHostDirectories({}, "darwin"),
  );
  expect(
    platformHostDirectories(
      {
        SYSTEMROOT: "D:\\Windows",
        PROGRAMFILES: "D:\\Applications",
        localappdata: "D:\\Users\\fixture\\AppData\\Local",
      },
      "win32",
    ),
  ).toEqual(paths);
});

test("resolved host utilities preserve caller precedence rather than whichever utility was enumerated first", () => {
  const { base } = fixture();
  const preferred = join(base, "preferred"),
    fallback = join(base, "fallback");
  mkdirSync(preferred);
  mkdirSync(fallback);
  const suffix = process.platform === "win32" ? ".exe" : "";
  for (const [directory, name] of [
    [preferred, "gpg"],
    [fallback, "git"],
    [fallback, "gpg"],
  ] as const)
    writeFileSync(join(required(directory, "Fixture value directory"), name + suffix), "fixture", { mode: 0o755 });
  const paths = checkHostPath({ PATH: [preferred, fallback].join(delimiter) }).split(delimiter);
  expect(paths.indexOf(preferred)).toBeGreaterThanOrEqual(0);
  expect(paths.indexOf(preferred)).toBeLessThan(paths.indexOf(fallback));
});

test("Windows checks retain SDK tools through the restricted host PATH", onWindows, () => {
  const { base } = fixture(["cpp"]);
  const sdk = join(base, "sdk"),
    linker = join(base, "linker");
  mkdirSync(sdk);
  mkdirSync(linker);
  for (const name of ["rc.exe", "mt.exe"]) writeFileSync(join(sdk, name), "fixture");
  writeFileSync(join(linker, "link.exe"), "fixture");
  const paths = checkHostPath({ PATH: [sdk, linker].join(delimiter) }).split(delimiter);
  expect(paths).toContain(sdk);
  expect(paths).toContain(linker);
});

test("consumer PATH retains the Go race detector's host C compiler", onWindows, () => {
  const { base } = fixture(["go"]),
    compiler = join(base, "compiler");
  mkdirSync(compiler);
  writeFileSync(join(compiler, "gcc.exe"), "fixture");
  const source = { PATH: compiler };
  expect(checkHostPath(source, ["go"]).split(delimiter)).toContain(compiler);
  expect(checkHostPath(source, ["typescript"]).split(delimiter)).not.toContain(compiler);
});

test("outer checks retain the declared Go host SDK for nested consumers", onWindows, () => {
  const { base, root } = fixture(["typescript"], ["PATH"]),
    compiler = join(base, "compiler");
  mkdirSync(compiler);
  writeFileSync(join(compiler, "gcc.exe"), "fixture");
  mkdirSync(join(root, "go"));
  writeFileSync(
    join(root, "workbench/projects.toml"),
    stringify({
      project: [{ id: "fixture", path: "." }],
      language_root: [
        { language: "typescript", path: "." },
        { language: "go", path: "go" },
      ],
    }),
  );
  const env = checkBaseEnvironment(root, root, { ...process.env, PATH: compiler });
  expect(checkHostPath(env, ["go"]).split(delimiter)).toContain(compiler);
});

test("nested SDK installation retains the project's declared Homebrew manager", onMacOS, () => {
  const { base, root } = fixture(["typescript"], ["PATH"]),
    manager = join(base, "manager");
  mkdirSync(join(root, "php"));
  writeFileSync(
    join(root, "workbench/projects.toml"),
    stringify({
      project: [{ id: "fixture", path: "." }],
      language_root: [
        { language: "typescript", path: "." },
        { language: "php", path: "php" },
      ],
    }),
  );
  mkdirSync(manager);
  writeFileSync(join(manager, "brew"), "#!/bin/sh\nprintf 'fixture Homebrew\\n'\n", { mode: 0o755 });
  const env = consumerEnvironment(
    {
      temporary: base,
      directory: distribution,
      launcher: "unused",
      prefix: join(base, "npm"),
      languages: ["php"],
      environment: checkBaseEnvironment(root, root, { ...process.env, PATH: manager }),
    },
    { tools: join(base, "cache"), builds: join(base, "build") },
  );
  const result = spawnSync("brew", ["--version"], { env, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toBe("fixture Homebrew\n");
});

test("Git hooks and callers select the same Windows Git and temporary paths", onWindows, () => {
  const { base, root } = fixture();
  const result = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  expect(result.status).toBe(0);
  const binary = resolve(result.stdout.trim(), "../../bin/git.exe");
  const wrapper = resolve(binary, "../../../cmd/git.exe");
  const initial = checkBaseEnvironment(root, root, { ...process.env, PATH: dirname(wrapper), TMPDIR: base });
  const hook = checkBaseEnvironment(root, root, {
    ...process.env,
    PATH: dirname(binary),
    TMPDIR: base.replaceAll("\\", "/"),
  });
  expect(initial).toEqual(hook);
});

test("checks and hooks share Git tools despite an earlier separate MSYS", onWindows, () => {
  const { base, root } = fixture();
  const result = spawnSync("git", ["--exec-path"], { encoding: "utf8" });
  expect(result.status).toBe(0);
  const binary = resolve(result.stdout.trim(), "../../bin/git.exe");
  const wrapper = resolve(binary, "../../../cmd/git.exe");
  const utilities = resolve(binary, "../../../usr/bin");
  const separate = join(base, "msys", "usr", "bin");
  mkdirSync(separate, { recursive: true });
  for (const name of ["sh.exe", "bash.exe", "env.exe", "curl.exe"])
    writeFileSync(join(separate, name), "separate installation");
  const callerPath = [separate, dirname(wrapper), process.env.PATH].join(delimiter);
  const before = checkBaseEnvironment(root, root, { ...process.env, MSYSTEM: undefined, PATH: callerPath });
  const hook = checkBaseEnvironment(root, root, {
    ...process.env,
    MSYSTEM: basename(dirname(dirname(binary))).toUpperCase(),
    PATH: [dirname(binary), utilities, callerPath].join(delimiter),
  });
  expect(before).toEqual(hook);
  expect(required(before.PATH, "Expected fixture value: before.PATH").split(delimiter)).not.toContain(separate);
});

test("exact-name forwarding distinguishes unset and empty values and rejects patterns or duplicate names", () => {
  const { root } = fixture([], ["MY_INPUT"]);
  expect(checkBaseEnvironment(root, root, { ...process.env, MY_INPUT: undefined })).not.toHaveProperty("MY_INPUT");
  expect(checkBaseEnvironment(root, root, { ...process.env, MY_INPUT: "" }).MY_INPUT).toBe("");
  for (const names of [["CUSTOM_*"], ["A", "a"], ["INVALID=NAME"]] as const)
    expect(() =>
      configFromData({ schema_version: 1, checks: { pass_environment: names } }, undefined, "config.toml"),
    ).toThrow(/environment/);
});

test("agent locale overrides do not change the native tool environment unless explicitly declared", () => {
  const { root } = fixture();
  const terminal = { ...process.env, LC_ALL: undefined, LC_CTYPE: undefined, LANGUAGE: undefined };
  const agent = { ...terminal, LC_ALL: "C", LC_CTYPE: "C.UTF-8", LANGUAGE: "de" };
  const expected = checkBaseEnvironment(root, root, terminal);
  expect(checkBaseEnvironment(root, root, agent)).toEqual(expected);
  expect(expected.LANG).toBe(process.env.LANG);
  for (const name of ["LC_ALL", "LC_CTYPE", "LANGUAGE"]) expect(expected).not.toHaveProperty(name);
  const { root: explicit } = fixture([], ["LC_ALL", "LC_CTYPE", "LANGUAGE"]);
  expect(checkBaseEnvironment(explicit, explicit, agent)).toMatchObject({
    LC_ALL: "C",
    LC_CTYPE: "C.UTF-8",
    LANGUAGE: "de",
  });
});

test("Cargo ancestor discovery ignores absent candidates and discovers newly created configuration", () => {
  const { base, root } = fixture(["rust"]);
  const env = checkBaseEnvironment(root, root);
  const config = join(base, ".cargo/config.toml");
  const before = checkConfigurationFiles(root, root, env);
  expect(before).not.toContain(config);
  expect(before).not.toContain(join(root, ".cargo/config.toml"));
  mkdirSync(join(base, ".cargo"));
  writeFileSync(config, "[build]\njobs = 2\n");
  expect(checkConfigurationFiles(root, root, env)).toContain(config);
  rmSync(config);
  expect(checkConfigurationFiles(root, root, env)).toEqual(before);
});

test("user tool configuration bytes invalidate evidence without changing source or printing their contents", async () => {
  const { base, root } = fixture(["java"]);
  const definition = join(root, "workbench/languages/java");
  mkdirSync(definition, { recursive: true });
  writeFileSync(
    join(definition, "config.toml"),
    stringify({
      schema_version: 1,
      id: "java",
      name: "Java",
      summary: "Configuration-only fixture",
      reference: ".",
      manifests: ["pom.xml"],
    }),
  );
  writeFileSync(
    join(definition, "automation.toml"),
    stringify({ schema_version: 1, command: [{ role: "test", command: ["node", "--version"] }] }),
  );
  const home = join(base, "home");
  mkdirSync(join(home, ".m2"), { recursive: true });
  vi.stubEnv("HOME", home);
  const settings = join(home, ".m2/settings.xml");
  writeFileSync(settings, "first settings");
  expect(spawnSync("git", ["init", "--quiet"], { cwd: root }).status).toBe(0);
  const plan = checkPlan(root, [
    configuredCheck({ name: "fixture", role: "test", command: [process.execPath, "-e", "process.exit(0)"] }),
  ]);
  const env = nativeCheckEnvironment(root, root);
  expect(checkConfigurationFiles(root, root, env)).toContain(settings);
  const before = await checkFingerprint(root, {}, plan);
  writeFileSync(settings, "changed private settings");
  const after = await checkFingerprint(root, {}, plan);
  expect(after.components.source).toBe(before.components.source);
  expect(after.components.environment).not.toBe(before.components.environment);
  expect(changedConfigurationFiles(before, after)).toEqual([settings]);
  expect(JSON.stringify(after)).not.toContain("private settings");
});

test("staged snapshots reuse environment evidence when checkout paths sort across user configuration", async () => {
  const { base, root } = fixture();
  const home = join(base, "home"),
    snapshot = join(base, "a-snapshot"),
    config = join(root, "workbench/config.toml");
  mkdirSync(home);
  vi.stubEnv("HOME", home);
  writeFileSync(join(home, "tool.toml"), "user configuration\n");
  writeFileSync(join(root, "tool.toml"), "project configuration\n");
  writeFileSync(
    config,
    readFileSync(config, "utf8") + 'environment_files=["${WORKBENCH_PROJECT_ROOT}/tool.toml", "${HOME}/tool.toml"]\n',
  );
  expect(spawnSync("git", ["init", "--quiet"], { cwd: root }).status).toBe(0);
  expect(spawnSync("git", ["add", "."], { cwd: root }).status).toBe(0);
  const checks = [
    configuredCheck({ name: "fixture", role: "test", command: [process.execPath, "-e", "process.exit(0)"] }),
  ];
  const working = await checkFingerprint(root, {}, checkPlan(root, checks));
  cpSync(root, snapshot, { recursive: true });
  vi.stubEnv("WORKBENCH_LOCAL_CONFIG_ROOT", root);
  vi.stubEnv("WORKBENCH_EPHEMERAL_CHECKOUT", "1");
  const staged = await checkFingerprint(snapshot, {}, checkPlan(snapshot, checks));
  expect(staged.components.environment).toBe(working.components.environment);
  expect(staged.configurationFiles).toEqual(working.configurationFiles);
  expect(staged.key).toBe(working.key);
});

test("default and explicit native selection provide the same environment across agent and terminal contexts", () => {
  const { root } = fixture();
  const file = join(root, "workbench/config.toml");
  writeFileSync(
    file,
    readFileSync(file, "utf8") +
      '\n[development]\ndefault="native"\n[[development.profiles]]\nname="native"\nbuilder="native"\nworkspace="host"\n',
  );
  const explicit = withDevelopmentSelection(root, "native", undefined, () => nativeCheckEnvironment(root, root));
  vi.stubEnv("CODEX_SESSION_ID", "agent-session");
  vi.stubEnv("UNDECLARED_RESOURCE_LIMIT", "100000000");
  const implicit = withDevelopmentSelection(root, undefined, undefined, () => nativeCheckEnvironment(root, root));
  expect(implicit).toEqual(explicit);
});

test("additional configuration file inputs resolve only declared tool variables and detect missing files", () => {
  const { root, base } = fixture([], ["BUILD_SETTINGS_HOME"]);
  vi.stubEnv("BUILD_SETTINGS_HOME", base);
  const file = join(root, "workbench/config.toml");
  writeFileSync(file, readFileSync(file, "utf8") + 'environment_files=["${BUILD_SETTINGS_HOME}/extra.toml"]\n');
  const env = nativeCheckEnvironment(root, root);
  expect(checkConfigurationFiles(root, root, env)).toContain(join(base, "extra.toml"));
  delete env.BUILD_SETTINGS_HOME;
  expect(() => checkConfigurationFiles(root, root, env)).toThrow(/not in the tool environment/);
});

test("pristine Windows checks reject a caller-provided GCC directory", onWindows, () => {
  const { root: go, base } = fixture(["go"]);
  const { root: typescript } = fixture(["typescript"]);
  const compiler = join(base, "host-gcc");
  mkdirSync(compiler);
  writeFileSync(join(compiler, "gcc.exe"), "host SDK fixture");
  const source = { ...process.env, PATH: compiler, CC: "ambient override", CGO_ENABLED: "0" };
  const selected = checkBaseEnvironment(go, go, source);
  expect(selected.PATH?.split(delimiter)).not.toContain(compiler);
  expect(selected).not.toHaveProperty("CC");
  expect(selected).not.toHaveProperty("CGO_ENABLED");
  expect(checkBaseEnvironment(typescript, typescript, source).PATH?.split(delimiter)).not.toContain(compiler);
});

test("declared native Cargo target survives external storage and participates in the effective environment", () => {
  const { root, base } = fixture(["rust"], ["CARGO_TARGET_DIR"]);
  vi.stubEnv("WORKBENCH_STORAGE_EXTERNAL", "true");
  const target = join(base, "direnv-selected target");
  vi.stubEnv("CARGO_TARGET_DIR", target);
  expect(nativeCheckEnvironment(root, root).CARGO_TARGET_DIR).toBe(target);
  const other = join(base, "another target");
  vi.stubEnv("CARGO_TARGET_DIR", other);
  expect(nativeCheckEnvironment(root, root).CARGO_TARGET_DIR).toBe(other);
});
