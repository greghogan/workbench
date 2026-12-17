import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { readBoundedFile, hashFile } from "../runtime/file-reads.js";
import { processCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { managedInputRepository, managedInputSource } from "../execution/environments/managed-inputs.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { recoverCacheDestination, stageOwnedCacheTree, withCacheInstallation } from "../storage/cache-operations.js";
import { recoverCacheMetadataLock, withCacheLock } from "../storage/cache-lock.js";
import { cacheScratchRoot, userDirectory } from "../storage/storage.js";
import { createOwnedScratch, shortWindowsScratchParent, type OwnedScratch } from "../runtime/owned-scratch.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { cpanFile, cpanInputFiles, readCpanLock } from "./cpan-lock.mjs";
import { execute } from "./tool-execution.js";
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

const receipt = ".workbench-cpan";

type CpanLock = ReturnType<typeof readCpanLock>;

async function acquireCpan(
  directory: string,
  distribution: string,
  lock: CpanLock,
  signal: AbortSignal,
  inheritedWindowsJob = false,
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
  const proofs = new Map<string, Promise<ReadonlyMap<string, string>>>();
  const trust = cpanCatalogTrust(distribution);
  const verified = await withClearSignedCatalogVerifier(
    trust.keys,
    trust.signers,
    signal,
    true,
    (verify) =>
      mapWork([...lock.archives], { capacity: 4, signal }, async ([path, asset]) => {
        const author = path.slice(0, path.lastIndexOf("/"));
        let checksums = proofs.get(author);
        if (!checksums) {
          checksums = verify({ url: `https://cpan.metacpan.org/authors/id/${author}/CHECKSUMS` }).then((catalog) =>
            cpanCatalogChecksums(catalog, author),
          );
          proofs.set(author, checksums);
        }
        verifyCpanCatalogDigest(await checksums, path, asset.sha256);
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
    inheritedWindowsJob,
  );
  return new Map(verified);
}

export async function acquirePerlInputs(directory: string, distribution: string, signal: AbortSignal) {
  await acquireCpan(directory, distribution, readCpanLock(directory), signal);
}

export function perlAbi(directory: string, env: NodeJS.ProcessEnv) {
  const perl = execute(
    "perl",
    [
      "-MConfig",
      "-MCwd",
      "-MText::ParseWords",
      "-e",
      [
        'print join("\\n", Cwd::abs_path($^X), map { $Config{$_} } qw(version archname cc ccflags ldflags useithreads usemultiplicity)), "\\n";',
        "my @compiler = Text::ParseWords::shellwords($Config{cc});",
        'system { $compiler[0] } @compiler, "--version"; die "Cannot verify the Perl compiler\\n" if $?;',
      ].join(" "),
    ],
    { cwd: directory, env: cleanPerlEnvironment(env), capture: true, timeout: 10_000 },
  );
  return createHash("sha256")
    .update(JSON.stringify([process.platform, process.arch, perl]))
    .digest("hex");
}

export function perlCheckInstallation(directory: string, env: NodeJS.ProcessEnv) {
  const abi = env.WORKBENCH_PERL_ABI ?? perlAbi(directory, env);
  if (!/^[a-f0-9]{64}$/.test(abi)) throw new Error("Invalid Perl session ABI");
  const coverage =
    env.WORKBENCH_PERL_COVERAGE === undefined
      ? process.platform === "linux" && process.arch === "x64" && !managedInputRepository(directory)
      : env.WORKBENCH_PERL_COVERAGE === "1";
  const identity = createHash("sha256")
    .update(JSON.stringify([2, abi, coverage, ...cpanInputFiles.map((file) => cpanFile(directory, file))]))
    .digest("hex");
  return {
    identity,
    coverage,
    // Preparation can run from a different checkout snapshot than the checks that consume it.
    directory: join(userDirectory("cache"), "package-managers", "cpan", identity.slice(0, 24)),
  };
}

export function cleanPerlEnvironment(source: NodeJS.ProcessEnv = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([name]) => !/^PERL(?:5|_|LIB$)/i.test(name)));
}

function inventory(directory: string): string {
  const digest = createHash("sha256");
  const visit = (base: string, prefix: string) => {
    const entries = readdirSync(base, { withFileTypes: true }).sort((left, right) =>
      left.name < right.name ? -1 : Number(left.name > right.name),
    );
    for (const entry of entries) {
      const path = join(base, entry.name);
      const name = prefix + entry.name;
      if (entry.isDirectory()) visit(path, name + "/");
      else if (entry.isFile()) digest.update(JSON.stringify([name, statSync(path).size]));
      else throw new Error(`Unexpected entry in prepared Perl dependencies: ${path}`);
    }
  };
  visit(directory, "");
  return digest.digest("hex");
}

export function writeCpanInstallationReceipt(directory: string, identity: string): void {
  const files = inventory(join(directory, "local"));
  writeFileSync(join(directory, receipt), `${identity}\n${files}\n`);
}

export function cpanInstallationReady(directory: string, identity: string, verifyInventory = false): boolean {
  try {
    const [expected, files] = readBoundedFile(join(directory, receipt), 256, "CPAN installation receipt")
      .toString("utf8")
      .split("\n");
    const library = join(directory, "local/lib/perl5");
    return (
      expected === identity &&
      /^[a-f0-9]{64}$/.test(files ?? "") &&
      statSync(library).isDirectory() &&
      (!verifyInventory || files === inventory(join(directory, "local")))
    );
  } catch (error) {
    if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
    return false;
  }
}

function elapsed(since: number): string {
  return `${((performance.now() - since) / 1_000).toFixed(1)}s`;
}

function stageCpanInputs(directory: string, stage: string, lock: CpanLock, archives: ReadonlyMap<string, string>) {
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
  for (const file of ["cpanfile", "cpanfile.snapshot"] as const)
    writeFileSync(join(stage, file), cpanFile(directory, file));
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
        { ...required(lock.archives.get(path), "Missing Carton bootstrap digest"), strip: 1 },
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
      tail = readBoundedFile(join(env.PERL_CPANM_HOME, "build.log"), 4 * 1024 ** 2, "Carton build log")
        .toString("utf8")
        .slice(-8192)
        .trim();
    } catch {
      // An early failure can leave no Menlo log.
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
): Promise<void> {
  const recheck = cleanPerlEnvironment();
  delete recheck.WORKBENCH_PERL_ABI;
  if (perlCheckInstallation(directory, recheck).identity !== installation.identity)
    throw new Error("Perl interpreter or dependency inputs changed during preparation");
  writeCpanInstallationReceipt(stage, installation.identity);
  await withCacheInstallation(destination, false, async (payload, activate) => {
    const moveStarted = performance.now();
    const method = await stageOwnedCacheTree(join(stage, "local"), join(payload, "local"), "cpan");
    copyFileSync(join(stage, receipt), join(payload, receipt), constants.COPYFILE_EXCL);
    if (!cpanInstallationReady(payload, installation.identity, true))
      throw new Error("The staged Perl installation failed inventory verification");
    if (existsSync(destination) && destination !== installation.directory && !existsSync(join(destination, receipt)))
      throw new Error(`${destination}: cannot replace an unrecognized Perl installation`);
    await activate();
    diagnostic(LogLevel.Debug, DiagnosticOperation.CacheInstall, DiagnosticOutcome.Completed, {
      cache: "cpan",
      directory: destination,
      method,
      elapsedMs: Math.round(performance.now() - moveStarted),
    });
  });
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
  if (!preparation && (action !== "run" || !args.length)) throw new Error("Expected prepare or run <Perl arguments>");
  const installation = perlCheckInstallation(directory, env);
  const destination = env.WORKBENCH_CHECK_PREPARED_CPAN ?? installation.directory;
  if (!preparation) {
    if (!cpanInstallationReady(destination, installation.identity))
      throw new Error("Perl dependencies need preparation for this interpreter and lock; run workbench prepare");
    env.PERL5LIB = join(destination, "local/lib/perl5");
    env.PATH = [join(destination, "local/bin"), env.PATH].filter(Boolean).join(delimiter);
    execute("perl", args, { cwd: directory, env });
    return;
  }
  // Explicit preparation refreshes the locked inputs even when the compiled installation can be reused.
  const acquireInputs = Boolean(env.WORKBENCH_PREPARE_HOST_CACHE);
  if (!acquireInputs && cpanInstallationReady(destination, installation.identity, true)) return;
  if (env.WORKBENCH_CHECK_SCOPED === "1")
    throw new Error("Scoped Perl checks require a prepared dependency installation");
  const cancellation = processCancellation();
  try {
    const { signal } = cancellation;
    if (process.platform === "win32" && !owned) {
      // Own the complete preparation once instead of starting a supervisor for each GnuPG call.
      const outcome = await runOwnedChild(
        process.execPath,
        [join(distribution, "bin/workbench.mjs"), "perl-check-exec", "--", "prepare-owned"],
        { cwd: directory, env, signal, stopDescendantsOnExit: true },
      );
      const failure = processFailure("Windows Perl dependency preparation", outcome);
      if (failure) throw failure;
      return;
    }
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    await withCacheLock(
      destination,
      async () => {
        if (!existsSync(destination)) await recoverCacheDestination(destination);
        const installed = cpanInstallationReady(destination, installation.identity, true);
        if (installed && !acquireInputs) return;
        const lock = readCpanLock(directory);
        const started = performance.now();
        console.log(`Verifying ${String(lock.archives.size)} locked CPAN archives`);
        const archives = await acquireCpan(directory, distribution, lock, signal, owned);
        console.log(`Verified locked CPAN archives (${elapsed(started)})`);
        if (installed) return;
        const scratch = cacheScratchRoot();
        // Rename the verified tree into place on the destination volume.
        const cacheParent =
          statSync(scratch).dev === statSync(dirname(destination)).dev ? scratch : dirname(destination);
        const work = createOwnedScratch(shortWindowsScratchParent(cacheParent, true), "cpan");
        let preparationFailure: unknown;
        try {
          const started = performance.now();
          const mirror = stageCpanInputs(directory, work.directory, lock, archives);
          await buildCpanInstallation(distribution, work, lock, mirror, env, installation.coverage, signal);
          await publishCpanInstallation(directory, work.directory, destination, installation);
          console.log(`Prepared locked Perl dependencies (${elapsed(started)})`);
        } catch (error) {
          preparationFailure = error;
        }
        await settleCleanup([work.release], preparationFailure);
      },
      undefined,
      cancellation.signal,
      { onAbandoned: (expected) => recoverCacheMetadataLock(destination, { expected }) },
    );
  } finally {
    cancellation.close();
  }
}
