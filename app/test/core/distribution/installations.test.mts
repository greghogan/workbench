import { setConfiguration } from "../../../src/core/configuration/config-command.ts";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { expect, test, vi } from "vitest";
import { installLauncher } from "../../../src/cli/installation.ts";
import { readToolPin, executingToolPin } from "../../../src/core/distribution/launcher-identity.js";
import { sameToolPin, toolSpecification } from "../../../src/core/toolchains/tool-pin.ts";
import { distribution, consumer } from "../../fixtures/adoption.mjs";
import { installationFixtures, pin } from "../../fixtures/installations.mjs";
import { captureBrowserService } from "../../integration/browser/service-output.mts";
import { projectRegistryPath, registerProject } from "../../../src/core/projects/project-registry.ts";
import { npmCommand } from "../../../src/core/toolchains/npm-command.ts";
import { captureOwnedChild, runOwnedChild } from "../../../src/core/runtime/owned-child.mjs";

const { fixture, temporary } = installationFixtures();

test("an installed user launcher rejects unsupported Node before invoking npm", () => {
  const root = fixture();
  const file = installLauncher(root, { directory: join(root, "bin"), ...pin });
  const result = spawnSync(
    process.execPath,
    ["-e", `Object.defineProperty(process.versions,'node',{value:'18.20.7'}); require(${JSON.stringify(file)});`],
    { cwd: root, env: { ...process.env, npm_execpath: join(root, "npm-cli.js") }, encoding: "utf8" },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("Node.js 18.20.8 or newer is required to bootstrap Workbench");
  expect(result.stderr).not.toContain("Cannot locate npm-cli.js");
  expect(result.stdout).toBe("");
});

test("a user launcher selects exact project revisions and preserves arguments and working directory", async () => {
  const root = fixture();
  const file = installLauncher(root, { directory: join(root, "bin"), ...pin });
  const fakeNpm = join(root, "npm-cli.mjs"),
    output = join(root, "invocation.json");
  writeFileSync(
    fakeNpm,
    `import {writeFileSync} from 'node:fs'; writeFileSync(process.env.INVOCATION, JSON.stringify({argv:process.argv.slice(2), cwd:process.cwd(), spec:process.env.WORKBENCH_EXECUTING_SPEC}));`,
  );
  const project = await consumer();
  temporary.push(project);
  const selected = { ...pin, revision: "b".repeat(40) };
  setConfiguration(project, "tool.repository", selected.repository);
  setConfiguration(project, "tool.revision", selected.revision);
  const nested = join(project, "nested");
  mkdirSync(nested);
  const state = join(root, "state");
  mkdirSync(state);
  writeFileSync(join(state, "projects.json"), "outer release cannot decode this registry\n");
  const result = spawnSync(process.execPath, [file, "record", "add", "task", "literal $HOME and spaces"], {
    cwd: nested,
    env: { ...process.env, WORKBENCH_STATE_HOME: state, npm_execpath: fakeNpm, INVOCATION: output },
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  const invocation = JSON.parse(readFileSync(output, "utf8")) as { cwd: string; spec: string; argv: string[] };
  expect(invocation.cwd).toBe(nested);
  expect(invocation.spec).toBe(toolSpecification(selected));
  expect(invocation.argv).toEqual([
    "exec",
    "--yes",
    `--package=${toolSpecification(selected)}`,
    "--",
    "workbench",
    "record",
    "add",
    "task",
    "literal $HOME and spaces",
  ]);
  expect(readFileSync(join(state, "projects.json"), "utf8")).toBe("outer release cannot decode this registry\n");
});

test.each([true, false])(
  "registration reports success only when the selected release can read its identity: %s",
  (compatible) => {
    const root = fixture(),
      project = join(root, "consumer"),
      state = join(root, "state");
    mkdirSync(join(project, "workbench"), { recursive: true });
    writeFileSync(join(project, "workbench/projects.toml"), '[[project]]\nid="consumer"\npath="."\n');
    const configuration = `schema_version=1\n[tool]\nrepository="${pin.repository}"\nrevision="${"b".repeat(40)}"\n`;
    writeFileSync(join(project, "workbench/config.toml"), configuration);
    const npm = join(root, "npm-cli.mjs");
    writeFileSync(
      npm,
      `import {readFileSync} from 'node:fs';import {join} from 'node:path';import {createHash} from 'node:crypto';
if(process.argv.at(-1)==='registration-check'){
 const directory=process.env.WORKBENCH_PROJECT_ROOT;
 const registry=JSON.parse(readFileSync(join(process.env.WORKBENCH_STATE_HOME,'projects.json'),'utf8'));
 const expected=createHash('sha256').update(directory).digest('hex').slice(0,24);
 const entry=registry.projects.find(entry=>entry.path===directory);
 if(!entry || ${compatible ? "false" : "entry.id!==expected"}){console.error('selected release cannot recognize the saved identity');process.exit(7);}
}`,
    );
    const result = spawnSync(process.execPath, [join(distribution, "bundle/main.cjs"), "project", "add", project], {
      cwd: root,
      env: {
        ...process.env,
        WORKBENCH_STATE_HOME: state,
        WORKBENCH_PROJECT_ROOT: root,
        npm_execpath: npm,
        npm_config_cache: join(root, "npm-cache"),
      },
      encoding: "utf8",
    });
    expect(result.status === 0, result.stderr).toBe(compatible);
    expect(result.stdout.includes(`Registered ${project}.`)).toBe(compatible);
    if (!compatible) expect(result.stderr).toContain("Registration was saved");
    expect(readFileSync(join(project, "workbench/config.toml"), "utf8")).toBe(configuration);
    const registry = JSON.parse(readFileSync(join(state, "projects.json"), "utf8")) as {
      projects: { path: string; state: string }[];
    };
    expect(
      registry.projects.some((entry) => resolve(entry.path) === resolve(project) && entry.state === "registered"),
    ).toBe(true);
  },
);

test("launcher installation installs completion for the detected shell", () => {
  const root = fixture();
  vi.stubEnv("SHELL", "/bin/bash");
  installLauncher(root, { directory: join(root, "bin"), ...pin });
  const completion = join(root, "data/bash-completion/completions/workbench");
  expect(readFileSync(completion, "utf8")).toContain("complete -o default -F _workbench_complete workbench");
  expect(existsSync(join(root, ".bashrc"))).toBe(false);
});

test("a failed npm acquisition identifies the pin and preserves the child's exit status", () => {
  const root = fixture(),
    file = installLauncher(root, { directory: join(root, "bin"), ...pin });
  const npm = join(root, "npm-cli.mjs");
  writeFileSync(npm, "process.exitCode=7;\n");
  const result = spawnSync(process.execPath, [file, "--help"], {
    cwd: root,
    env: { ...process.env, npm_execpath: npm, npm_config_cache: join(root, "empty-npm-cache") },
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(7);
  expect(result.stderr).toContain(pin.repository);
  expect(result.stderr).toContain(pin.revision);
});

test("the launcher queries npm configuration and directly reuses the exact materialized cache entry", () => {
  const root = fixture(),
    file = installLauncher(root, { directory: join(root, "bin"), ...pin }),
    cache = join(root, "npm-cache"),
    prefix = join(cache, "_npx/opaque-key"),
    directory = join(prefix, "node_modules/@workbench/cli"),
    output = join(root, "selected.json"),
    npm = join(root, "npm-cli.mjs");
  mkdirSync(join(directory, "bin"), { recursive: true });
  writeFileSync(
    join(prefix, "package-lock.json"),
    JSON.stringify({
      lockfileVersion: 3,
      packages: { "node_modules/@workbench/cli": { resolved: toolSpecification(pin) } },
    }),
  );
  writeFileSync(
    join(directory, "bin/workbench.mjs"),
    `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(output)}, JSON.stringify({args:process.argv.slice(2),cwd:process.cwd()}));\n`,
  );
  writeFileSync(
    npm,
    `if (process.argv[2] === 'config') console.log(${JSON.stringify(cache)}); else process.exitCode = 71;\n`,
  );
  const env = { ...process.env, npm_execpath: npm };
  for (const name of Object.keys(env)) if (name.toLowerCase() === "npm_config_cache") Reflect.deleteProperty(env, name);
  const result = spawnSync(process.execPath, [file, "record", "add", "task", "literal arguments 雪"], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(readFileSync(output, "utf8"))).toEqual({
    args: ["record", "add", "task", "literal arguments 雪"],
    cwd: root,
  });
});

test("executable selection reports the exact pin without acquiring it", () => {
  const root = fixture(),
    file = installLauncher(root, { directory: join(root, "bin"), ...pin });
  mkdirSync(join(root, "workbench"));
  const revision = "b".repeat(40);
  writeFileSync(
    join(root, "workbench/config.toml"),
    `[tool]\nrepository = "${pin.repository}"\nrevision = "${revision}"\n`,
  );
  const result = spawnSync(process.execPath, [file, "executable", "--selection", "--json"], {
    cwd: root,
    env: {
      ...process.env,
      npm_config_cache: join(root, "empty-cache"),
      npm_execpath: join(root, "unavailable-npm.mjs"),
    },
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({
    launcher: file,
    project: root,
    projectPin: { ...pin, revision },
    selectedPin: { revision },
    status: "acquisition required",
    entry: null,
  });
});

test("a real npm package serves a pinned project twice without another acquisition", async () => {
  const root = fixture();
  const source = join(root, "source");
  mkdirSync(source);
  for (const name of ["bin", "bundle", "languages"])
    cpSync(join(distribution, name), join(source, name), { recursive: true });
  mkdirSync(join(source, "app/src/cli"), { recursive: true });
  cpSync(join(distribution, "app/src/cli/main.ts"), join(source, "app/src/cli/main.ts"));
  writeFileSync(
    join(source, "package.json"),
    JSON.stringify({
      name: "@workbench/cli",
      version: "1.0.0",
      files: ["bin", "bundle", "app/src", "languages"],
      bin: { workbench: "bin/workbench.mjs" },
    }),
  );
  const env = { ...process.env, npm_config_offline: "true", npm_config_cache: join(root, "npm-cache") };
  const npm = npmCommand({ environment: env });
  const runNpm = (cwd: string, ...args: string[]) =>
    execFileSync(npm.command, [...npm.prefix, ...args], { cwd, env, encoding: "utf8", stdio: "pipe" });
  const [{ filename }] = JSON.parse(runNpm(source, "pack", "--ignore-scripts", "--json")) as [{ filename: string }];
  const prefix = join(env.npm_config_cache, "_npx", "installed");
  mkdirSync(prefix, { recursive: true });
  runNpm(prefix, "install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", join(source, filename));
  // npm records the tarball location for this offline test. Supply the equivalent Git binding used by npm exec.
  const lockPath = join(prefix, "package-lock.json");
  const lock = JSON.parse(readFileSync(lockPath, "utf8")) as { packages: Record<string, { resolved?: string }> };
  const installed = lock.packages["node_modules/@workbench/cli"];
  if (!installed) throw new Error("npm did not install the packed Workbench");
  installed.resolved = toolSpecification(pin);
  writeFileSync(lockPath, JSON.stringify(lock));

  const project = await consumer();
  temporary.push(project);
  setConfiguration(project, "tool.repository", pin.repository);
  setConfiguration(project, "tool.revision", pin.revision);
  registerProject(project, "consumer");
  const launcher = installLauncher(root, { directory: join(root, "bin"), ...pin });
  const npmGuard = join(root, "npm-cli.mjs");
  writeFileSync(npmGuard, 'throw new Error("Unexpected npm invocation after installation");\n');
  // The test owns its service discovery directory.
  const execution = {
    ...env,
    npm_execpath: npmGuard,
    WORKBENCH_SYSTEM_RUNTIME_DIRECTORY: join(root, "system-runtime"),
  };
  const selection = spawnSync(process.execPath, [launcher, "executable", "--selection", "--json"], {
    cwd: project,
    env: execution,
    encoding: "utf8",
  });
  expect(selection.status, selection.stderr).toBe(0);
  expect(JSON.parse(selection.stdout)).toMatchObject({ status: "npm cache", selectedPin: { revision: pin.revision } });
  for (let attempt = 0; attempt < 2; attempt++) {
    const service = new AbortController();
    const output = captureBrowserService(service);
    const state = join(root, "instance-" + String(attempt));
    if (process.platform === "win32") {
      // Each isolated service must see the same registration as the launcher.
      mkdirSync(state);
      cpSync(projectRegistryPath(), join(state, "projects.json"));
    }
    const running = runOwnedChild(process.execPath, [launcher, "serve", "--port", "0"], {
      cwd: project,
      // A forced Windows exit can leave an unconfirmed owner. Each start uses the
      // same installation, project and pin, with isolated service ownership.
      env: process.platform === "win32" ? { ...execution, WORKBENCH_STATE_HOME: state } : execution,
      signal: service.signal,
      output: output.capture,
    });
    const timer = setTimeout(() => {
      service.abort();
    }, 15000);
    try {
      const { url, httpCredentials } = await Promise.race([
        output.startup,
        running.then(() => {
          throw new Error(output.diagnostics());
        }),
      ]);
      expect((await fetch(url)).status).toBe(401);
      const basic = Buffer.from(`${httpCredentials.username}:${httpCredentials.password}`).toString("base64");
      const home = await fetch(url, { headers: { authorization: `Basic ${basic}` } });
      expect(home.status).toBe(200);
      expect(await home.text()).toContain("consumer");
    } finally {
      clearTimeout(timer);
      service.abort();
      await running;
    }
  }
}, 50000);

test.skipIf(process.platform === "win32")(
  "cancelling npm cache discovery drains the query without attempting acquisition",
  async () => {
    const root = fixture(),
      file = installLauncher(root, { directory: join(root, "bin"), ...pin }),
      npm = join(root, "npm-cli.mjs"),
      ready = join(root, "query-ready"),
      acquired = join(root, "unexpected-acquisition");
    writeFileSync(
      npm,
      `import {writeFileSync} from 'node:fs';
if (process.argv[2] === 'config') { writeFileSync(${JSON.stringify(ready)}, String(process.pid)); setInterval(() => {}, 1000); }
else writeFileSync(${JSON.stringify(acquired)}, 'unexpected');\n`,
    );
    const env = { ...process.env, npm_execpath: npm };
    for (const name of Object.keys(env))
      if (name.toLowerCase() === "npm_config_cache") Reflect.deleteProperty(env, name);
    const controller = new AbortController(),
      running = captureOwnedChild(process.execPath, [file, "--help"], { cwd: root, env, signal: controller.signal });
    try {
      let pid = 0;
      await vi.waitFor(
        () => {
          const contents = existsSync(ready) ? readFileSync(ready, "utf8") : "";
          expect(contents).toMatch(/^[1-9][0-9]*$/);
          pid = Number(contents);
        },
        { timeout: 10000 },
      );
      controller.abort();
      const outcome = await running;
      expect(outcome.error, outcome.stderr).toBeUndefined();
      expect(outcome.status, outcome.stderr).toBe(130);
      expect(existsSync(acquired)).toBe(false);
      expect(
        () => process.kill(pid, 0),
        `npm cache query PID ${String(pid)} remains after launcher cancellation (exit ${String(outcome.status)})`,
      ).toThrow();
    } finally {
      controller.abort();
      await running;
    }
  },
);

test("launcher installation preserves unrelated executables and can update only its own launcher", () => {
  const root = fixture(),
    directory = join(root, "bin");
  mkdirSync(directory);
  const file = join(directory, process.platform === "win32" ? "workbench.cjs" : "workbench");
  writeFileSync(file, "user-owned command");
  expect(() => installLauncher(root, { directory, ...pin })).toThrow(/preserving/);
  expect(readFileSync(file, "utf8")).toBe("user-owned command");
  rmSync(file);
  installLauncher(root, { directory, ...pin });
  installLauncher(root, { directory, ...pin, revision: "c".repeat(40) });
  expect(readFileSync(file, "utf8")).toContain("c".repeat(40));
  if (process.platform !== "win32") chmodSync(file, 0o755);
  expect((process.env.PATH ?? "").split(delimiter)).not.toContain(directory);
});

test("tool pins reject moving branches and do not depend on a collection declaration", () => {
  const root = fixture();
  mkdirSync(join(root, "workbench"));
  writeFileSync(
    join(root, "workbench/config.toml"),
    `[tool]\nrepository="${pin.repository}"\nrevision="${pin.revision}"\n`,
  );
  expect(readToolPin(root)).toEqual(pin);
  writeFileSync(join(root, "workbench/config.toml"), "schema_version=1\n");
  expect(() => readToolPin(root)).toThrow(/require \[tool\]/);
  expect(() => toolSpecification({ ...pin, revision: "main" })).toThrow(/immutable/);
  expect(() => toolSpecification({ ...pin, repository: "https://forge.example/repo.git\necho secret" })).toThrow();
});

test.each([
  ["https://github.com/example/workbench.git", "git+https://github.com/example/workbench.git"],
  ["https://gitlab.com/team/subgroup/workbench.git", "git+https://gitlab.com/team/subgroup/workbench.git"],
  ["https://forge.example:8443/tools/workbench.git", "git+https://forge.example:8443/tools/workbench.git"],
  ["https://forge.example", "git+https://forge.example/"],
  [
    "ssh://developer@forge.example:2222/team/workbench.git",
    "git+ssh://developer@forge.example:2222/team/workbench.git",
  ],
  ["git+https://forge.example/team/workbench.git", "git+https://forge.example/team/workbench.git"],
  ["git+ssh://git@[::1]:2222/team/workbench.git", "git+ssh://git@[::1]:2222/team/workbench.git"],
])("tool pins normalize repository URL %s", (repository, expected) => {
  expect(toolSpecification({ repository, revision: pin.revision })).toBe(`${expected}#${pin.revision}`);
  const revision = "b".repeat(64);
  expect(toolSpecification({ repository, revision })).toBe(`${expected}#${revision}`);
});

test.each([
  ["https://github.com/Example/Workbench.git", "ssh://git@github.com:22/example/workbench", true],
  ["https://github.com/Example/Workbench.git", "ssh://git@GITHUB.COM/example/workbench.git", true],
  ["https://gitlab.com/team/group/workbench.git", "ssh://git@gitlab.com/team/group/workbench.git", true],
  ["https://github.com/example/workbench.git", "ssh://other@github.com/example/workbench.git", false],
  ["https://github.com/example/workbench.git", "ssh://git@github.com:2222/example/workbench.git", false],
  ["https://github.com/example/workbench.git", "ssh://git@github-alias/example/workbench.git", false],
  ["https://github.com/example/workbench.git", "ssh://git@github.com/other/workbench.git", false],
  ["https://forge.example/team/workbench.git", "ssh://git@forge.example/team/workbench.git", false],
])("repository identity compares %s and %s conservatively", (left, right, equivalent) => {
  expect(sameToolPin({ ...pin, repository: left }, { ...pin, repository: right })).toBe(equivalent);
  expect(sameToolPin({ ...pin, repository: left }, { repository: right, revision: "b".repeat(40) })).toBe(false);
});

test.each([
  "http://forge.example/team/workbench.git",
  "git://forge.example/team/workbench.git",
  "file:///tmp/workbench",
  "github:example/workbench",
  "@workbench/cli",
  "--package=other",
  "https://",
  "ssh:///team/workbench.git",
  "https://forge.example/team/workbench.git#main",
  "https://forge.example/team/workbench.git?token=secret",
  "https://token@forge.example/team/workbench.git",
  "ssh://git:secret@forge.example/team/workbench.git",
  "https://forge.example\\team/workbench.git",
])("tool pins reject invalid or ambiguous repository source %s", (repository) => {
  expect(() => toolSpecification({ repository, revision: pin.revision })).toThrow(/tool/);
});

test.each([
  "git+https://forge.example/team/workbench.git",
  "git+ssh://developer@forge.example:2222/team/workbench.git",
])("executing pin comes from npm metadata for %s", (repository) => {
  const root = fixture(),
    distribution = join(root, "node_modules/@workbench/cli");
  mkdirSync(distribution, { recursive: true });
  writeFileSync(
    join(root, "package-lock.json"),
    JSON.stringify({ packages: { "node_modules/@workbench/cli": { resolved: `${repository}#${pin.revision}` } } }),
  );
  vi.stubEnv("WORKBENCH_EXECUTING_SPEC", `git+https://different.example/workbench.git#${"c".repeat(40)}`);
  expect(executingToolPin(distribution)).toEqual({ repository, revision: pin.revision });
});

test.each([
  ["https://forge.example/team/workbench.git", "npm", "https://forge.example/team/workbench.git"],
  [
    "ssh://developer@forge.example:2222/team/workbench.git",
    "npm",
    "ssh://developer@forge.example:2222/team/workbench.git",
  ],
  ["https://forge.example/team/workbench.git", "package", "https://forge.example/team/workbench.git"],
  [
    "ssh://developer@forge.example:2222/team/workbench.git",
    "package",
    "ssh://developer@forge.example:2222/team/workbench.git",
  ],
  ["https://github.com/example/workbench.git", "npm", "ssh://git@github.com/example/workbench.git"],
])(
  "the acquired launcher recognizes its pinned URL without invoking npm again: %s (%s)",
  (repository, source, resolved) => {
    const root = fixture(),
      acquired = join(root, source === "npm" ? "node_modules/@workbench/cli" : "package"),
      project = join(root, "project"),
      runner = join(root, "run.mjs");
    mkdirSync(join(acquired, "bundle"), { recursive: true });
    mkdirSync(join(project, "workbench"), { recursive: true });
    const specification = toolSpecification({ ...pin, repository });
    if (source === "npm")
      writeFileSync(
        join(root, "package-lock.json"),
        JSON.stringify({
          packages: {
            "node_modules/@workbench/cli": { resolved: toolSpecification({ ...pin, repository: resolved }) },
          },
        }),
      );
    else
      writeFileSync(
        join(acquired, "workbench-source.json"),
        JSON.stringify({ schema_version: 1, repository, revision: pin.revision }),
      );
    writeFileSync(
      join(project, "workbench/config.toml"),
      `[tool]\nrepository="${repository}"\nrevision="${pin.revision}"\n`,
    );
    writeFileSync(
      join(acquired, "bundle/main.cjs"),
      "console.log(JSON.stringify({argv:process.argv.slice(2),spec:process.env.WORKBENCH_EXECUTING_SPEC,chain:process.env.WORKBENCH_LAUNCH_CHAIN}));\n",
    );
    writeFileSync(
      runner,
      `import {createRequire} from 'node:module'; const launcher=createRequire(import.meta.url)(${JSON.stringify(join(distribution, "bundle/launcher.cjs"))}); await launcher.launch(process.argv.slice(2),undefined,${JSON.stringify(acquired)});\n`,
    );
    const result = spawnSync(process.execPath, [runner, "literal argument"], {
      cwd: project,
      env: {
        ...process.env,
        npm_execpath: join(root, "npm-cli.js"),
        WORKBENCH_EXECUTING_SPEC: `git+https://different.example/workbench.git#${"c".repeat(40)}`,
        WORKBENCH_LAUNCH_CHAIN: JSON.stringify([specification]),
      },
      encoding: "utf8",
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      argv: ["literal argument"],
      spec: toolSpecification({ ...pin, repository: resolved }),
    });
  },
);

test("a nonconverging acquisition stops after one handoff and identifies both pins", () => {
  const root = fixture(),
    file = installLauncher(root, { directory: join(root, "bin"), ...pin }),
    npm = join(root, "npm-cli.mjs"),
    acquired = join(root, "wrong-package"),
    attempts = join(root, "attempts");
  mkdirSync(acquired);
  writeFileSync(
    join(acquired, "workbench-source.json"),
    JSON.stringify({ schema_version: 1, ...pin, revision: "b".repeat(40) }),
  );
  writeFileSync(
    npm,
    `import {appendFileSync} from 'node:fs'; import {createRequire} from 'node:module';
appendFileSync(${JSON.stringify(attempts)}, 'attempt\\n');
const launcher=createRequire(import.meta.url)(${JSON.stringify(join(distribution, "bundle/launcher.cjs"))});
try { await launcher.launch(['--help'], ${JSON.stringify(pin)}, ${JSON.stringify(acquired)}); }
catch(error) { console.error(error.message); process.exitCode=1; }\n`,
  );
  const result = spawnSync(process.execPath, [file, "--help"], {
    cwd: root,
    env: { ...process.env, npm_execpath: npm, npm_config_cache: join(root, "empty-cache") },
    encoding: "utf8",
    timeout: 10000,
  });
  expect(result.status, result.stderr).toBe(1);
  expect(readFileSync(attempts, "utf8")).toBe("attempt\n");
  expect(result.stderr).toContain("handoff did not converge");
  expect(result.stderr).toContain(`requested ${toolSpecification(pin)}`);
  expect(result.stderr).toContain(`executing ${toolSpecification({ ...pin, revision: "b".repeat(40) })}`);
});

test("the installed updater runs its own release even inside a project pinned to an older executable", () => {
  const root = fixture(),
    installed = join(root, "installed"),
    project = join(root, "project"),
    runner = join(root, "run.mjs");
  mkdirSync(join(installed, "bundle"), { recursive: true });
  mkdirSync(join(project, "workbench"), { recursive: true });
  writeFileSync(join(installed, "workbench-source.json"), JSON.stringify({ schema_version: 1, ...pin }));
  writeFileSync(join(installed, "bundle/main.cjs"), 'console.log("Installed updater selected");\n');
  writeFileSync(
    join(project, "workbench/config.toml"),
    `[tool]\nrepository="${pin.repository}"\nrevision="${"b".repeat(40)}"\n`,
  );
  writeFileSync(
    runner,
    `const {launch}=require(${JSON.stringify(join(distribution, "bundle/launcher.cjs"))}); launch(['update', '${pin.revision}'], undefined, ${JSON.stringify(installed)});`,
  );
  const result = spawnSync(process.execPath, ["--input-type=commonjs", "-e", readFileSync(runner, "utf8")], {
    cwd: project,
    encoding: "utf8",
    env: { ...process.env, npm_execpath: join(root, "offline-npm.mjs"), npm_config_cache: join(root, "empty-cache") },
  });
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("Installed updater selected");
});

test("packaged identity agrees with npm metadata and overrides inherited dispatch context", () => {
  const root = fixture(),
    acquired = join(root, "node_modules/@workbench/cli");
  mkdirSync(acquired, { recursive: true });
  writeFileSync(join(acquired, "workbench-source.json"), JSON.stringify({ schema_version: 1, ...pin }));
  vi.stubEnv("WORKBENCH_EXECUTING_SPEC", `git+https://different.example/workbench.git#${"c".repeat(40)}`);
  expect(executingToolPin(acquired)).toEqual({ ...pin, repository: `git+${pin.repository}` });
  const lock = join(root, "package-lock.json");
  writeFileSync(
    lock,
    JSON.stringify({ packages: { "node_modules/@workbench/cli": { resolved: toolSpecification(pin) } } }),
  );
  expect(executingToolPin(acquired)).toEqual({ ...pin, repository: `git+${pin.repository}` });
  writeFileSync(
    lock,
    JSON.stringify({
      packages: {
        "node_modules/@workbench/cli": { resolved: toolSpecification({ ...pin, revision: "c".repeat(40) }) },
      },
    }),
  );
  expect(() => executingToolPin(acquired)).toThrow(/source identity conflicts with npm/);
});

test("an invalid packaged repository does not fall back to inherited dispatch context", () => {
  const root = fixture();
  writeFileSync(
    join(root, "workbench-source.json"),
    JSON.stringify({ schema_version: 1, ...pin, repository: "https://token@forge.example/workbench.git" }),
  );
  vi.stubEnv("WORKBENCH_EXECUTING_SPEC", toolSpecification(pin));
  expect(() => executingToolPin(root)).toThrow(/tool/);
});

test.each([[null], [42], [[]], [{}]])("invalid npm metadata supplies no executing pin: %j", (resolved) => {
  const root = fixture(),
    acquired = join(root, "node_modules/@workbench/cli");
  mkdirSync(acquired, { recursive: true });
  writeFileSync(
    join(root, "package-lock.json"),
    JSON.stringify({ packages: { "node_modules/@workbench/cli": { resolved } } }),
  );
  vi.stubEnv("WORKBENCH_EXECUTING_SPEC", "");
  expect(executingToolPin(acquired)).toBeUndefined();
});

test("executing pin validates the inherited source and commit when npm metadata is unavailable", () => {
  const root = fixture();
  vi.stubEnv("WORKBENCH_EXECUTING_SPEC", toolSpecification(pin));
  expect(executingToolPin(root)).toEqual({ ...pin, repository: `git+${pin.repository}` });
  for (const invalid of [
    `${pin.repository}#main`,
    `${pin.repository}#${pin.revision}#extra`,
    `https://token@forge.example/workbench.git#${pin.revision}`,
  ]) {
    vi.stubEnv("WORKBENCH_EXECUTING_SPEC", invalid);
    expect(executingToolPin(root)).toBeUndefined();
  }
});
