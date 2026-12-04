import { consumerHelpers } from "../../../src/core/distribution/tooling-artifacts.mts";
import { verificationCharterPath } from "../../../src/core/distribution/verification-resources.js";
import assert from "node:assert/strict";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parse } from "smol-toml";
import { editToml } from "../../../src/core/configuration/toml-edit.js";
import { readExecutableIdentity } from "../../../src/core/distribution/executable-identity.js";
import { toolPin, toolPinIdentity, toolSpecification } from "../../../src/core/toolchains/tool-pin.js";
import { required } from "../../../src/core/runtime/invariants.js";
import type { ConsumerScenarios } from "./consumer-integration-scenarios.js";
import { distributionSourceFile } from "../../../src/core/distribution/distribution-identity.js";
import type { VerifiedWorkbenchPackage } from "../../../src/core/artifacts/package-verify.js";
import {
  consumerCommandDiagnostics,
  type ConsumerCommands,
  type ConsumerInvocation,
} from "./consumer-integration-runner.js";
import { windowsBatchArgument } from "../../../src/core/runtime/windows-batch.js";
import { npmCommand } from "../../../src/core/toolchains/npm-command.js";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mjs";

/** Exercise the executable selected by PATH, including npm's native Windows command shim. */
export function consumerPathCommand(
  args: string[],
  environment: NodeJS.ProcessEnv,
  platform = process.platform,
): string[] | ConsumerInvocation {
  return platform === "win32"
    ? {
        command: [
          environment.ComSpec ?? environment.COMSPEC ?? "cmd.exe",
          "/d",
          "/s",
          "/c",
          `workbench.cmd ${args.map(windowsBatchArgument).join(" ")}`,
        ],
        windowsVerbatimArguments: true,
      }
    : ["workbench", ...args];
}

/** These are disposable homes: launcher/completion installation must never reach the developer's settings. */
export function consumerInstallationEnvironment(root: string, base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = join(root, "home");
  mkdirSync(home, { recursive: true });
  const userconfig = join(root, "npm-user.conf"),
    globalconfig = join(root, "npm-global.conf");
  writeFileSync(userconfig, "");
  writeFileSync(globalconfig, "");
  return {
    ...base,
    HOME: home,
    USERPROFILE: home,
    LOCALAPPDATA: join(home, "AppData/Local"),
    APPDATA: join(home, "AppData/Roaming"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_DATA_HOME: join(home, ".local/share"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_STATE_HOME: join(home, ".local/state"),
    WORKBENCH_CONFIG_HOME: join(root, "config"),
    WORKBENCH_DATA_HOME: join(root, "data"),
    WORKBENCH_CACHE_HOME: join(root, "cache"),
    WORKBENCH_STATE_HOME: join(root, "state"),
    npm_config_cache: join(root, "npm-cache"),
    npm_config_userconfig: userconfig,
    npm_config_globalconfig: globalconfig,
    npm_config_audit: "false",
    npm_config_fund: "false",
    npm_config_update_notifier: "false",
    npm_config_ignore_scripts: "true",
  };
}

/** Real npm/Git acquisition stays local; the same archive supplies every installation scenario. */
export async function exerciseConsumerInstallations(
  installed: VerifiedWorkbenchPackage,
  base: NodeJS.ProcessEnv,
  commands: ConsumerCommands,
  scenarios: ConsumerScenarios,
): Promise<void> {
  const root = join(installed.temporary, "installation space 雪");
  mkdirSync(root, { recursive: true });
  const env = consumerInstallationEnvironment(root, base);
  const guard = join(root, "deny-network.cjs");
  writeFileSync(
    guard,
    "require('node:net').Socket.prototype.connect = function () { throw new Error('Installation fixture attempted external network access'); };\n",
  );
  env.NODE_OPTIONS = `--require ${JSON.stringify(guard)}`;
  const npm = npmCommand({ sdkOnly: true });
  const run = (name: string, args: string[], cwd: string, environment = env) =>
    commands.run(name, consumerPathCommand(args, environment), cwd, environment);
  const query = (name: string, args: string[], cwd: string, environment = env) =>
    commands.capture(name, consumerPathCommand(args, environment), cwd, environment);
  const git = (name: string, args: string[], cwd: string, environment = env) =>
    commands.capture(name, ["git", ...args], cwd, environment);
  const prefixBin = process.platform === "win32" ? installed.prefix : join(installed.prefix, "bin");
  await scenarios.run("installation-helper-api", async () => {
    for (const [source, names] of Object.entries(consumerHelpers)) {
      const path = source.replace(/\.mts$/, ".mjs");
      const api = (await import(pathToFileURL(join(installed.directory, path)).href)) as Record<string, unknown>;
      for (const name of names) assert.equal(typeof api[name], "function", path + " must export " + name);
    }
    const { cpuBudget } = (await import(
      pathToFileURL(join(installed.directory, "scripts/cpu-budget.mjs")).href
    )) as typeof import("../../../../scripts/cpu-budget.mjs");
    assert.equal(cpuBudget({ WORKBENCH_CPU_BUDGET: "1", WORKBENCH_CPUS: "4" }), 1);
    assert.equal(cpuBudget({ WORKBENCH_CPUS: "1" }), 1);
  });

  const charter = verificationCharterPath(installed.directory);
  const task = async (name: string, project: string, environment: NodeJS.ProcessEnv) => {
    const titles = [
      `${name} preserves spaces and Unicode 雪`,
      `${name} literal "quotes" & | < > ^ %WORKBENCH_FIXTURE_EXPANSION% ! (group) \\`,
    ];
    const nested = join(project, "nested directory 雪");
    mkdirSync(nested, { recursive: true });
    const tasks = join(project, "workbench/tasks");
    for (const [index, title] of titles.entries()) {
      await run(`${name}-task-${String(index)}`, ["record", "add", "task", title], nested, {
        ...environment,
        WORKBENCH_FIXTURE_EXPANSION: "must-remain-literal",
      });
      assert.ok(
        readdirSync(tasks).some(
          (file) => file.endsWith(".md") && readFileSync(join(tasks, file), "utf8").includes(title),
        ),
        "The PATH-selected command must write the requested task into the consuming project",
      );
    }
    await run(`${name}-sync`, ["sync"], nested, environment);
    await run(`${name}-validate`, ["validate"], nested, environment);
  };
  const project = async (name: string, environment: NodeJS.ProcessEnv) => {
    const path = join(root, name);
    await run(`${name}-init`, ["init", path, "--records-only", "--no-workbench-collection"], root, environment);
    cpSync(charter, join(path, "workbench/CHARTER.md"));
    await task(name, path, environment);
    return path;
  };
  await scenarios.run("installation-system-prefix", async () => {
    const environment = { ...env, PATH: [prefixBin, env.PATH].join(delimiter) };
    await project("system-prefix", environment);
  });

  const source = join(root, "source"),
    releases = join(root, "releases"),
    repository = "https://workbench-installation.invalid/workbench.git";
  const userBin =
    process.platform === "win32" ? join(env.LOCALAPPDATA ?? "", "workbench/bin") : join(env.HOME ?? "", ".local/bin");
  const userEnv: NodeJS.ProcessEnv = {
    ...env,
    PATH: [userBin, ...(env.PATH ?? "").split(delimiter).filter((path) => resolve(path) !== resolve(prefixBin))].join(
      delimiter,
    ),
  };
  const selected = async (name: string, cwd: string, environment: NodeJS.ProcessEnv, revision: string) => {
    const identity = readExecutableIdentity(JSON.parse(await query(name, ["executable", "--json"], cwd, environment)));
    assert.equal(
      toolSpecification({ repository: identity.repository, revision: identity.revision }),
      toolSpecification({ repository, revision }),
    );
    return identity.directory;
  };
  const fixture = await scenarios.run("installation-user-launcher", async () => {
    cpSync(installed.directory, source, { recursive: true });
    // Keep the packaged manifest for the offline launcher fixture. Source setup tests the development graph separately.
    // A local Git fixture has its own immutable identity, independent of the release candidate's provenance.
    rmSync(join(source, distributionSourceFile), { force: true });
    await git("install-git-init", ["init", "--quiet"], source);
    const original = readFileSync(join(source, "README.md"), "utf8");
    const revisions: string[] = [];
    for (const marker of ["installation-revision-A", "installation-revision-B"]) {
      writeFileSync(join(source, "README.md"), `${original}\n${marker}\n`);
      if (marker.endsWith("-B")) {
        for (const name of ["pre-push", "commit-msg"]) {
          const path = join(source, ".githooks", name);
          writeFileSync(path, readFileSync(path, "utf8") + "\n# Updated release hook\n");
        }
      }
      await git(`install-${marker}-stage`, ["add", "."], source);
      await git(`install-${marker}-commit`, ["commit", "--quiet", "-m", marker], source);
      const revision = (await git(`install-${marker}-revision`, ["rev-parse", "HEAD"], source)).trim();
      revisions.push(revision);
    }
    const first = required(revisions[0], "First fixture revision"),
      second = required(revisions[1], "Second fixture revision");
    const count = Number(userEnv.GIT_CONFIG_COUNT ?? "0");
    Object.assign(userEnv, {
      GIT_CONFIG_COUNT: String(count + 2),
      [`GIT_CONFIG_KEY_${String(count)}`]: `url.${pathToFileURL(source).href}.insteadOf`,
      [`GIT_CONFIG_VALUE_${String(count)}`]: repository,
      [`GIT_CONFIG_KEY_${String(count + 1)}`]: "protocol.file.allow",
      [`GIT_CONFIG_VALUE_${String(count + 1)}`]: "always",
    });
    await commands.run(
      "install-cold-npm-exec",
      [
        npm.command,
        ...npm.prefix,
        "exec",
        "--yes",
        `--package=git+${repository}#${first}`,
        "--",
        "workbench",
        "install",
        "--user",
      ],
      root,
      { ...userEnv, npm_config_ignore_scripts: undefined, npm_config_fetch_retries: "0" },
    );
    assert.ok(
      existsSync(join(userBin, process.platform === "win32" ? "workbench.cmd" : "workbench")),
      "Installation must create the native user command",
    );
    mkdirSync(releases);
    // The publisher runs on the host, with a private keyring. The consumer uses its own simulated OS profile.
    const signing = publisherSigningFixture(releases);
    try {
      const config = required(userEnv.WORKBENCH_CONFIG_HOME, "Missing fixture config");
      mkdirSync(config, { recursive: true });
      cpSync(join(releases, "workbench/publisher.asc"), join(config, "publisher.asc"));
      const policy = readFileSync(join(releases, "workbench/artifact-signing.toml"), "utf8").replace(
        "workbench/publisher.asc",
        "publisher.asc",
      );
      const repositoryKey = toolPinIdentity(toolPin({ repository, revision: first })).split("#")[0];
      writeFileSync(join(config, "publishers.toml"), `[publishers.${JSON.stringify(repositoryKey)}]\n${policy}`);
      for (const revision of revisions) {
        const archive = join(releases, `${revision}.tar.gz`);
        const sourceIdentity = join(releases, distributionSourceFile);
        writeFileSync(sourceIdentity, JSON.stringify({ schema_version: 1, ...toolPin({ repository, revision }) }));
        await git(
          `install-archive-${revision.slice(0, 8)}`,
          [
            "archive",
            "--format=tar.gz",
            "--prefix=release/",
            `--output=${archive}`,
            `--add-file=${sourceIdentity}`,
            revision,
          ],
          source,
        );
        signing.sign(archive, archive + ".sig");
        await run(
          `install-verified-${revision.slice(0, 8)}`,
          ["install", "--pin", "--revision", revision, "--archive", archive],
          root,
          userEnv,
        );
      }
    } finally {
      signing.finish();
    }
    await selected("install-user-default", root, userEnv, first);
    const consumer = await project("user-launcher", userEnv);
    return { first, second, consumer };
  });
  await scenarios.run(
    "installation-project-pin-and-offline-cache",
    async () => {
      const { first, second, consumer } = required(fixture, "Successful user launcher prerequisite");
      const config = join(consumer, "workbench/config.toml");
      const pin = (revision: string) => {
        const contents = readFileSync(config, "utf8"),
          values = parse(contents);
        values.tool = { repository, revision };
        writeFileSync(config, editToml(contents, values));
      };
      pin(first);
      await run("install-project-hooks", ["init", "--adopt", "--hooks"], consumer, userEnv);
      const custom = join(consumer, ".githooks/commit-msg");
      const customHook = readFileSync(custom, "utf8") + "\n# Local hook policy\n";
      writeFileSync(custom, customHook);
      const linked = join(consumer, ".githooks/post-commit");
      if (process.platform !== "win32") {
        renameSync(linked, linked + ".local");
        symlinkSync("post-commit.local", linked);
      }
      await git("install-stage-hooks", ["add", "--all"], consumer, userEnv);
      await git(
        "install-commit-hooks",
        ["-c", "core.hooksPath=no-hooks", "commit", "-qm", "Project hooks"],
        consumer,
        userEnv,
      );
      const upgrade = await run("install-update-hooks", ["update", second], consumer, userEnv);
      assert.match(consumerCommandDiagnostics(upgrade).stderr, /Local hook policy/);
      assert.match(readFileSync(join(consumer, ".githooks/pre-push"), "utf8"), /Updated release hook/);
      assert.equal(readFileSync(custom, "utf8"), customHook);
      if (process.platform !== "win32") assert.equal(readlinkSync(linked), "post-commit.local");
      assert.equal(await git("install-unstaged-hooks", ["diff", "--cached", "--name-only"], consumer, userEnv), "");
      const acquired = await selected("install-project-revision-B", consumer, userEnv, second);
      await task("project-pin", consumer, userEnv);
      await selected("install-default-still-A", root, userEnv, first);
      renameSync(source, join(root, "unavailable-source"));
      const offline = { ...userEnv, npm_config_offline: "true", WORKBENCH_OFFLINE: "1" };
      assert.equal(
        await selected("install-offline-project-B", join(consumer, "nested directory 雪"), offline, second),
        acquired,
        "Offline dispatch must reuse the installed revision",
      );
      await selected("install-offline-default-A", root, offline, first);
      const tasks = join(consumer, "workbench/tasks"),
        before = readdirSync(tasks).sort();
      pin("f".repeat(40));
      const rejected = await commands.run(
        "install-missing-revision-rejected",
        consumerPathCommand(["record", "add", "task", "Must not be created"], offline),
        consumer,
        offline,
        true,
      );
      const diagnostic = consumerCommandDiagnostics(rejected).stderr;
      assert.ok(
        diagnostic.includes(repository) && diagnostic.includes("f".repeat(40)),
        "Rejection must identify the unavailable exact repository and revision",
      );
      assert.deepEqual(readdirSync(tasks).sort(), before, "An unavailable pin must not execute another revision");
      pin(second);
    },
    ["installation-user-launcher"],
  );
}
