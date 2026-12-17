import { packageOutputAsync } from "../artifacts/package-output.js";
import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { readFileTail, hashFile } from "../runtime/file-reads.js";
import { processCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { InheritedWindowsJob } from "../runtime/windows-process.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { managedInputRepository, managedInputSource } from "../execution/environments/managed-inputs.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { type CachePublisher, withCacheWriter } from "../storage/cache-operations.js";
import { userDirectory } from "../storage/storage.js";
import type { OwnedScratch } from "../runtime/owned-scratch.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { cpanInputFiles, parseCpanLock, readCpanInputs, readCpanLock } from "./cpan-lock.mjs";
import { execute, executeOwnedTool, findTool } from "./tool-execution.js";
import { download } from "./tool-downloads.js";
import { extractVerifiedTar } from "./filtered-artifacts.js";
import { artifactLimits } from "./acquisition/artifact-streams.js";
import {
  cpanCatalogChecksums,
  cpanCatalogTrust,
  verifyCpanCatalogDigest,
  withClearSignedCatalogVerifier,
} from "./acquisition/artifact-signatures.js";
import { required } from "../runtime/invariants.js";
import {
  preparedDirectory,
  preparedReceipt,
  preparedTreeReady,
  stagePreparedTree,
  prepareDependencies,
  type Verification,
} from "./prepared-tree.js";

const receipt = ".workbench-cpan";

type CpanLock = ReturnType<typeof readCpanLock>;

async function acquireCpan(
  directory: string,
  distribution: string,
  lock: CpanLock,
  signal: AbortSignal,
  inheritedWindowsJob?: InheritedWindowsJob,
) {
  const managed = managedInputRepository(directory);
  if (managed)
    return new Map(
      Array.from(lock.archives, ([path, asset]) => {
        signal.throwIfAborted();
        const integrity = `sha256-${Buffer.from(asset.sha256, "hex").toString("base64")}`;
        return [path, managedInputSource(managed, asset.url, integrity)];
      }),
    );
  const authors = new Map<string, [string, { sha256: string }][]>();
  for (const [path, asset] of lock.archives) {
    const author = path.slice(0, path.lastIndexOf("/"));
    const archives = authors.get(author);
    if (archives) archives.push([path, asset]);
    else authors.set(author, [[path, asset]]);
  }
  const trust = cpanCatalogTrust(distribution);
  await withClearSignedCatalogVerifier(
    trust.keys,
    trust.signers,
    signal,
    true,
    async (verify) => {
      await mapWork([...authors], { capacity: 4, signal }, async ([author, archives]) => {
        const catalog = await verify({ url: `https://cpan.metacpan.org/authors/id/${author}/CHECKSUMS` });
        const checksums = cpanCatalogChecksums(catalog, author);
        for (const [path, asset] of archives) verifyCpanCatalogDigest(checksums, path, asset.sha256);
      });
    },
    inheritedWindowsJob,
  );
  return new Map(
    await mapWork([...lock.archives], { capacity: 4, signal }, async ([path, asset]) => {
      const started = performance.now();
      const archive = await download(asset, { signal });
      diagnostic(
        LogLevel.Debug,
        DiagnosticOperation.ArtifactConnection,
        DiagnosticOutcome.Completed,
        {
          url: asset.url,
          elapsedMs: Math.round(performance.now() - started),
        },
        undefined,
        "Acquired locked CPAN archive",
      );
      return [path, archive] as const;
    }),
  );
}

export async function acquirePerlInputs(directory: string, distribution: string, signal: AbortSignal) {
  await acquireCpan(directory, distribution, readCpanLock(directory), signal);
}

export function perlAbi(directory: string, env: NodeJS.ProcessEnv) {
  const selected = required(findTool("perl", env, directory), "Perl is unavailable in the selected environment");
  const executable = realpathSync.native(selected);
  const perl = execute(
    executable,
    [
      "-MConfig",
      "-MText::ParseWords",
      "-e",
      [
        'print join("\\n", map { $Config{$_} } qw(version archname cc ccflags ldflags useithreads usemultiplicity)), "\\n";',
        "my @compiler = Text::ParseWords::shellwords($Config{cc});",
        'system { $compiler[0] } @compiler, "--version"; die "Cannot verify the Perl compiler\\n" if $?;',
      ].join(" "),
    ],
    {
      cwd: process.platform === "win32" ? dirname(executable) : directory,
      env: cleanPerlEnvironment(env),
      capture: true,
      timeout: 10_000,
    },
  );
  return createHash("sha256")
    .update(JSON.stringify([process.platform, process.arch, executable, perl]))
    .digest("hex");
}

export function perlCheckInstallation(directory: string, env: NodeJS.ProcessEnv, observedAbi?: string) {
  const inputs = readCpanInputs(directory);
  const abi = observedAbi ?? perlAbi(directory, env);
  if (!/^[a-f0-9]{64}$/.test(abi)) throw new Error("Invalid Perl session ABI");
  const coverage =
    env.WORKBENCH_PERL_COVERAGE === undefined
      ? process.platform === "linux" && process.arch === "x64" && !managedInputRepository(directory)
      : env.WORKBENCH_PERL_COVERAGE === "1";
  const identity = createHash("sha256")
    .update(JSON.stringify([3, abi, coverage, ...cpanInputFiles.map((file) => inputs[file])]))
    .digest("hex");
  return {
    identity,
    inputs,
    coverage,
    // Preparation can run from a different checkout snapshot than the checks that consume it.
    directory: join(userDirectory("cache"), "package-managers", "cpan", identity.slice(0, 24)),
  };
}

export function cleanPerlEnvironment(source: NodeJS.ProcessEnv = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([name]) => !/^PERL(?:5|_|LIB$)/i.test(name)));
}

export function cpanInstallationReady(directory: string, identity: string) {
  return (
    preparedDirectory(join(directory, "local/lib/perl5")) &&
    !!preparedReceipt(join(directory, receipt), join(directory, "local"), identity)
  );
}
export async function verifyCpanInstallation(
  directory: string,
  identity: string,
  level: Verification,
  signal?: AbortSignal,
) {
  return (
    preparedDirectory(join(directory, "local/lib/perl5")) &&
    preparedTreeReady(join(directory, receipt), join(directory, "local"), identity, level, signal)
  );
}

function elapsed(since: number): string {
  return `${((performance.now() - since) / 1_000).toFixed(1)}s`;
}

function stageCpanInputs(
  inputs: ReturnType<typeof readCpanInputs>,
  stage: string,
  lock: CpanLock,
  archives: ReadonlyMap<string, string>,
) {
  const mirror = join(stage, "vendor/cache/authors/id");
  const mirrorArchives = new Map<string, string>();
  for (const [path, source] of archives) {
    const target = join(mirror, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(source, target, constants.COPYFILE_FICLONE);
    if (hashFile(target, artifactLimits.file, "CPAN archive") !== lock.archives.get(path)?.sha256)
      throw new Error(`CPAN archive changed during preparation: ${path}`);
    mirrorArchives.set(path, target);
  }
  for (const file of ["cpanfile", "cpanfile.snapshot"] as const) writeFileSync(join(stage, file), inputs[file]);
  return mirrorArchives;
}

async function buildCpanInstallation(
  distribution: string,
  work: OwnedScratch,
  lock: CpanLock,
  archives: ReadonlyMap<string, string>,
  env: NodeJS.ProcessEnv,
  coverage: boolean,
  signal: AbortSignal,
): Promise<void> {
  const stage = work.directory;
  const run = async (script: string, args: string[]) => {
    const outcome = await runOwnedChild("perl", [join(distribution, "languages", "perl", script), ...args], {
      cwd: stage,
      env,
      signal,
      owner: work.owner,
      stopDescendantsOnExit: true,
    });
    const failure = processFailure(`Perl dependency preparation: ${script}`, outcome);
    if (failure) throw failure;
  };
  const bootstrap = join(stage, "bootstrap");
  env.PERL5LIB = join(bootstrap, "lib/perl5");
  const bootstrapStarted = performance.now();
  console.log("Extracting the verified Carton bootstrap archives");
  const sources: string[] = [];
  for (const [index, path] of lock.bootstrap.entries()) {
    const destination = join(stage, `src-${String(index)}`);
    mkdirSync(destination);
    sources.push(
      await extractVerifiedTar(
        required(archives.get(path), "Missing Carton bootstrap archive"),
        destination,
        { sha256: required(lock.archives.get(path), "Missing Carton bootstrap digest").sha256, strip: 1 },
        ["Makefile.PL"],
        signal,
      ),
    );
  }
  console.log(`Extracted Carton bootstrap archives (${elapsed(bootstrapStarted)}). Building Carton`);
  const buildStarted = performance.now();
  // One owned process runs the ordered MakeMaker builds and all their compiler children.
  const manifest = join(stage, "bootstrap.json");
  writeFileSync(manifest, JSON.stringify(sources));
  await run("bootstrap.pl", [bootstrap, manifest]);
  console.log(`Built Carton (${elapsed(buildStarted)}). Installing the locked Perl dependencies`);
  // Keep both the build tree and installation prefix outside the deep cache transaction path.
  env.PERL_CPANM_HOME = join(stage, "m");
  try {
    await run("deploy.pl", [
      "install",
      "--deployment",
      "--cached",
      "--path",
      join(stage, "local"),
      ...(coverage ? [] : ["--without", "coverage"]),
    ]);
  } catch (error) {
    let tail = "";
    try {
      tail = readFileTail(join(env.PERL_CPANM_HOME, "build.log"), 8192).toString("utf8").trim();
    } catch (logError) {
      if ((logError as NodeJS.ErrnoException).code !== "ENOENT")
        diagnostic(
          LogLevel.Debug,
          DiagnosticOperation.CacheInstall,
          DiagnosticOutcome.Failed,
          { operation: "read Carton log" },
          logError,
        );
    }
    throw new Error(`Carton could not install the locked dependencies${tail ? `:\n${tail}` : ""}`, {
      cause: error,
    });
  }
}

async function publishCpanInstallation(
  directory: string,
  stage: string,
  destination: string,
  installation: ReturnType<typeof perlCheckInstallation>,
  publish: CachePublisher,
  signal: AbortSignal,
): Promise<void> {
  await publish(
    async (payload) => {
      const moveStarted = performance.now();
      const method = await stagePreparedTree(
        join(stage, "local"),
        payload,
        "local",
        receipt,
        installation.identity,
        "cpan",
        signal,
      );
      if (!preparedDirectory(join(payload, "local/lib/perl5")))
        throw new Error("The staged Perl installation lacks local/lib/perl5");
      if (existsSync(destination) && destination !== installation.directory && !existsSync(join(destination, receipt)))
        throw new Error(`${destination}: cannot replace an unrecognized Perl installation`);
      signal.throwIfAborted();
      if (perlCheckInstallation(directory, cleanPerlEnvironment()).identity !== installation.identity)
        throw new Error("Perl interpreter or dependency inputs changed during preparation");
      diagnostic(LogLevel.Debug, DiagnosticOperation.CacheInstall, DiagnosticOutcome.Prepared, {
        cache: "cpan",
        directory: destination,
        method,
        elapsedMs: Math.round(performance.now() - moveStarted),
      });
    },
    { mode: "replace-owned", signal },
  );
}

export async function executePerlCheck(directory: string, distribution: string, command: string[]) {
  const env = cleanPerlEnvironment();
  const [action, ...args] = command;
  const owned = process.platform === "win32" && action === "prepare-owned";
  const preparation = action === "prepare" || owned;
  if (action === "abi" && !args.length) {
    console.log(perlAbi(directory, env));
    return;
  }
  const release = action === "release" || action === "release-verify";
  if (!preparation && !(action === "run" && args.length) && !(release && args.length === 1))
    throw new Error("Expected prepare, run <Perl arguments>, or release or release-verify <script>");
  const scoped = env.WORKBENCH_CHECK_SCOPED === "1";
  const installation = perlCheckInstallation(
    directory,
    env,
    scoped
      ? required(env.WORKBENCH_PERL_ABI, "Missing scoped Perl ABI")
      : preparation
        ? undefined
        : env.WORKBENCH_PERL_ABI,
  );
  const destination = scoped
    ? required(env.WORKBENCH_CHECK_PREPARED_CPAN, "Missing scoped Perl mount")
    : (env.WORKBENCH_CHECK_PREPARED_CPAN ?? installation.directory);
  if (!preparation) {
    if (!cpanInstallationReady(destination, installation.identity))
      throw new Error("Perl dependencies need preparation for this interpreter and lock; run workbench prepare");
    env.PERL5LIB = join(destination, "local/lib/perl5");
    env.PATH = [join(destination, "local/bin"), env.PATH].filter(Boolean).join(delimiter);
    const cancellation = processCancellation();
    try {
      const run = (arguments_: string[]) =>
        executeOwnedTool("perl", arguments_, { cwd: directory, env, inheritInput: true, signal: cancellation.signal });
      if (release) {
        const script = required(args[0], "Missing Perl release script");
        const output = required(
          (action === "release" ? env.WORKBENCH_RELEASE_OUTPUT : env.WORKBENCH_RELEASE_ARTIFACT) ??
            env.WORKBENCH_DIST_DIR,
          "Run the Perl release through a configured Workbench check",
        );
        if (action === "release")
          await packageOutputAsync(directory, output, async (staged) => {
            await run([script, action, staged]);
          });
        else await run([script, action, output]);
      } else await run(args);
    } finally {
      cancellation.close();
    }
    return;
  }
  // Explicit preparation refreshes the locked inputs even when the compiled installation can be reused.
  const acquireInputs = Boolean(env.WORKBENCH_PREPARE_HOST_CACHE);
  if (env.WORKBENCH_CHECK_SCOPED === "1") {
    if (cpanInstallationReady(destination, installation.identity)) return;
    throw new Error("Scoped Perl checks require a prepared dependency installation");
  }
  const cancellation = processCancellation();
  try {
    const { signal } = cancellation;
    if (process.platform === "win32" && !owned) {
      if (
        !acquireInputs &&
        (await withCacheWriter(
          destination,
          () => verifyCpanInstallation(destination, installation.identity, "shape", signal),
          { signal },
        ))
      )
        return;
      // The supervised entry can verify and reuse this exact job for GnuPG.
      const outcome = await runOwnedChild(
        process.execPath,
        [join(distribution, "bin/workbench.mjs"), "perl-check-exec", "--", "prepare-owned"],
        { cwd: directory, env, signal, shareWindowsJob: true, stopDescendantsOnExit: true },
      );
      const failure = processFailure("Windows Perl dependency preparation", outcome);
      if (failure) throw failure;
      return;
    }
    const inherited = owned ? await InheritedWindowsJob.confirm(signal) : undefined;
    await prepareDependencies({
      destination,
      cache: "cpan",
      signal,
      refresh: acquireInputs,
      ready: (level) => verifyCpanInstallation(destination, installation.identity, level, signal),
      acquire: async () => {
        const lock = parseCpanLock(installation.inputs);
        const started = performance.now();
        console.log(`Verifying ${String(lock.archives.size)} locked CPAN archives`);
        const archives = await acquireCpan(directory, distribution, lock, signal, inherited);
        console.log(`Verified locked CPAN archives (${elapsed(started)})`);
        return { lock, archives };
      },
      build: async ({ lock, archives }, work, publish) => {
        const started = performance.now();
        const mirror = stageCpanInputs(installation.inputs, work.directory, lock, archives);
        await buildCpanInstallation(distribution, work, lock, mirror, env, installation.coverage, signal);
        await publishCpanInstallation(directory, work.directory, destination, installation, publish, signal);
        console.log(`Prepared locked Perl dependencies (${elapsed(started)})`);
      },
    });
  } finally {
    cancellation.close();
  }
}
