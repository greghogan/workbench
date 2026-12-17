import { createHash } from "node:crypto";
import { constants, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, delimiter, dirname, join } from "node:path";
import { readBoundedFile, hashFile } from "../runtime/file-reads.js";
import { processCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { managedInputRepository, managedInputSource } from "../execution/environments/managed-inputs.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { withCacheInstallation } from "../storage/cache-operations.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { cacheScratchRoot, userDirectory } from "../storage/storage.js";
import { createOwnedScratch } from "../runtime/owned-scratch.mjs";
import type { ProcessLock } from "../storage/process-lock.js";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { cpanFile, cpanInputFiles, readCpanLock } from "./cpan-lock.mjs";
import { execute } from "./tool-execution.js";
import { download, extractArchive } from "./tool-downloads.js";
import { artifactLimits } from "./acquisition/artifact-streams.js";
import { authenticateClearSignedCatalog, cpanCatalogChecksums } from "./acquisition/artifact-signatures.js";
import { required } from "../runtime/invariants.js";

const pause = "2E66557AB97C19C791AF8E20328DA867450F89EC";
const receipt = ".workbench-cpan";

type CpanLock = ReturnType<typeof readCpanLock>;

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
  const keys = readBoundedFile(join(distribution, "scripts/keys/cpan-pause.asc"), 128 * 1024, "PAUSE signer").toString(
    "utf8",
  );
  const verified = await mapWork([...lock.archives], { capacity: 4, signal }, async ([path, asset]) => {
    const author = path.slice(0, path.lastIndexOf("/"));
    let checksums = proofs.get(author);
    if (!checksums) {
      checksums = authenticateClearSignedCatalog(
        { url: `https://cpan.metacpan.org/authors/id/${author}/CHECKSUMS` },
        keys,
        [pause],
        signal,
        true,
      ).then((catalog) => cpanCatalogChecksums(catalog, author));
      proofs.set(author, checksums);
    }
    if ((await checksums).get(basename(path)) !== asset.sha256)
      throw new Error(`The signed PAUSE catalog does not match the locked archive: ${path}`);
    return [path, await download(asset, { signal })] as const;
  });
  return new Map(verified);
}

export async function acquirePerlInputs(directory: string, distribution: string, signal: AbortSignal) {
  await acquireCpan(directory, distribution, readCpanLock(directory), signal);
}

export function perlCheckInstallation(directory: string, env: NodeJS.ProcessEnv) {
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
  const identity = createHash("sha256")
    .update(
      JSON.stringify([
        1,
        process.platform,
        process.arch,
        perl,
        ...cpanInputFiles.map((file) => cpanFile(directory, file)),
      ]),
    )
    .digest("hex");
  return {
    identity,
    // Preparation can run from a different checkout snapshot than the checks that consume it.
    directory: join(userDirectory("cache"), "package-managers", "cpan", identity.slice(0, 24)),
  };
}

function cleanPerlEnvironment(source: NodeJS.ProcessEnv = process.env) {
  return Object.fromEntries(Object.entries(source).filter(([name]) => !/^PERL(?:5|_)/i.test(name)));
}

function ready(directory: string, identity: string): boolean {
  const path = join(directory, receipt);
  return existsSync(path) && readFileSync(path, "utf8") === identity;
}

export async function executePerlCheck(directory: string, distribution: string, command: string[]) {
  const env = cleanPerlEnvironment();
  const installation = perlCheckInstallation(directory, env);
  const destination = env.WORKBENCH_CHECK_PREPARED_CPAN ?? installation.directory;
  const [action, ...args] = command;
  if (action !== "prepare") {
    if (!ready(destination, installation.identity))
      throw new Error("Perl dependencies need preparation for this interpreter and lock; run workbench prepare");
    env.PERL5LIB = join(destination, "local/lib/perl5");
    env.PATH = [join(destination, "local/bin"), env.PATH].filter(Boolean).join(delimiter);
    if (action === "run" && args.length) {
      execute("perl", args, { cwd: directory, env });
      return;
    }
    throw new Error("Expected prepare or run <Perl arguments>");
  }
  if (ready(destination, installation.identity)) return;
  if (env.WORKBENCH_CHECK_SCOPED === "1")
    throw new Error("Scoped Perl checks require a prepared dependency installation");
  const cancellation = processCancellation();
  try {
    const { signal } = cancellation;
    mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
    await withCacheLock(
      `${destination}.lock`,
      async () => {
        if (ready(destination, installation.identity)) return;
        const lock = readCpanLock(directory);
        console.log(`Verifying ${String(lock.archives.size)} locked CPAN archives`);
        const archives = await acquireCpan(directory, distribution, lock, signal);
        await withCacheInstallation(destination, true, async (stage) => {
          const payload = join(stage, "install");
          const mirror = join(stage, "vendor/cache/authors/id");
          mkdirSync(payload);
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
          const run = async (command: string, args: string[], cwd = stage, owner?: ProcessLock) => {
            const outcome = await runOwnedChild(command, args, {
              cwd,
              env,
              signal,
              ...(owner ? { owner } : {}),
              stopDescendantsOnExit: true,
            });
            const failure = processFailure(`Perl dependency preparation: ${command}`, outcome);
            if (failure) throw failure;
          };
          const bootstrap = join(stage, "bootstrap");
          env.PERL5LIB = join(bootstrap, "lib/perl5");
          const make = execute("perl", ["-MConfig", "-e", "print $Config{make}"], { env, capture: true }).trim();
          // MakeMaker builds the ordered, verified Carton bootstrap without a second package resolver.
          console.log("Building Carton from the verified bootstrap archives");
          for (const [index, path] of lock.bootstrap.entries()) {
            const destination = join(stage, `src-${String(index)}`);
            mkdirSync(destination);
            const source = await extractArchive(
              required(archives.get(path), "Missing Carton bootstrap archive"),
              destination,
              {
                ...required(lock.archives.get(path), "Missing Carton bootstrap digest"),
                format: "tar",
                strip: 1,
                bin: "bin",
              },
              undefined,
              signal,
            );
            await run("perl", ["Makefile.PL", `INSTALL_BASE=${bootstrap}`], source);
            await run(make, ["install"], source);
          }
          const coverage = process.platform === "linux" && !managedInputRepository(directory);
          console.log("Installing the locked Perl dependencies with Carton");
          // CPAN tools create nested build paths that can exceed Windows' path limit inside an install transaction.
          const work = createOwnedScratch(cacheScratchRoot(), "cpan");
          env.PERL_CPANM_HOME = work.directory;
          let deploymentFailure: unknown;
          try {
            await run(
              "perl",
              [
                join(distribution, "languages/perl/deploy.pl"),
                "install",
                "--deployment",
                "--cached",
                "--path",
                join(stage, "local"),
                ...(coverage ? [] : ["--without", "coverage"]),
              ],
              stage,
              work.owner,
            );
          } catch (error) {
            deploymentFailure = error;
            try {
              const tail = readBoundedFile(join(work.directory, "build.log"), 4 * 1024 ** 2, "Carton build log")
                .toString("utf8")
                .slice(-8192)
                .trim();
              if (tail)
                deploymentFailure = new Error(`Carton could not install the locked dependencies:\n${tail}`, {
                  cause: error,
                });
            } catch {
              // An early failure can leave no Menlo log. Preserve the process error in that case.
            }
          }
          await settleCleanup([work.release], deploymentFailure);
          if (perlCheckInstallation(directory, cleanPerlEnvironment()).identity !== installation.identity)
            throw new Error("Perl interpreter or dependency inputs changed during preparation");
          renameSync(join(stage, "local"), join(payload, "local"));
          writeFileSync(join(payload, receipt), installation.identity);
          renameSync(payload, destination);
        });
      },
      undefined,
      cancellation.signal,
    );
  } finally {
    cancellation.close();
  }
}
