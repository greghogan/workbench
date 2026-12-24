import { createHash } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { packageOutputAsync } from "../artifacts/package-output.js";
import { ProjectEdits } from "../projects/project-edits.js";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { copyFileDigest, hashFileAsync } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { ownedPath } from "../runtime/paths.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import {
  createOwnedScratch,
  createWindowsDirectoryAlias,
  shortWindowsScratchParent,
} from "../runtime/owned-scratch.mjs";
import { compactDigest } from "../runtime/compact-digest.js";
import { required } from "../runtime/invariants.js";
import { withCacheWriter } from "../storage/cache-operations.js";
import { userDirectory } from "../storage/storage.js";
import { preparedPackageDirectory } from "./prepared-tree.js";
import { artifactLimits, ByteLimit, withArtifactResponse } from "./acquisition/artifact-streams.js";
import { AcquisitionRejected } from "./acquisition/network-retry.mts";
import { withDownloadStaging } from "./acquisition/download-staging.mjs";
import { download, extractArchive, toolDownloadPath } from "./tool-downloads.js";
import { executeOwnedTool, findSelectedTool, findTool } from "./tool-execution.js";
import {
  compilerPattern,
  freezeOpamManifest,
  opamDigest,
  opamManifestPlan,
  opamMetadataLimit,
  opamPackageIdentity,
  opamPackageSources,
  opamText,
  readOpamLock,
  readOpamPlan,
  readOpamProject,
  opamProjectManifests,
  opamRepositoryPin,
  type PackageSource,
  type SourceDigest,
} from "./ocaml-opam-metadata.js";

const switchName = process.platform === "win32" ? "wb" : "workbench";

function sourceCachePath(root: string, checksum: SourceDigest) {
  return ownedPath(root, `${checksum.algorithm}/${checksum.value.slice(0, 2)}/${checksum.value}`);
}

async function verifySource(
  source: import("node:stream").Readable,
  checksum: SourceDigest,
  destination: string | undefined,
  signal: AbortSignal,
) {
  const hash = createHash(checksum.algorithm);
  const output = destination
    ? createWriteStream(destination, { flags: "wx", mode: 0o600 })
    : new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      });
  const limit = new ByteLimit(artifactLimits.compressed, "opam source archive");
  limit.on("data", (chunk: Buffer) => {
    hash.update(chunk);
  });
  await pipeline(source, limit, output, { signal });
  if (hash.digest("hex") !== checksum.value) throw new AcquisitionRejected("opam source archive digest mismatch");
}

async function acquireSource(
  directory: string,
  { url, mirrors, checksum }: PackageSource,
  offline: boolean,
  signal: AbortSignal,
) {
  const target = sourceCachePath(directory, checksum);
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (existing) {
    if (!existing.isFile()) throw new Error(`Invalid cached opam source: ${target}`);
    await verifySource(createReadStream(target), checksum, undefined, signal);
  } else {
    if (offline) throw new Error(`Missing verified opam archive for offline preparation: ${new URL(url).pathname}`);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    await withArtifactResponse(
      url,
      (source) =>
        withDownloadStaging(target, async (temporary) => {
          await verifySource(source, checksum, temporary, signal);
          renameSync(temporary, target);
        }),
      signal,
      mirrors,
    );
  }
  return target;
}

function tool(directory: string, env: NodeJS.ProcessEnv, name: string) {
  return realpathSync(
    required(findSelectedTool(name, env), `The selected OCaml environment requires ${name}: ${directory}`),
  );
}

export function ownedOcamlTool(prefix: string, env: NodeJS.ProcessEnv, name: string): string {
  const file = findTool(join(prefix, "bin", name), env, prefix);
  if (file) {
    const actual = realpathSync(file);
    const path = relative(realpathSync(prefix), actual);
    if (path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)) return actual;
  }
  throw new Error(`The prepared OCaml switch lacks an owned ${name} executable: ${prefix}`);
}

type OpamRepository = ReturnType<typeof readOpamProject>["repository"];

async function unpackOpamRepository(
  selected: OpamRepository,
  workspace: string,
  repository: string,
  offline: boolean,
  signal: AbortSignal,
  include: (prefix: string, path: string) => boolean,
) {
  const cached = offline ? toolDownloadPath(selected) : await download(selected, { signal });
  if (!existsSync(cached)) throw new Error("The pinned opam repository archive is unavailable offline");
  const snapshot = ownedPath(workspace, "repository.tar.gz");
  rmSync(snapshot, { force: true });
  mkdirSync(repository, { mode: 0o700 });
  const prefix = `opam-repository-${selected.commit}/`;
  try {
    const verified = await copyFileDigest(cached, snapshot, 128 * 1024 ** 2, signal);
    if (verified.digest !== selected.sha256) throw new Error("The pinned opam repository archive digest differs");
    return await extractArchive(
      snapshot,
      repository,
      { ...selected, format: "tar", strip: 1, bin: "", archiveLimits: { entries: 250_000 } },
      (path) => include(prefix, path),
      signal,
    );
  } finally {
    rmSync(snapshot, { force: true });
  }
}

function localOpamEnvironment(environment: NodeJS.ProcessEnv, opamRoot: string) {
  return {
    ...environment,
    OPAMROOT: opamRoot,
    OPAMFETCH: "false",
    OPAMREQUIRECHECKSUMS: "1",
    OPAMCOLOR: "never",
    // Explicit local MSYS2 selection otherwise lets opam init install host packages with pacman.
    ...(process.platform === "win32" ? { OPAMNODEPEXTS: "1" } : {}),
  };
}

export function initOpamArgs(repository: string, env: NodeJS.ProcessEnv, platform = process.platform): string[] {
  const windows: string[] = [];
  if (platform === "win32") {
    const make = tool(repository, env, "make.exe");
    const root = resolve(dirname(make), "../..");
    if (!existsSync(join(root, "usr", "bin", "pacman.exe")))
      throw new Error(`Select GNU Make from an existing MSYS2 installation on PATH: ${make}`);
    windows.push(`--cygwin-location=${root}`);
  }
  return ["init", "--bare", "--yes", "--no-setup", "--no-opamrc", ...windows, "workbench", repository];
}

async function prepareSwitch(
  directory: string,
  nativeOpam: string,
  project: ReturnType<typeof readOpamProject>,
  lock: ReturnType<typeof readOpamLock>,
  environment: NodeJS.ProcessEnv,
  identity: string,
  destination: string,
  signal: AbortSignal,
) {
  const selected = project.repository;
  const proofFile = join(destination, "ready");
  const markerFile = join(destination, "owner");
  const offline = environment.WORKBENCH_OFFLINE === "1";
  const storage = environment.WORKBENCH_STORAGE_ROOT ?? userDirectory("cache");
  const opamRoot = join(destination, "opam");
  const env = localOpamEnvironment(environment, opamRoot);
  const opam = (args: string[], captureLimit?: number) =>
    executeOwnedTool(nativeOpam, args, { cwd: directory, env, signal, ...(captureLimit ? { captureLimit } : {}) });
  const packages = lock.packages.map(opamPackageIdentity).sort();
  const installed = async () =>
    (await opam(["list", "--switch", switchName, "--installed", "--short", "--columns=package"], opamMetadataLimit))
      .trim()
      .split(/\r?\n/)
      .sort()
      .join("\n");
  const expected = packages.join("\n");
  mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
  await withCacheWriter(
    destination,
    async (publish) => {
      if (existsSync(proofFile)) {
        if (!switchReady(destination, identity) || (await installed()) !== expected)
          throw new Error(`Prepared OCaml switch failed its identity check: ${destination}`);
        return;
      }
      if (!existsSync(destination)) {
        await publish((stage) => {
          writeFileSync(join(stage, "owner"), identity + "\n", { flag: "wx" });
          return undefined;
        });
      }
      if (opamText(markerFile).trim() !== identity)
        throw new Error(`Preserving unrecognized OCaml cache: ${destination}`);
      rmSync(opamRoot, { recursive: true, force: true });
      const recipes = new Set(
        lock.packages.map(
          (pkg) => `opam-repository-${selected.commit}/packages/${pkg.name}/${opamPackageIdentity(pkg)}`,
        ),
      );
      // opam resolves junctions before invoking rsync. Keep the verified source physically short
      // while leaving the compiler switch at its permanent path.
      const scratch = createOwnedScratch(shortWindowsScratchParent(destination), "opam-repo");
      let cached: (readonly [string, string])[];
      try {
        const content = await unpackOpamRepository(
          selected,
          scratch.directory,
          join(scratch.directory, "repository"),
          offline,
          signal,
          (prefix, path) => path === `${prefix}repo` || recipes.has(path.split("/").slice(0, 4).join("/")),
        );
        const sources = lock.packages.flatMap((pkg) =>
          opamPackageSources(opamText(ownedPath(content, `packages/${pkg.name}/${opamPackageIdentity(pkg)}/opam`))),
        );
        const downloads = ownedPath(storage, "downloads/opam");
        const uniqueSources = [
          ...new Map(
            sources.map((source) => [sourceCachePath(join(opamRoot, "download-cache"), source.checksum), source]),
          ).entries(),
        ];
        cached = await mapWork(
          uniqueSources,
          { capacity: 4, signal },
          async ([local, source]) => [local, await acquireSource(downloads, source, offline, signal)] as const,
        );
        await opam(initOpamArgs(content, env));
      } finally {
        scratch.release();
      }
      for (const [local, file] of cached) {
        mkdirSync(dirname(local), { recursive: true, mode: 0o700 });
        copyFileSync(file, local);
      }
      await opam(["switch", "create", switchName, "--empty", "--yes", "--no-switch"]);
      const install = ["install", "--switch", switchName, "--yes", "--assume-depexts"];
      const solve = async (file: string, args: string[]) => {
        const planFile = join(opamRoot, file);
        await opam([...install, ...args, "--show-actions", `--json=${planFile}`], opamMetadataLimit);
        return planFile;
      };
      const manifest = ownedPath(directory, project.manifest);
      if (opamDigest(opamText(manifest)) !== project.manifestHash)
        throw new Error("The opam manifest changed during preparation");
      const manifestPlan = await solve("manifest-install-plan.json", [
        "--deps-only",
        "--with-test",
        "--ignore-pin-depends",
        manifest,
      ]);
      const locked = new Set(packages);
      const unlocked = opamManifestPlan(manifestPlan)
        .map(opamPackageIdentity)
        .filter((entry) => !locked.has(entry));
      if (unlocked.length)
        throw new Error(`The opam manifest needs packages outside the frozen lock: ${unlocked.join(", ")}`);
      const { proposed } = readOpamPlan(await solve("locked-install-plan.json", packages));
      if (proposed.map(opamPackageIdentity).sort().join("\n") !== expected)
        throw new Error("The opam solver plan differs from the frozen lock");
      await opam([...install, ...packages]);
      if ((await installed()) !== expected) throw new Error("The installed opam switch differs from the exact lock");
      writeAtomic(proofFile, `${identity}\n${realpathSync(destination)}\n`);
    },
    { signal, mutable: true },
  );
  return env;
}

function clearAmbientTools(base: NodeJS.ProcessEnv, native: boolean): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(base).filter(
      ([name]) =>
        !/^(?:OPAM|DUNE_)/i.test(name) &&
        (!native || !/^(?:OCAMLLIB|OCAMLPATH|CAML_LD_LIBRARY_PATH|CAML_LD_LIBRARY_PATH_UTF8)$/i.test(name)),
    ),
  );
}

async function selectedOpam(directory: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
  const opam = ownedPath(
    required(env.WORKBENCH_OPAM_NATIVE_ROOT, "Install and select Workbench's signed opam first"),
    process.platform === "win32" ? "opam.exe" : "opam",
  );
  const probe = (command: string, args: string[]) =>
    executeOwnedTool(command, args, { cwd: directory, env, signal, captureLimit: 64 * 1024 });
  const opamVersion = required(
    /^\s*opam\s+(\d+\.\d+\.\d+)\s*$/m.exec(opamText(ownedPath(directory, ".tool-versions")))?.[1],
    "Pin opam in .tool-versions",
  );
  if ((await probe(opam, ["--version"])).trim() !== opamVersion)
    throw new Error("The selected opam differs from the project pin");
  return { opam, probe };
}

function selectedOcamlCompiler(directory: string, base: NodeJS.ProcessEnv) {
  const compiler = base.WORKBENCH_OCAML_COMPILER ?? opamText(ownedPath(directory, ".ocaml-version")).trim();
  if (!compilerPattern.test(compiler)) throw new Error("Pin an exact OCaml compiler release");
  return compiler;
}

export async function refreshOcamlLock(
  directory: string,
  base: NodeJS.ProcessEnv,
  options: { snapshot?: string; sha256?: string; withCoverage?: boolean },
) {
  const cancellation = processCancellation();
  const { signal } = cancellation;
  try {
    const env = clearAmbientTools(base, true);
    const { opam } = await selectedOpam(directory, env, signal);
    const compiler = selectedOcamlCompiler(directory, base);
    const metadataPath = ownedPath(directory, "opam-repository.json");
    const current = existsSync(metadataPath) ? readOpamProject(directory, true) : undefined;
    const manifests = opamProjectManifests(directory);
    const manifest = current?.manifest ?? (manifests.length === 1 ? manifests[0] : undefined);
    if (!manifest || !manifests.includes(manifest))
      throw new Error("Select one Dune package manifest in opam-repository.json");
    const repository =
      options.snapshot !== undefined || options.sha256 !== undefined
        ? opamRepositoryPin(
            required(options.snapshot, "Supply --snapshot with --sha256"),
            required(options.sha256, "Supply --sha256 with --snapshot"),
          )
        : required(current?.repository, "Supply --snapshot and --sha256 for the initial opam repository pin");
    const manifestPath = ownedPath(directory, manifest);
    const manifestText = opamText(manifestPath);
    const manifestHash = opamDigest(manifestText);
    const target = `${process.platform}-${process.arch}`;
    if (!["linux-x64", "linux-arm64", "darwin-arm64", "win32-x64"].includes(target))
      throw new Error(`No native OCaml profile for ${target}`);
    const targetLock = `${manifest}.locked.${compiler}.${target}`;
    const selected = current?.profiles.find((entry) => entry.compiler === compiler && entry.targets.includes(target));
    const previous = (name: string) => {
      const path = ownedPath(directory, name);
      return existsSync(path) ? opamText(path) : undefined;
    };
    const previousTargetLock = previous(targetLock);
    const previousSelectedLock = selected ? previous(selected.lock) : undefined;
    const selectedPackages =
      selected && previousSelectedLock !== undefined ? readOpamLock(directory, selected.lock).packages : undefined;
    const retainCoverage = selectedPackages?.some(({ name }) => name === "bisect_ppx");
    const build = required(base.WORKBENCH_BUILD_DIR, "Select a Workbench build directory");
    mkdirSync(build, { recursive: true, mode: 0o700 });
    const scratch = createOwnedScratch(shortWindowsScratchParent(build), "opam-lock");
    try {
      const opamRoot = join(scratch.directory, "opam");
      const local = localOpamEnvironment(env, opamRoot);
      const run = (args: string[], captureLimit?: number) =>
        executeOwnedTool(opam, args, {
          cwd: directory,
          env: local,
          signal,
          owner: scratch.owner,
          ...(captureLimit ? { captureLimit } : {}),
        });
      const content = await unpackOpamRepository(
        repository,
        scratch.directory,
        join(scratch.directory, "repository"),
        base.WORKBENCH_OFFLINE === "1",
        signal,
        (prefix, path) => path === `${prefix}repo` || (path.startsWith(`${prefix}packages/`) && path.endsWith("/opam")),
      );
      await run(initOpamArgs(content, local));
      await run(["switch", "create", switchName, "--empty", "--yes", "--no-switch"]);
      await run([
        "switch",
        "set-invariant",
        "--switch",
        switchName,
        "--no-action",
        "--force",
        "--yes",
        `ocaml-base-compiler.${compiler}`,
        ...(existsSync(join(content, "packages/compiler-cloning/compiler-cloning.disabled/opam"))
          ? ["compiler-cloning.disabled"]
          : []),
        ...(process.platform === "win32" ? ["system-mingw"] : []),
        ...(options.withCoverage || retainCoverage ? ["bisect_ppx"] : []),
      ]);
      if (opamText(manifestPath) !== manifestText) throw new Error("The opam manifest changed during lock resolution");
      const planFile = join(scratch.directory, "plan.json");
      await run(
        [
          "install",
          "--switch",
          switchName,
          "--assume-depexts",
          "--deps-only",
          "--with-test",
          "--ignore-pin-depends",
          "--show-actions",
          "--yes",
          `--json=${planFile}`,
          manifestPath,
        ],
        opamMetadataLimit,
      );
      const packages = opamManifestPlan(planFile);
      if (!packages.some((pkg) => pkg.name === "ocaml" && pkg.version === compiler))
        throw new Error("The opam solver did not select the requested compiler");
      const identity = (entries: typeof packages) => entries.map(opamPackageIdentity).sort().join("\n");
      const keepProfile =
        selected &&
        (selected.targets.length === 1 || (selectedPackages && identity(selectedPackages) === identity(packages)));
      const lock = keepProfile ? selected.lock : targetLock;
      const previousLock = keepProfile ? previousSelectedLock : previousTargetLock;
      const profiles = keepProfile
        ? required(current, "Missing existing OCaml profile").profiles
        : [
            ...(current?.profiles ?? []).flatMap((entry) => {
              const targets =
                entry.compiler === compiler ? entry.targets.filter((candidate) => candidate !== target) : entry.targets;
              return targets.length ? [{ ...entry, targets }] : [];
            }),
            { compiler, targets: [target], lock },
          ];
      const next =
        JSON.stringify({ schema_version: 1, repository, manifest, manifest_sha256: manifestHash, profiles }, null, 2) +
        "\n";
      if (opamText(manifestPath) !== manifestText) throw new Error("The opam manifest changed during lock resolution");
      const edits = new ProjectEdits(directory);
      const frozen = freezeOpamManifest(manifestText, packages);
      if (previousLock === undefined) edits.create(lock, frozen);
      else edits.replace(lock, Buffer.from(previousLock), frozen);
      if (current) edits.replace("opam-repository.json", Buffer.from(current.metadata), next);
      else edits.create("opam-repository.json", next);
      edits.apply();
      console.log(`Locked ${packages.length.toString()} packages for OCaml ${compiler} on ${target} in ${lock}`);
    } finally {
      scratch.release();
    }
  } finally {
    cancellation.close();
  }
}

/** opam embeds absolute switch paths. Use a stable short prefix on Windows, even for deep build generations. */
export function opamSwitchDirectory(identity: string, env: NodeJS.ProcessEnv, platform = process.platform) {
  const directory = preparedPackageDirectory("ocaml", identity, env);
  if (platform !== "win32" || env.WORKBENCH_PREPARED === "1" || !env.WORKBENCH_STORAGE_ROOT) return directory;
  // Preserve the generation boundary in the short name. The ownership proof still checks the complete identity.
  return ownedPath(env.WORKBENCH_STORAGE_ROOT, `opam/${compactDigest(directory)}`);
}

async function nativeOcamlSelection(
  directory: string,
  base: NodeJS.ProcessEnv,
  project: ReturnType<typeof readOpamProject>,
  signal: AbortSignal,
) {
  const windows = process.platform === "win32";
  const env = { ...clearAmbientTools(base, true), OPAMJOBS: String(cpuBudget(base)) };
  const { opam, probe } = await selectedOpam(directory, env, signal);
  const compiler = selectedOcamlCompiler(directory, base);
  const target = `${process.platform}-${process.arch}`;
  const profile = required(
    project.profiles.find((entry) => entry.compiler === compiler && entry.targets.includes(target)),
    `No complete opam lock for OCaml ${compiler} on ${target}`,
  );
  const lock = readOpamLock(directory, profile.lock);
  if (
    !lock.packages.some((pkg) => pkg.name === "ocaml-base-compiler" && pkg.version === compiler) ||
    !lock.packages.some((pkg) => pkg.name === "ocaml" && pkg.version === compiler) ||
    (windows && !lock.packages.some((pkg) => pkg.name === "system-mingw"))
  )
    throw new Error(`${profile.lock}: missing selected OCaml compiler or platform port`);

  const cc = tool(directory, env, base.CC ?? (windows ? "gcc" : "cc"));
  const make = tool(directory, env, "make");
  const shell = tool(directory, env, "sh");
  if (windows && (await probe(cc, ["-dumpmachine"])).trim() !== "x86_64-w64-mingw32")
    throw new Error("Select the x64 MinGW-w64 GCC, make, and sh on PATH before preparing the Windows OCaml switch");
  const binutils = await Promise.all(
    (["LD", "AR", "AS", "RANLIB"] as const).map(async (name) =>
      tool(directory, env, base[name] ?? (await probe(cc, [`-print-prog-name=${name.toLowerCase()}`])).trim()),
    ),
  );
  const compilerTools = await Promise.all(
    [opam, cc, make, shell, ...binutils].map(async (path) => [path, await hashFileAsync(path, signal)]),
  );
  const identity = opamDigest(
    JSON.stringify([
      4,
      target,
      compiler,
      project.repository,
      project.manifest,
      project.manifestHash,
      lock.hash,
      compilerTools,
      await probe(cc, ["--version"]),
      ["CC", "CFLAGS", "CPPFLAGS", "LDFLAGS", "SDKROOT", "MACOSX_DEPLOYMENT_TARGET"].map((name) => [name, base[name]]),
    ]),
  );
  const cache = opamSwitchDirectory(identity, base);
  return { opam, env, identity, cache, lock };
}

function switchReady(path: string, identity: string) {
  const receipt = ownedPath(path, "ready");
  return existsSync(receipt) && opamText(receipt) === `${identity}\n${realpathSync(path)}\n`;
}

export async function scopedOcamlInstallation(
  directory: string,
  env: NodeJS.ProcessEnv,
  signal = new AbortController().signal,
) {
  const selected = await nativeOcamlSelection(directory, env, readOpamProject(directory), signal);
  if (!switchReady(selected.cache, selected.identity))
    throw new Error("Run Workbench preparation for this OCaml compiler and locked dependency set");
  return selected.cache;
}

export async function executeOcamlOpamRole(
  root: string,
  role: string,
  args: string[] = [],
  base: NodeJS.ProcessEnv = process.env,
) {
  const cancellation = processCancellation();
  const { signal } = cancellation;
  try {
    const directory = resolve(root);
    const build = required(base.WORKBENCH_BUILD_DIR, "Run Dune through a configured Workbench build");
    mkdirSync(build, { recursive: true, mode: 0o700 });
    const managed =
      args[0] === "--managed" ||
      ["guix", "nix", "nix-docker"].includes(base.WORKBENCH_CHECK_ENVIRONMENT ?? base.WORKBENCH_TOOLCHAIN ?? "");
    const project = readOpamProject(directory);
    const native = managed ? undefined : await nativeOcamlSelection(directory, base, project, signal);
    const opam = native?.opam ?? tool(directory, base, "opam");
    let env = native?.env ?? clearAmbientTools(base, false);
    let prefix: string | undefined;
    if (native) {
      if (role === "coverage" && !native.lock.packages.some((pkg) => pkg.name === "bisect_ppx"))
        throw new Error("Select a compatible OCaml coverage profile with Bisect_ppx");
      const scoped = base.WORKBENCH_CHECK_SCOPED === "1";
      const cache = scoped
        ? required(base.WORKBENCH_CHECK_PREPARED_OCAML, "Missing scoped OCaml switch")
        : native.cache;
      if (!scoped && (role === "prepare" || (role === "release" && !switchReady(cache, native.identity)))) {
        await prepareSwitch(directory, opam, project, native.lock, env, native.identity, cache, signal);
      }
      if (!switchReady(cache, native.identity))
        throw new Error("Run Workbench preparation for this OCaml compiler and locked dependency set");
      if (role === "prepare") return;
      env = { ...env, OPAMROOT: join(cache, "opam"), OPAMFETCH: "false" };
      prefix = join(cache, "opam", switchName);
    }
    const run = (file: string, arguments_: string[]) =>
      executeOwnedTool(file, arguments_, { cwd: directory, env, signal });
    const selectedTool = (name: string) => (prefix ? ownedOcamlTool(prefix, env, name) : tool(directory, env, name));
    const execute = (command: string, arguments_: string[]) =>
      managed
        ? run(tool(directory, env, command), arguments_)
        : run(opam, [
            "exec",
            "--switch",
            switchName,
            "--",
            command === process.execPath ? command : selectedTool(command),
            ...arguments_,
          ]);
    const jobs = String(cpuBudget(base));
    const duneOptions = ["--root", ".", "--no-config", "-j", jobs];
    const dune = (command: string, arguments_: string[]) =>
      execute("dune", [command, ...duneOptions, "--build-dir", join(build, "dune"), ...arguments_]);
    switch (role) {
      case "prepare":
        await execute("ocamlc", ["-version"]);
        await execute("dune", ["--version"]);
        return;
      case "lint":
        await run(opam, ["lint", ownedPath(directory, project.manifest)]);
        return;
      case "format":
        selectedTool("ocamlformat");
        await dune("build", ["@fmt", "--disable-promotion"]);
        return;
      case "format-write":
        selectedTool("ocamlformat");
        await dune("fmt", []);
        return;
      case "build":
      case "compile":
        await dune("build", ["@all"]);
        return;
      case "test":
        await dune("runtest", ["--force"]);
        return;
      case "coverage":
        await execute(process.execPath, [
          ownedPath(directory, "scripts/coverage.mjs"),
          join(build, "dune-coverage"),
          selectedTool("dune"),
          selectedTool("bisect-ppx-report"),
          jobs,
        ]);
        return;
      case "release": {
        const output = resolve(
          base.WORKBENCH_RELEASE_OUTPUT ?? base.WORKBENCH_DIST_DIR ?? join(directory, "dist"),
          "ocaml",
        );
        await packageOutputAsync(directory, output, async (candidate) => {
          const release = [...duneOptions, "--build-dir", join(build, "dune-release"), "--profile", "release"];
          await execute("dune", ["build", ...release, "@install"]);
          // Dune adds a temporary filename under lib/<package> before publishing each file.
          const alias = await createWindowsDirectoryAlias(candidate, 120);
          try {
            await execute("dune", ["install", ...release, "--prefix", alias?.path ?? candidate]);
          } finally {
            alias?.release();
          }
        });
        return;
      }
      default:
        throw new Error(`Unknown OCaml operation: ${role}`);
    }
  } finally {
    cancellation.close();
  }
}
