import { mapWork } from "../execution/checks/work-admission.mjs";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { packageOutputAsync } from "../artifacts/package-output.js";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { pinnedPackageArchive } from "./locked-archives.js";
import { managedInputRepository } from "../execution/environments/managed-inputs.js";
import { readBoundedFile } from "../runtime/file-reads.js";
import { withProcessCancellation } from "../runtime/owned-child.mjs";
import { ownedPath } from "../runtime/paths.js";
import { required } from "../runtime/invariants.js";
import {
  prepareDependencies,
  requirePreparedInput,
  toolFingerprints,
  preparedPackageDirectory,
  verifiedInstallation,
  preparedTreeReady,
  stagePreparedTree,
} from "./prepared-tree.js";
import { racketInputs, readRacketLock } from "./racket-lock.mjs";
import { extractArchive, stageVerifiedPackageArchive } from "./tool-downloads.js";
import { executeOwnedTool, findSelectedTool } from "./tool-execution.js";

const receiptName = ".workbench-racket";
const maximumArchive = 256 * 1024 ** 2;
const catalogExpression =
  "(begin (require pkg/dirs-catalog) (define args (current-command-line-arguments)) " +
  "(create-dirs-catalog (vector-ref args 0) (list (vector-ref args 1))))";
// The Windows raco launcher limits command lines to 1024 characters. Keep the whole install in one transaction.
const installExpression = `(begin
  (require json)
  (parameterize ([current-command-line-arguments (list->vector (read-json))])
    (dynamic-require 'raco/main #f)))`;
const manifestExpression = `(begin
  (require net/url pkg/lib)
  (define args (vector->list (current-command-line-arguments)))
  (define project (pkg-desc (car args) 'link (cadr args) #f #f))
  (parameterize ([current-pkg-scope 'user]
                 [current-pkg-catalogs (map string->url (cddr args))])
    (with-pkg-lock/read-only
      (void (pkg-install (list project)
                         #:dep-behavior 'fail
                         #:update-implies? #f
                         #:dry-run? #t)))))`;

function racketTools(env: NodeJS.ProcessEnv) {
  const racket = realpathSync(required(findSelectedTool("racket", env), "The Racket environment requires racket"));
  const raco = required(findSelectedTool(join(dirname(racket), "raco"), env), "The selected Racket requires raco");
  return { racket, raco: realpathSync(raco) };
}

async function packageIdentity(directory: string, tools: ReturnType<typeof racketTools>, signal?: AbortSignal) {
  const hash = createHash("sha256").update(
    JSON.stringify([2, process.platform, process.arch, await toolFingerprints(Object.values(tools), signal)]),
  );
  for (const file of racketInputs)
    hash.update(
      createHash("sha256")
        .update(readBoundedFile(join(directory, file), 4 * 1024 ** 2, "Racket input"))
        .digest(),
    );
  return hash.digest("hex");
}

function installation(identity: string, env: NodeJS.ProcessEnv) {
  return preparedPackageDirectory("racket", identity, env);
}

function racketEnvironment(base: NodeJS.ProcessEnv, addon: string, compiled: string) {
  const env = Object.fromEntries(Object.entries(base).filter(([key]) => !/^PLT/i.test(key)));
  return {
    ...env,
    PLTADDONDIR: addon,
    PLTCOMPILEDROOTS: `${compiled}${process.platform === "win32" ? ";" : ":"}`,
  };
}

export async function scopedRacketInstallation(directory: string, env: NodeJS.ProcessEnv, signal?: AbortSignal) {
  const identity = await packageIdentity(directory, racketTools(env), signal);
  const path = installation(identity, env);
  await requirePreparedInput("Scoped Racket packages", join(path, receiptName), join(path, "addon"), identity, signal);
  return path;
}

export async function executeRacketPackageRole(directory: string, role: string) {
  return withProcessCancellation((signal) => runRacketPackageRole(directory, role, signal));
}

async function runRacketPackageRole(directory: string, role: string, signal: AbortSignal) {
  const base = process.env;
  const build = required(base.WORKBENCH_BUILD_DIR, "Run Racket preparation and checks through Workbench");
  const tools = racketTools(base);
  const identity = await packageIdentity(directory, tools, signal);
  const scoped = base.WORKBENCH_CHECK_SCOPED === "1";
  const destination = scoped
    ? required(base.WORKBENCH_CHECK_PREPARED_RACKET, "Missing scoped Racket packages")
    : installation(identity, base);
  const addon = join(destination, "addon");
  const receipt = join(destination, receiptName);
  const run = (program: string, args: string[], env: NodeJS.ProcessEnv) =>
    executeOwnedTool(program, args, { cwd: directory, env, signal });
  const validateManifest = (env: NodeJS.ProcessEnv, catalogs: string[]) =>
    run(
      tools.racket,
      ["-e", manifestExpression, "--", directory, `workbench-manifest-${randomUUID()}`, ...catalogs],
      env,
    );

  if ((role === "prepare" || role === "release") && !scoped) {
    await prepareDependencies({
      destination,
      cache: "Racket packages",
      signal,
      verifyInputs: async () => {
        if ((await packageIdentity(directory, tools, signal)) !== identity)
          throw new Error("Racket inputs changed during preparation");
      },
      refresh: false,
      ready: async (level) => {
        if (!(await preparedTreeReady(receipt, addon, identity, level, signal))) return false;
        // The verified scope already has every dependency. Explicitly disable catalog lookup on reuse.
        await validateManifest(racketEnvironment(base, addon, join(build, "racket")), []);
        return true;
      },
      acquire: async () => {
        const repository = managedInputRepository(directory);
        const platform = `${process.platform}-${process.arch}`;
        const packages = readRacketLock(directory).filter(
          (entry) => !entry.platforms || entry.platforms.includes(platform),
        );
        return mapWork(packages, { capacity: 4, signal }, async (entry) => ({
          entry,
          archive: await pinnedPackageArchive(
            entry,
            repository,
            base,
            signal,
            "Racket package " + entry.name,
            undefined,
            maximumArchive,
          ),
        }));
      },
      build: async (archives, work, publish) => {
        const scope = join(work.directory, "addon");
        const packages = join(work.directory, "sources");
        const catalog = join(work.directory, "catalog");
        const catalogURL = pathToFileURL(catalog).href;
        mkdirSync(scope);
        mkdirSync(packages);
        mkdirSync(catalog);
        for (const { entry, archive } of archives) {
          const input = await stageVerifiedPackageArchive(
            archive,
            join(work.directory, entry.name),
            entry,
            maximumArchive,
            signal,
          );
          const extract = join(work.directory, "extract", entry.name);
          mkdirSync(extract, { recursive: true });
          const source = await extractArchive(
            input,
            extract,
            { ...entry, strip: entry.format === "tar" ? 1 : 0, bin: ".", tarReader: "stream" },
            undefined,
            signal,
          );
          const packageDirectory = entry.subdirectory ? ownedPath(source, entry.subdirectory) : source;
          renameSync(packageDirectory, join(packages, entry.name));
          writeFileSync(join(packages, `${entry.name}.CHECKSUM`), entry.catalogChecksum);
        }
        const env = racketEnvironment(base, scope, join(work.directory, "compiled"));
        const names = archives.map(({ entry }) => entry.name);
        await run(tools.racket, ["-e", catalogExpression, "--", catalog, packages], env);
        if (names.length) {
          await executeOwnedTool(tools.racket, ["-N", "raco", "-e", installExpression], {
            cwd: directory,
            env,
            signal,
            input: JSON.stringify([
              "pkg",
              "install",
              "--user",
              "--deps",
              "fail",
              "--ignore-implies",
              "--catalog",
              catalogURL,
              "--copy",
              "--batch",
              "--no-setup",
              ...names,
            ]),
          });
        }
        // Use Racket's dependency rules for the project without adding its path to the published scope.
        await validateManifest(env, [catalogURL]);
        if (names.length) {
          // Register commands before publishing the scope. Checks compile into their own writable directory.
          await run(
            tools.raco,
            [
              "setup",
              "--avoid-main",
              "--no-docs",
              "--no-zo",
              "--no-launcher",
              "--no-install",
              "--no-post-install",
              "--no-pkg-deps",
              "--fail-fast",
              "-j",
              String(cpuBudget(base)),
            ],
            env,
          );
        }
        await publish(
          async (staging) => {
            await stagePreparedTree(scope, staging, "addon", receiptName, identity, "Racket packages", signal);
          },
          { mode: existsSync(destination) ? "replace-owned" : "create" },
        );
      },
    });
  }

  const ready = await verifiedInstallation(
    receipt,
    addon,
    identity,
    scoped ? { mount: "verified" } : { verify: "shape" },
    signal,
  );
  if (!ready) throw new Error("Verified Racket packages are missing or damaged. Run Workbench preparation first.");
  if (role === "prepare") return;

  const env = {
    ...racketEnvironment(base, addon, join(build, "racket")),
    WORKBENCH_RACKET_JOBS: String(cpuBudget(base)),
    WORKBENCH_RACKET: tools.racket,
    WORKBENCH_RACO: tools.raco,
  };
  const args = ["scripts/check.rkt", role];
  if (role === "release") {
    const output = resolve(
      base.WORKBENCH_RELEASE_OUTPUT ?? base.WORKBENCH_DIST_DIR ?? join(directory, "dist"),
      "racket",
    );
    await packageOutputAsync(directory, output, async (candidate) => {
      await run(tools.racket, args, { ...env, WORKBENCH_RACKET_RELEASE_DIR: candidate });
    });
  } else {
    await run(tools.racket, args, env);
  }
}
