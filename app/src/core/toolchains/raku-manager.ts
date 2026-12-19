import { errorFrom } from "../runtime/values.mjs";
import { once } from "node:events";
import type { Readable } from "node:stream";
import { cpuBudget, positiveInteger } from "../execution/checks/cpu-budget.mjs";
import { workQueue } from "../execution/checks/work-admission.mjs";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { assertBuildOutput } from "../artifacts/builds.js";
import { combineFailures, settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { checkDocExamples } from "../records/doc-examples.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { required } from "../runtime/invariants.js";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { createOwnedScratch, removeOwnedTree, type OwnedScratch } from "../runtime/owned-scratch.mjs";
import { withCacheWriter } from "../storage/cache-operations.js";
import { userDirectory } from "../storage/storage.js";
import { lockedArchives } from "./locked-archives.js";
import { extractVerifiedTar } from "./filtered-artifacts.js";
import {
  assertRakuIdentity,
  rakuDependencyGraph,
  rakuInputFiles,
  readRakuLock,
  readRakuMetadata,
} from "./raku-lock.mjs";
import { executeOwnedTool, findTool } from "./tool-execution.js";
import {
  preparedReceipt,
  preparedTreeReady,
  stagePreparedTree,
  prepareDependencies,
  type Verification,
} from "./prepared-tree.js";

const receipt = ".workbench-raku";

function cleanEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(source).filter(
      ([name]) => !/^(?:RAKU|PERL6|NQP|MVM_|ZEF_|HOME$|USERPROFILE$|TMP(?:DIR)?$|TEMP$)/i.test(name),
    ),
  );
}

function privateEnvironment(env: NodeJS.ProcessEnv, directory: string): NodeJS.ProcessEnv {
  return { ...env, HOME: directory, USERPROFILE: directory, TMPDIR: directory, TMP: directory, TEMP: directory };
}

export async function acquireRakuInputs(directory: string, distribution: string, signal: AbortSignal): Promise<void> {
  await lockedArchives(directory, distribution, readRakuLock(directory), signal);
}

function rakuTool(command: string, directory: string, env: NodeJS.ProcessEnv): string {
  return required(
    findTool(command, env, directory),
    `Required Raku tool '${command}' is unavailable in the selected environment`,
  );
}

function rakuToolIdentity(selected: string, nativeRoot?: string): string {
  const executable = realpathSync.native(selected);
  const managed = /^\/(?:nix|gnu)\/store\/[^/]+/.exec(executable);
  if (managed) return managed[0];
  if (nativeRoot) {
    const root = realpathSync.native(nativeRoot);
    const within = relative(root, executable);
    if (within && !isAbsolute(within) && within !== ".." && !within.startsWith(`..${sep}`)) {
      const digest = readBoundedFile(join(root, ".workbench-artifact"), 128, "Rakudo installation receipt")
        .toString("utf8")
        .trim();
      if (/^[a-f0-9]{64}$/.test(digest)) return `${digest}/${within.split(sep).join("/")}`;
    }
  }
  return hashFile(executable, 128 * 1024 ** 2, "Raku tool executable");
}

// Producers observe the selected executables. Only a scoped consumer can
// substitute the runtime measured by the owner of its read-only mount.
export function rakuCheckInstallation(directory: string, env: NodeJS.ProcessEnv, observedRuntime?: string) {
  const runtime =
    observedRuntime ??
    createHash("sha256")
      .update(
        JSON.stringify(
          ["raku", "zef"].map((command) =>
            rakuToolIdentity(rakuTool(command, directory, env), env.WORKBENCH_RAKU_NATIVE_ROOT),
          ),
        ),
      )
      .digest("hex");
  if (!/^[a-f0-9]{64}$/.test(runtime)) throw new Error("Invalid Raku toolchain identity");
  const hash = createHash("sha256").update(JSON.stringify([3, process.platform, process.arch, runtime]));
  for (const file of rakuInputFiles) {
    const input = readBoundedFile(join(directory, file), 1024 * 1024, "Raku dependency input");
    hash.update(createHash("sha256").update(input).digest());
  }
  const identity = hash.digest("hex");
  return { identity, runtime, directory: join(userDirectory("cache"), "package-managers", "raku", identity) };
}

export function rakuInstallationReady(directory: string, identity: string) {
  return !!preparedReceipt(join(directory, receipt), join(directory, "repository"), identity);
}

export function verifyRakuInstallation(directory: string, identity: string, level: Verification, signal?: AbortSignal) {
  return preparedTreeReady(join(directory, receipt), join(directory, "repository"), identity, level, signal);
}

// Only the local path service participates. Zef still runs a distribution's normal builder and tests.
function writeOfflineConfig(path: string): void {
  const local = [{ "short-name": "path", module: "Zef::Service::FetchPath" }];
  writeFileSync(
    path,
    JSON.stringify({
      ConfigVersion: "1",
      StoreDir: "$*HOME/.zef/store",
      TempDir: "$*TMPDIR/.zef.{time}.{$*PID}",
      DefaultCUR: ["auto"],
      License: { whitelist: "*", blacklist: [] },
      Repository: [],
      Report: [],
      Fetch: local,
      Extract: local,
      Build: [
        { "short-name": "default-builder", module: "Zef::Service::Shell::DistributionBuilder" },
        { "short-name": "legacy-builder", module: "Zef::Service::Shell::LegacyBuild" },
      ],
      Test: [{ "short-name": "raku-test", module: "Zef::Service::Shell::Test" }],
      Install: [{ "short-name": "install-raku-dist", module: "Zef::Service::InstallRakuDistribution" }],
    }),
  );
}

function installDistribution(
  zef: string,
  config: string,
  repository: string,
  source: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  work: OwnedScratch,
): Promise<string> {
  return executeOwnedTool(
    zef,
    [
      `--config-path=${config}`,
      "install",
      `--install-to=inst#${repository}`,
      "--/update",
      "--/depends",
      "--/build-depends",
      "--/test-depends",
      ".",
    ],
    { cwd: source, env, signal, owner: work.owner },
  );
}

async function prepareRaku(
  directory: string,
  distribution: string,
  installation: ReturnType<typeof rakuCheckInstallation>,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<void> {
  const destination = installation.directory;
  await prepareDependencies({
    destination,
    cache: "raku",
    signal,
    refresh: !!env.WORKBENCH_PREPARE_HOST_CACHE,
    ready: (level) => verifyRakuInstallation(destination, installation.identity, level, signal),
    acquire: async () => {
      const lock = readRakuLock(directory);
      return { lock, archives: await lockedArchives(directory, distribution, lock, signal) };
    },
    build: async ({ lock, archives }, work, publish) => {
      const repository = join(work.directory, "repository");
      mkdirSync(repository);
      const config = join(work.directory, "zef.json");
      writeOfflineConfig(config);
      const privateEnv = { ...privateEnvironment(env, work.directory), RAKULIB: `inst#${repository}` };
      const available = [];
      for (const [index, archive] of lock.entries()) {
        const staging = join(work.directory, String(index));
        mkdirSync(staging);
        const file = required(archives[index], "Missing acquired Raku archive");
        const source = await extractVerifiedTar(
          file,
          staging,
          { sha256: archive.sha256, strip: 1 },
          ["META6.json"],
          signal,
        );
        const metadata = readRakuMetadata(source);
        assertRakuIdentity(archive, metadata);
        available.push({ ...metadata, source });
      }
      const metadata = readRakuMetadata(directory);
      const { probes, order } = rakuDependencyGraph(metadata, available);
      const answers = new Map<string, boolean>();
      if (probes.size) {
        const input = Array.from(probes.values(), (fields) =>
          fields.map((field) => Buffer.from(field).toString("hex")).join("|"),
        ).join("\n");
        const output = await executeOwnedTool(
          rakuTool("raku", directory, env),
          [
            "-e",
            [
              'my $core = $*REPO.repo-chain.first({ (.?name // "") eq "core" });',
              "for $*IN.lines -> $line {",
              'my ($kind, $value, $constraint) = $line.split("|").map({ Buf.new(.comb(2).map({ .parse-base(16) })).decode });',
              'put $kind eq "version" ?? (Version.new($value) ~~ Version.new($constraint)) !!',
              "so $core.candidates(CompUnit::DependencySpecification.new(:short-name($value)));",
              "}",
            ].join(" "),
          ],
          {
            cwd: work.directory,
            env: privateEnv,
            signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
            owner: work.owner,
            input,
            captureLimit: 1024 * 1024,
          },
        );
        const values = output.trim().split(/\r?\n/);
        if (values.length !== probes.size || values.some((value) => value !== "True" && value !== "False"))
          throw new Error("Rakudo returned invalid dependency probe results");
        [...probes.keys()].forEach((key, index) => {
          answers.set(key, values[index] === "True");
        });
      }
      const ordered = order(
        (actual, constraint) =>
          actual !== "" &&
          (actual === constraint || answers.get(JSON.stringify(["version", actual, constraint])) === true),
        (name) => answers.get(JSON.stringify(["core", name, ""])) === true,
      );
      const zef = rakuTool("zef", directory, env);
      for (const { source } of ordered)
        await installDistribution(zef, config, repository, source, privateEnv, signal, work);
      // Cached sources and metadata relocate. Precompilation includes the checkout-specific repository chain.
      removeOwnedTree(join(repository, "precomp"));
      await publish(
        async (payload) => {
          await stagePreparedTree(repository, payload, "repository", receipt, installation.identity, "raku", signal);
          if (rakuCheckInstallation(directory, env).identity !== installation.identity)
            throw new Error("Raku runtime or dependency inputs changed during preparation");
        },
        { mode: "replace-owned", signal },
      );
    },
  });
}

function rakuFiles(directory: string, base: string, include: RegExp): string[] {
  if (!existsSync(join(directory, base))) return [];
  return readdirSync(join(directory, base), { withFileTypes: true }).flatMap((entry) => {
    const path = join(base, entry.name);
    if (entry.name.startsWith(".")) return [];
    if (entry.isDirectory()) return rakuFiles(directory, path, include);
    return entry.isFile() && include.test(entry.name) ? [path] : [];
  });
}

async function runProjectCheck(
  action: string,
  directory: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  work: OwnedScratch,
): Promise<void> {
  const test = action === "test";
  const files = test
    ? rakuFiles(directory, "t", /\.(?:rakutest|t)$/i)
    : [...rakuFiles(directory, "lib", /\.(?:rakumod|pm6)$/i), ...rakuFiles(directory, "bin", /./)];
  if (!files.length) throw new Error(`No Raku ${test ? "tests under t/" : "sources under lib/ or bin/"}`);
  const executable = rakuTool("raku", directory, env);
  const limit = positiveInteger(env.WORKBENCH_CHECK_MAX_WORKERS ?? cpuBudget(env), "Raku worker ceiling");
  const capacity = Math.min(files.length, limit, cpuBudget(env));
  await workQueue(files.sort(), { capacity, signal }, async (file) => {
    const options = { cwd: directory, env, signal, owner: work.owner };
    if (!test) {
      await executeOwnedTool(executable, ["-Ilib", "-c", file], options);
      return;
    }
    let transcript: Promise<{ error?: unknown }> | undefined;
    let processFailure: { error: unknown } | undefined;
    try {
      await executeOwnedTool(executable, ["-Ilib", file], {
        ...options,
        output(stdout, stderr) {
          stderr.pipe(process.stderr, { end: false });
          transcript = streamTap(stdout, file, capacity > 1, signal).then(
            () => ({}),
            (error: unknown) => ({ error }),
          );
        },
      });
    } catch (error) {
      processFailure = { error };
    }
    const result = await transcript;
    if (processFailure) {
      if (result?.error !== undefined)
        throw combineFailures(processFailure.error, result.error, "Raku execution and TAP verification failed");
      throw errorFrom(processFailure.error);
    }
    if (result?.error !== undefined) throw errorFrom(result.error);
  });
}

async function streamTap(stream: Readable, file: string, prefix: boolean, signal: AbortSignal) {
  const tap = tapResult(file);
  const write = async (text: string) => {
    if (!process.stdout.write(text)) await once(process.stdout, "drain", { signal });
  };
  let remainder = "";
  stream.setEncoding("utf8");
  for await (const chunk of stream as AsyncIterable<string>) {
    const lines = (remainder + chunk).split("\n");
    remainder = lines.pop() ?? "";
    if (remainder.length > 1024 * 1024) throw new Error(file + ": TAP line exceeds 1 MiB");
    for (const line of lines) tap.line(line.replace(/\r$/, ""));
    await write(prefix ? lines.map((line) => file + ": " + line + "\n").join("") : chunk);
  }
  if (remainder) {
    tap.line(remainder);
    if (prefix) await write(file + ": " + remainder + "\n");
  }
  tap.finish();
}

// Rakudo reports nested subtests through a parent assertion. Only the outer
// plan owns the count. Retain the first protocol error while draining output.
function tapResult(file: string) {
  let plan: number | undefined;
  let count = 0;
  let problem: string | undefined;
  return {
    line(line: string) {
      if (problem) return;
      if (/^\s*Bail out!/i.test(line)) {
        problem = "TAP bailout";
        return;
      }
      const match = /^1\.\.(\d+)\s*(?:#.*)?$/.exec(line);
      if (match) {
        if (plan !== undefined) problem = "Duplicate TAP plan";
        plan = Number(match[1]);
        if (plan === 0 && !/#\s*skip\b/i.test(line)) problem ??= "Empty TAP plan";
        return;
      }
      const assertion = /^(not )?ok\b(?:\s+(\d+)\b)?/.exec(line);
      if (!assertion) return;
      count++;
      if (assertion[2] && Number(assertion[2]) !== count) problem = "Out-of-order TAP result";
      if (assertion[1] && !/#\s*TODO\b/i.test(line)) problem ??= "Failed TAP assertion " + String(count);
    },
    finish() {
      if (problem) throw new Error(file + ": " + problem);
      if (plan === undefined || plan !== count) throw new Error(file + ": Missing or incomplete TAP plan");
    },
  };
}

export function requirePassingTap(text: string, file: string) {
  const tap = tapResult(file);
  for (const line of text.split(/\r?\n/)) tap.line(line);
  tap.finish();
}

async function installProject(
  directory: string,
  config: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  product: boolean,
  work: OwnedScratch,
): Promise<void> {
  const output = product
    ? ownedPath(directory, "dist/raku/repository")
    : join(required(env.WORKBENCH_BUILD_DIR, "Run installation through a configured Workbench check"), "raku");
  if (!product) assertBuildOutput(output);
  await withCacheWriter(
    output,
    async (publish) => {
      await publish(
        async (payload) => {
          await installDistribution(rakuTool("zef", directory, env), config, payload, directory, env, signal, work);
          removeOwnedTree(join(payload, "precomp"));
        },
        { mode: "replace-owned", externalWriters: true },
      );
    },
    { signal },
  );
}

export async function executeRakuCheck(directory: string, distribution: string, [action, ...args]: string[]) {
  const env = cleanEnvironment(process.env);
  const valid =
    (args.length === 0 && ["prepare", "syntax", "test"].includes(action ?? "")) ||
    (action === "install" && (args.length === 0 || (args.length === 1 && args[0] === "--product"))) ||
    (action === "docs" && args.length === 1) ||
    (action === "exec" && args.length > 0);
  if (!valid) throw new Error("Expected prepare, syntax, test, docs <file>, install [--product], or exec <command>");
  const cancellation = processCancellation();
  try {
    const scoped = env.WORKBENCH_CHECK_SCOPED === "1";
    const installation = rakuCheckInstallation(
      directory,
      env,
      scoped ? required(env.WORKBENCH_RAKU_RUNTIME, "Missing scoped Raku runtime") : undefined,
    );
    const prepared = scoped
      ? required(env.WORKBENCH_CHECK_PREPARED_RAKU, "Missing scoped Raku mount")
      : installation.directory;
    if (action === "prepare" && !scoped) {
      await prepareRaku(directory, distribution, installation, env, cancellation.signal);
      return;
    }
    if (!rakuInstallationReady(prepared, installation.identity))
      throw new Error("Raku dependencies need preparation for this runtime and lock; run workbench prepare");
    if (action === "prepare") return;
    const work = createOwnedScratch(tmpdir(), "raku");
    let commandFailure: unknown;
    try {
      const commandEnv = {
        ...privateEnvironment(env, work.directory),
        // Rakudo otherwise opens precompilation locks next to source files, even in a read-only checkout.
        RAKUDO_NO_PRECOMPILATION: "1",
        RAKULIB: `inst#${join(prepared, "repository")}`,
        WORKBENCH_CHECK_PREPARED_RAKU: prepared,
        WORKBENCH_RAKU_RUNTIME: installation.runtime,
      };
      if (action === "syntax" || action === "test")
        await runProjectCheck(action, directory, commandEnv, cancellation.signal, work);
      else if (action === "docs")
        await checkDocExamples(ownedPath(directory, required(args[0], "Missing Raku documentation file")), {
          env: commandEnv,
          signal: cancellation.signal,
          owner: work.owner,
        });
      else if (action === "exec")
        await executeOwnedTool(required(args[0], "Missing Raku check command"), args.slice(1), {
          cwd: directory,
          env: commandEnv,
          signal: cancellation.signal,
          owner: work.owner,
        });
      else {
        const config = join(work.directory, "zef.json");
        writeOfflineConfig(config);
        await installProject(directory, config, commandEnv, cancellation.signal, args[0] === "--product", work);
      }
    } catch (error) {
      commandFailure = error;
    }
    await settleCleanup([work.release], commandFailure);
  } finally {
    cancellation.close();
  }
}
