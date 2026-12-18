import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { assertBuildOutput } from "../artifacts/builds.js";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { managedInputRepository, managedInputSource } from "../execution/environments/managed-inputs.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { required } from "../runtime/invariants.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { createCacheScratch, createOwnedScratch, removeOwnedTree } from "../runtime/owned-scratch.mjs";
import { stageOwnedCacheTree, withCacheWriter } from "../storage/cache-operations.js";
import { cacheScratchRoot, userDirectory } from "../storage/storage.js";
import { cpanCatalogTrust } from "./acquisition/artifact-signatures.js";
import { extractVerifiedTar } from "./filtered-artifacts.js";
import {
  assertRakuIdentity,
  orderRakuDependencies,
  rakuArchiveIntegrity,
  rakuInputFiles,
  readRakuLock,
  readRakuMetadata,
  type RakuArchive,
} from "./raku-lock.mjs";
import { download } from "./tool-downloads.js";
import { execute, executeOwnedTool } from "./tool-execution.js";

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

function rakuArchiveResolver(directory: string, distribution: string, signal: AbortSignal) {
  const managed = managedInputRepository(directory);
  let trust: ReturnType<typeof cpanCatalogTrust> | undefined;
  return (archive: RakuArchive): Promise<string> => {
    signal.throwIfAborted();
    if (managed) return Promise.resolve(managedInputSource(managed, archive.url, rakuArchiveIntegrity(archive)));
    if (!archive.pause) return download(archive, { signal });
    const author = archive.pause.slice(0, archive.pause.lastIndexOf("/"));
    const url = `https://cpan.metacpan.org/authors/id/${author}/CHECKSUMS`;
    trust ??= cpanCatalogTrust(distribution);
    return download(
      {
        ...archive,
        checksums: { format: "cpan", url, subject: archive.pause, signature: { url, ...trust } },
      },
      { signal },
    );
  };
}

export async function acquireRakuInputs(directory: string, distribution: string, signal: AbortSignal): Promise<void> {
  const acquire = rakuArchiveResolver(directory, distribution, signal);
  for (const archive of readRakuLock(directory)) await acquire(archive);
}

export function rakuCheckInstallation(directory: string, env: NodeJS.ProcessEnv) {
  const runtime =
    env.WORKBENCH_RAKU_RUNTIME ??
    execute("raku", ["-e", 'put ($*RAKU.compiler.id, $*RAKU.compiler.version, $*VM.version).join(",")'], {
      cwd: directory,
      env: cleanEnvironment(env),
      capture: true,
      timeout: 10_000,
    }).trim();
  if (!/^[A-Za-z0-9.,_+-]+$/.test(runtime)) throw new Error("Invalid Raku runtime identity");
  const hash = createHash("sha256").update(JSON.stringify([1, process.platform, process.arch, runtime]));
  for (const file of rakuInputFiles) {
    const input = readBoundedFile(join(directory, file), 1024 * 1024, "Raku dependency input");
    hash.update(createHash("sha256").update(input).digest());
  }
  const identity = hash.digest("hex");
  return { identity, runtime, directory: join(userDirectory("cache"), "package-managers", "raku", identity) };
}

export function rakuInstallationReady(directory: string, identity: string): boolean {
  if (!existsSync(join(directory, receipt))) return false;
  return (
    readBoundedFile(join(directory, receipt), 128, "Raku dependency receipt").toString("utf8").trim() === identity &&
    statSync(join(directory, "repository"), { throwIfNoEntry: false })?.isDirectory() === true
  );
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
  config: string,
  repository: string,
  source: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<string> {
  return executeOwnedTool(
    "zef",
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
    { cwd: source, env, signal },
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
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  await withCacheWriter(
    destination,
    async (publish) => {
      const installed = rakuInstallationReady(destination, installation.identity);
      if (installed && !env.WORKBENCH_PREPARE_HOST_CACHE) return;
      const lock = readRakuLock(directory);
      const acquire = rakuArchiveResolver(directory, distribution, signal);
      if (installed) {
        for (const archive of lock) await acquire(archive);
        return;
      }
      const work = createCacheScratch(dirname(destination), "raku", cacheScratchRoot());
      let failure: unknown;
      try {
        const repository = join(work.directory, "repository");
        mkdirSync(repository);
        const config = join(work.directory, "zef.json");
        writeOfflineConfig(config);
        const privateEnv = { ...privateEnvironment(env, work.directory), RAKULIB: `inst#${repository}` };
        const available = [];
        for (const [index, archive] of lock.entries()) {
          const staging = join(work.directory, String(index));
          mkdirSync(staging);
          const file = await acquire(archive);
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
        const probe = (program: string, ...args: string[]) =>
          execute("raku", ["-e", program, ...args], {
            cwd: work.directory,
            env: privateEnv,
            capture: true,
            timeout: 10_000,
          }).trim() === "True";
        const ordered = orderRakuDependencies(
          readRakuMetadata(directory),
          available,
          (actual, constraint) =>
            actual !== "" &&
            (actual === constraint ||
              probe("put Version.new(@*ARGS[0]) ~~ Version.new(@*ARGS[1])", actual, constraint)),
          (name) =>
            !name.includes(":") &&
            probe(
              'my $core = $*REPO.repo-chain.first({ (.?name // "") eq "core" }); ' +
                "put so $core.candidates(CompUnit::DependencySpecification.new(:short-name(@*ARGS[0])))",
              name,
            ),
        );
        for (const { source } of ordered) await installDistribution(config, repository, source, privateEnv, signal);
        // Cached sources and metadata relocate. Precompilation includes the checkout-specific repository chain.
        removeOwnedTree(join(repository, "precomp"));
        await publish(
          async (payload) => {
            await stageOwnedCacheTree(repository, join(payload, "repository"), "raku", signal);
            if (rakuCheckInstallation(directory, process.env).identity !== installation.identity)
              throw new Error("Raku runtime or dependency inputs changed during preparation");
            writeFileSync(join(payload, receipt), installation.identity + "\n");
          },
          { mode: "replace-owned", signal },
        );
      } catch (error) {
        failure = error;
      }
      await settleCleanup([work.release], failure);
    },
    { signal },
  );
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
): Promise<void> {
  const test = action === "test";
  const files = test
    ? rakuFiles(directory, "t", /\.(?:rakutest|t)$/i)
    : [...rakuFiles(directory, "lib", /\.(?:rakumod|pm6)$/i), ...rakuFiles(directory, "bin", /./)];
  if (!files.length) throw new Error(`No Raku ${test ? "tests under t/" : "sources under lib/ or bin/"}`);
  for (const file of files.sort())
    await executeOwnedTool("raku", ["-Ilib", ...(test ? [] : ["-c"]), file], { cwd: directory, env, signal });
}

async function installProject(
  directory: string,
  config: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  requested?: string,
): Promise<void> {
  if (requested) {
    await installDistribution(config, requested, directory, env, signal);
    return;
  }
  const output = join(
    required(env.WORKBENCH_BUILD_DIR, "Run installation through a configured Workbench check"),
    "raku",
  );
  assertBuildOutput(output);
  await withCacheWriter(
    output,
    async (publish) => {
      await publish(
        async (payload) => {
          await installDistribution(config, payload, directory, env, signal);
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
    action === "install"
      ? args.length === 0 || (args.length === 1 && isAbsolute(args[0] ?? ""))
      : action === "exec"
        ? args.length > 0
        : ["prepare", "syntax", "test"].includes(action ?? "") && args.length === 0;
  if (!valid) throw new Error("Expected prepare, syntax, test, install [absolute repository], or exec <command>");
  const cancellation = processCancellation();
  try {
    const installation = rakuCheckInstallation(directory, env);
    const prepared = env.WORKBENCH_CHECK_PREPARED_RAKU ?? installation.directory;
    if (action === "prepare" && env.WORKBENCH_CHECK_SCOPED !== "1") {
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
        await runProjectCheck(action, directory, commandEnv, cancellation.signal);
      else if (action === "exec")
        await executeOwnedTool(required(args[0], "Missing Raku check command"), args.slice(1), {
          cwd: directory,
          env: commandEnv,
          signal: cancellation.signal,
        });
      else {
        const config = join(work.directory, "zef.json");
        writeOfflineConfig(config);
        await installProject(directory, config, commandEnv, cancellation.signal, args[0]);
      }
    } catch (error) {
      commandFailure = error;
    }
    await settleCleanup([work.release], commandFailure);
  } finally {
    cancellation.close();
  }
}
