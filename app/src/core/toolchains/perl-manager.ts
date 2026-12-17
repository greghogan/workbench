import { createHash } from "node:crypto";
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { readBoundedFile, hashFile } from "../runtime/file-reads.js";
import { processCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { managedInputRepository, managedInputSource } from "../execution/environments/managed-inputs.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { withCacheInstallation } from "../storage/cache-operations.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { cacheScratchRoot, userDirectory } from "../storage/storage.js";
import { createOwnedScratch, shortWindowsScratchParent } from "../runtime/owned-scratch.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { cpanFile, cpanInputFiles, readCpanLock } from "./cpan-lock.mjs";
import { execute } from "./tool-execution.js";
import { download } from "./tool-downloads.js";
import { extractVerifiedBuildArchive } from "./filtered-artifacts.js";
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

function filesystemDevice(path: string): number | null {
  try {
    return statSync(path).dev;
  } catch {
    // A failed metadata lookup must not prevent recovery from the original rename failure.
    return null;
  }
}

async function acquireCpan(directory: string, distribution: string, lock: CpanLock, signal: AbortSignal) {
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
  const verified = await withClearSignedCatalogVerifier(trust.keys, trust.signers, signal, true, (verify) =>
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

export async function executePerlCheck(directory: string, distribution: string, command: string[]) {
  const env = cleanPerlEnvironment();
  const [action, ...args] = command;
  if (action === "abi" && !args.length) {
    console.log(perlAbi(directory, env));
    return;
  }
  if (action !== "prepare" && (action !== "run" || !args.length))
    throw new Error("Expected prepare or run <Perl arguments>");
  const installation = perlCheckInstallation(directory, env);
  const destination = env.WORKBENCH_CHECK_PREPARED_CPAN ?? installation.directory;
  if (action !== "prepare") {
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
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    await withCacheLock(
      `${destination}.lock`,
      async () => {
        const installed = cpanInstallationReady(destination, installation.identity, true);
        if (installed && !acquireInputs) return;
        const lock = readCpanLock(directory);
        const started = performance.now();
        const elapsed = (since: number) => `${((performance.now() - since) / 1_000).toFixed(1)}s`;
        console.log(`Verifying ${String(lock.archives.size)} locked CPAN archives`);
        const archives = await acquireCpan(directory, distribution, lock, signal);
        console.log(`Verified locked CPAN archives (${elapsed(started)})`);
        if (installed) return;
        const scratch = cacheScratchRoot();
        // Rename the verified tree into place on the destination volume.
        const cacheParent =
          statSync(scratch).dev === statSync(dirname(destination)).dev ? scratch : dirname(destination);
        const work = createOwnedScratch(shortWindowsScratchParent(cacheParent), "cpan");
        const stage = work.directory;
        let preparationFailure: unknown;
        try {
          const mirror = join(stage, "vendor/cache/authors/id");
          for (const [path, source] of archives) {
            const target = join(mirror, path);
            mkdirSync(dirname(target), { recursive: true });
            copyFileSync(source, target, constants.COPYFILE_FICLONE);
            if (hashFile(target, artifactLimits.file, "CPAN archive") !== lock.archives.get(path)?.sha256)
              throw new Error(`CPAN archive changed during preparation: ${path}`);
            archives.set(path, target);
          }
          for (const file of ["cpanfile", "cpanfile.snapshot"] as const)
            writeFileSync(join(stage, file), cpanFile(directory, file));
          const run = async (command: string, args: string[], cwd = stage) => {
            const outcome = await runOwnedChild(command, args, {
              cwd,
              env,
              signal,
              owner: work.owner,
              stopDescendantsOnExit: true,
            });
            const failure = processFailure(`Perl dependency preparation: ${command}`, outcome);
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
              await extractVerifiedBuildArchive(
                required(archives.get(path), "Missing Carton bootstrap archive"),
                destination,
                required(lock.archives.get(path), "Missing Carton bootstrap digest"),
                signal,
              ),
            );
          }
          console.log(`Extracted Carton bootstrap archives (${elapsed(bootstrapStarted)}). Building Carton`);
          const buildStarted = performance.now();
          // One owned process runs the ordered MakeMaker builds and all their compiler children.
          await run("perl", [join(distribution, "languages/perl/bootstrap.pl"), bootstrap, ...sources]);
          console.log(`Built Carton (${elapsed(buildStarted)}). Installing the locked Perl dependencies`);
          const deploymentStarted = performance.now();
          // Keep both the build tree and installation prefix outside the deep cache transaction path.
          env.PERL_CPANM_HOME = join(stage, "m");
          try {
            await run("perl", [
              join(distribution, "languages/perl/deploy.pl"),
              "install",
              "--deployment",
              "--cached",
              "--path",
              join(stage, "local"),
              ...(installation.coverage ? [] : ["--without", "coverage"]),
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
          const recheck = cleanPerlEnvironment();
          delete recheck.WORKBENCH_PERL_ABI;
          if (perlCheckInstallation(directory, recheck).identity !== installation.identity)
            throw new Error("Perl interpreter or dependency inputs changed during preparation");
          writeCpanInstallationReceipt(stage, installation.identity);
          await withCacheInstallation(destination, false, async (payload, retirePrevious) => {
            const source = join(stage, "local");
            const target = join(payload, "local");
            const moveStarted = performance.now();
            let method = "rename";
            try {
              renameSync(source, target);
            } catch (error) {
              const { code, errno, syscall } = error as NodeJS.ErrnoException;
              if (code !== "EXDEV" && !(process.platform === "win32" && (code === "EPERM" || code === "EACCES")))
                throw error;

              diagnostic(
                LogLevel.Info,
                DiagnosticOperation.CacheInstall,
                DiagnosticOutcome.Fallback,
                {
                  cache: "cpan",
                  source,
                  target,
                  code,
                  errno: errno ?? null,
                  syscall: syscall ?? null,
                  sourceLength: source.length,
                  targetLength: target.length,
                  sourceDevice: filesystemDevice(source),
                  targetDevice: filesystemDevice(payload),
                  targetExists: existsSync(target),
                },
                error,
                "Could not move prepared Perl dependencies into cache staging. Copying instead.",
              );
              method = "copy";
              cpSync(source, target, {
                recursive: true,
                errorOnExist: true,
                force: false,
                mode: constants.COPYFILE_FICLONE,
              });
            }
            copyFileSync(join(stage, receipt), join(payload, receipt), constants.COPYFILE_EXCL);
            if (!cpanInstallationReady(payload, installation.identity, true))
              throw new Error("The staged Perl installation failed inventory verification");
            if (existsSync(destination)) {
              if (destination !== installation.directory && !existsSync(join(destination, receipt)))
                throw new Error(`${destination}: cannot replace an unrecognized Perl installation`);
              await retirePrevious();
            }
            renameSync(payload, destination);
            diagnostic(LogLevel.Debug, DiagnosticOperation.CacheInstall, DiagnosticOutcome.Completed, {
              cache: "cpan",
              directory: destination,
              method,
              elapsedMs: Math.round(performance.now() - moveStarted),
            });
          });
          console.log(`Installed locked Perl dependencies (${elapsed(deploymentStarted)})`);
        } catch (error) {
          preparationFailure = error;
        }
        await settleCleanup([work.release], preparationFailure);
      },
      undefined,
      cancellation.signal,
    );
  } finally {
    cancellation.close();
  }
}
