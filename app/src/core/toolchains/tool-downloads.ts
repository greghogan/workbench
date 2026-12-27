import { captureOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { createWindowsDirectoryAlias, windowsWorkingDirectoryBudget } from "../runtime/owned-scratch.mjs";
import { settleNetworkCleanup } from "./acquisition/network-retry.mts";
import { withDownloadStaging } from "./acquisition/download-staging.mjs";
import { executeOwnedTool } from "./tool-execution.js";
import { archivePath, unsafeArchiveText } from "./acquisition/archive-paths.js";
import { boundTarArchive, extractZipArchive } from "./acquisition/archive-extraction.js";
import { required } from "../runtime/invariants.js";
import { copyFileDigest } from "../runtime/file-reads.js";
import { formatByteCount } from "../runtime/byte-size.js";
import { redact } from "../diagnostics/diagnostics.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import {
  chmodSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { userDirectory } from "../storage/storage.js";
import {
  canStreamFilteredArtifact,
  extractFilteredArtifact,
  extractVerifiedTar,
  verifyFilteredInstallation,
} from "./filtered-artifacts.js";
import { toolArchiveLimits, type ArchiveFilter } from "./acquisition/artifact-policy.js";
import {
  authenticateChecksums,
  signatureVerifier,
  type ArtifactSignature,
  type SignedChecksums,
} from "./acquisition/artifact-signatures.js";
import { authenticateAttestation, type ArtifactAttestation } from "./acquisition/artifact-attestations.js";
import {
  artifactLimits,
  withArtifactResponse,
  artifactSourceUrls,
  ByteLimit,
  DigestStream,
  type ArtifactSource,
} from "./acquisition/artifact-streams.js";
import {
  buildRuby,
  buildPhp,
  buildPerl,
  buildErlang,
  installGhcBindist,
  buildRakudo,
  rakudoStarSource,
  buildLua,
  runtimeBuildCommands,
} from "../artifacts/runtime-builds.js";
import { reportImageTool } from "../artifacts/image-tool-progress.mjs";
import { extractSevenZip } from "./seven-zip.js";
import { authenticateRepository, type AptRepository } from "./acquisition/artifact-repositories.js";
import { createZigVerifier } from "./acquisition/zig-signature.js";
import { assertAssetHost } from "./tool-host.js";
import { withCacheWriter, type CachePublisher } from "../storage/cache-operations.js";

const zstdWindowLogMinimum = 10;
const zstdWindowLogLimit = 30;

export interface ToolAsset extends ArtifactSource {
  sha256: string;
  format: "tar" | "zip" | "7z" | "binary" | "deb";
  strip: number;
  bin: string;
  executable?: string;
  build?: "ruby" | "php" | "perl" | "rakudo" | "lua" | "erlang" | "ghc";
  phpExtensions?: string[];
  glibcMinimum?: string;
  filter?: ArchiveFilter;
  runtimeLibraries?: readonly string[];
  minisign?: string;
  signature?: ArtifactSignature;
  checksums?: SignedChecksums;
  authenticationUnavailable?: { reason: string; source: string; checked: string };
  repository?: AptRepository;
  attestation?: ArtifactAttestation;
  zstdWindowLogMax?: number;
  archiveLimits?: { entries: number; retained?: number };
  zipLinks?: Record<string, string>;
  tarReader?: "stream";
}

export function toolDownloadPath(asset: Pick<ToolAsset, "sha256" | "url">, cache = userDirectory("cache")): string {
  return join(cache, "downloads", `${asset.sha256}-${basename(new URL(asset.url).pathname)}`);
}

/** Give the extractor a private copy of the exact verified package bytes and the correct decoder suffix. */
export async function stageVerifiedPackageArchive(
  source: string,
  staging: string,
  asset: { sha256: string; format: "tar" | "zip" },
  limit: number,
  signal?: AbortSignal,
): Promise<string> {
  const target = staging + (asset.format === "tar" ? ".tar.gz" : ".zip");
  const { digest } = await copyFileDigest(source, target, limit, signal);
  if (digest !== asset.sha256) {
    rmSync(target);
    throw new Error(`Package archive checksum mismatch before extraction: ${basename(staging)}`);
  }
  return target;
}

/** Redirects never downgrade transport. Content is verified before extraction or execution. */
export async function download(
  asset: Pick<
    ToolAsset,
    "url" | "backupUrls" | "sha256" | "attestation" | "minisign" | "signature" | "checksums" | "repository"
  >,
  options: { signal?: AbortSignal; compressed?: number } = {},
): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error("tool artifact requires a recorded SHA-256 digest");
  artifactSourceUrls(asset.url, asset.backupUrls);
  const target = toolDownloadPath(asset);
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const deadline = AbortSignal.timeout(artifactLimits.milliseconds);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  if (asset.attestation && !asset.attestation.format)
    await authenticateAttestation(asset.attestation, asset.sha256, signal);
  if (asset.checksums) await authenticateChecksums(asset.checksums, asset.sha256, signal);
  if (asset.repository) await authenticateRepository(asset.repository, asset, signal, download);
  const cached = existsSync(target);
  if (cached && (!lstatSync(target).isFile() || lstatSync(target).isSymbolicLink()))
    throw new Error(`${target}: cached artifact checksum mismatch; remove it and retry installation`);
  const consume = (source: import("node:stream").Readable) =>
    withDownloadStaging(target, async (temporary) => {
      let signature: Awaited<ReturnType<typeof signatureVerifier>> | undefined;
      let failure: unknown;
      try {
        if (asset.signature) {
          // A response may fail while the detached signature is being acquired,
          // before pipeline has attached its error listener. Replay the whole
          // transfer through the existing retry policy if the body was interrupted.
          const failed = (error: Error) => {
            failure = error;
          };
          source.once("error", failed);
          try {
            signature = await signatureVerifier(asset.signature, signal);
            if (failure instanceof Error) throw failure;
          } finally {
            source.off("error", failed);
          }
        }
        const incoming = new DigestStream(options.compressed ?? artifactLimits.compressed, "tool download");
        const output = cached
          ? new Writable({
              write(_chunk, _encoding, callback) {
                callback();
              },
            })
          : createWriteStream(temporary, { flags: "wx", mode: 0o600 });
        const zig = asset.minisign !== undefined ? createZigVerifier(asset.minisign) : undefined;
        if (zig)
          incoming.on("data", (chunk: Buffer) => {
            zig.update(chunk);
          });
        await pipeline([source, incoming, ...(signature ? [signature.relay] : []), output], { signal });
        if (incoming.hash.digest("hex") !== asset.sha256) {
          if (cached) throw new Error(`${target}: cached artifact checksum mismatch; remove it and retry installation`);
          throw new Error(`tool artifact checksum mismatch: ${redact(asset.url)}`);
        }
        zig?.verify();
        await signature?.finish();
        if (asset.attestation?.format === "message-signature")
          await authenticateAttestation(asset.attestation, asset.sha256, signal, cached ? target : temporary);
        if (!cached) renameSync(temporary, target);
        return target;
      } catch (error) {
        failure = error;
        throw error;
      } finally {
        source.destroy();
        await settleNetworkCleanup([() => signature?.cancel()], failure);
      }
    });
  return cached
    ? await consume(createReadStream(target))
    : await withArtifactResponse(asset.url, consume, signal, asset.backupUrls);
}

/** Inspect every member and link before the system extractor sees a private, empty destination. */
export async function extractArchive(
  archive: string,
  destination: string,
  asset: ToolAsset,
  include?: (path: string) => boolean,
  signal?: AbortSignal,
): Promise<string> {
  const limits = toolArchiveLimits(asset);
  const deadline = AbortSignal.timeout(limits.milliseconds);
  const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
  operation.throwIfAborted();
  if (asset.format === "zip")
    return extractZipArchive(archive, destination, asset.strip, limits, asset.zipLinks, undefined, operation);
  if (asset.format === "7z") return extractSevenZip(archive, destination, asset.strip, limits, operation);
  if (asset.format !== "tar") throw new Error("Expected a TAR, ZIP, or 7-Zip archive");
  const windows = process.platform === "win32";
  if (!windows && !include && asset.strip === 1 && asset.tarReader === "stream")
    return extractVerifiedTar(archive, destination, asset, [], operation, limits);
  const headers = await boundTarArchive(archive, limits, operation);
  const tar = windows
    ? join(required(process.env.SystemRoot, "SystemRoot is required to locate Windows tar.exe"), "System32/tar.exe")
    : "tar";
  // Rakudo Star contains extra distributions with colons in their names. Only
  // the compiler and Zef sources are extracted, with the ordinary path rules.
  const allowPosixColon = asset.build === "rakudo" && include !== undefined;
  const members = headers
    .filter((entry) => entry.name !== "." && entry.name !== "./")
    .map((entry) => ({ ...entry, path: archivePath(entry.name, { allowPosixColon }) }));
  const names = members.map(({ path }) => path);
  const key = (name: string) => (windows ? name.toLowerCase() : name);
  if (new Set(names.map(key)).size !== names.length) throw new Error("tool archive contains duplicate paths");
  const links = new Set<string>();
  for (const { name, path, type, linkname } of members) {
    if (type === "file" || type === "directory") continue;
    if (type !== "link" && type !== "symlink") throw new Error("tool archive contains a special file");
    if (!linkname || unsafeArchiveText(linkname) || linkname.startsWith("/"))
      throw new Error("unsafe tool archive link target");
    links.add(key(path));
    const resolved = type === "symlink" ? posix.normalize(posix.join(posix.dirname(name), linkname)) : linkname;
    archivePath(resolved);
    if (asset.strip === 1 && resolved.split("/")[0] !== name.split("/")[0])
      throw new Error("tool archive link escapes its top directory");
  }
  for (const name of names) {
    let parent = posix.dirname(name);
    while (parent !== ".") {
      if (links.has(key(parent))) throw new Error("tool archive entry has a link as its parent");
      parent = posix.dirname(parent);
    }
  }
  const alias = await createWindowsDirectoryAlias(destination, windowsWorkingDirectoryBudget);
  let scratch: string | undefined;
  let failure: unknown;
  try {
    scratch = alias?.directory ?? (include ? mkdtempSync(join(dirname(destination), ".members-")) : undefined);
    const cwd = alias?.path ?? destination;
    const list = include && scratch ? join(scratch, "paths") : undefined;
    if (list && include) {
      const selected = members.filter(({ path }) => include(path));
      for (const { path } of selected) archivePath(path);
      writeFileSync(list, selected.map(({ name }) => name).join("\0") + "\0");
    }
    // Open Windows archives in Node to retain Unicode paths, and tell bsdtar how to interpret member names.
    const input = windows ? createReadStream(archive) : undefined;
    try {
      const result = await captureOwnedChild(
        tar,
        [
          "-xf",
          windows ? "-" : resolve(archive),
          ...(windows ? ["--options=hdrcharset=UTF-8"] : []),
          "--no-same-owner",
          "-C",
          ".",
          // --null also makes GNU tar's names literal.
          ...(list ? ["--no-recursion", "--null", "--files-from", relative(cwd, list)] : []),
        ],
        {
          cwd,
          env: { ...process.env, LC_ALL: "C" },
          signal: operation,
          ...(alias ? { owner: alias.owner } : {}),
          ...(input ? { input } : {}),
          stopDescendantsOnExit: true,
        },
      );
      operation.throwIfAborted();
      const error = processFailure("Extract archive with tar", result, result, { cwd, env: process.env });
      if (error) throw error;
    } finally {
      input?.destroy();
    }
  } catch (error) {
    failure = error;
  }
  await settleCleanup(
    [
      () => {
        if (alias) alias.release();
        else if (scratch) rmSync(scratch, { recursive: true, force: true });
      },
    ],
    failure,
  );
  // Detect dangling/escaping links too; installation is published only after validation.
  const canonicalDestination = realpathSync(destination);
  const verify = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      operation.throwIfAborted();
      const path = join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const pathWithin = relative(canonicalDestination, realpathSync(path));
        if (isAbsolute(pathWithin) || pathWithin === ".." || pathWithin.startsWith(`..${sep}`))
          throw new Error("tool archive link escapes installation");
      } else if (entry.isDirectory()) verify(path);
    }
  };
  verify(destination);
  if (asset.strip === 0) return destination;
  const entries = readdirSync(destination);
  if (
    asset.strip !== 1 ||
    entries.length !== 1 ||
    !lstatSync(join(destination, required(entries[0], "expected entries[0]"))).isDirectory()
  )
    throw new Error("tool archive has an unexpected directory layout");
  return join(destination, required(entries[0], "expected entries[0]"));
}

export async function installAsset(
  directory: string,
  asset: ToolAsset,
  signal?: AbortSignal,
  buildEnvironment?: NodeJS.ProcessEnv,
): Promise<void> {
  assertAssetHost(asset);
  // Installations publish atomically and are then immutable; receipt verification does not change their size.
  await withCacheWriter(
    directory,
    (publish) => installLockedAsset(directory, asset, publish, signal, buildEnvironment),
    {
      mutable: false,
      ...(signal && { signal }),
    },
  );
}

async function installLockedAsset(
  directory: string,
  asset: ToolAsset,
  publish: CachePublisher,
  signal?: AbortSignal,
  buildEnvironment?: NodeJS.ProcessEnv,
): Promise<void> {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error("tool artifact requires a recorded SHA-256 digest");
  if (
    asset.zstdWindowLogMax !== undefined &&
    (!asset.filter ||
      !new URL(asset.url).pathname.endsWith(".zst") ||
      !Number.isSafeInteger(asset.zstdWindowLogMax) ||
      asset.zstdWindowLogMax < zstdWindowLogMinimum ||
      asset.zstdWindowLogMax > zstdWindowLogLimit)
  )
    throw new Error(
      `a filtered Zstandard artifact requires a window limit between ${String(zstdWindowLogMinimum)} and ${String(zstdWindowLogLimit)} (at most ${formatByteCount(2 ** zstdWindowLogLimit)} bytes)`,
    );
  toolArchiveLimits(asset);
  const receipt = join(directory, ".workbench-artifact");
  if (existsSync(receipt)) {
    if (readFileSync(receipt, "utf8").trim() !== asset.sha256)
      throw new Error(`${directory}: tool installation receipt does not match its artifact`);
    if (asset.filter) await verifyFilteredInstallation(directory, { ...asset, filter: asset.filter });
    return;
  }
  if (existsSync(directory)) throw new Error(`${directory}: incomplete or foreign installation; refusing to overwrite`);
  if (asset.build && asset.build !== "lua") reportImageTool(asset.build, "acquire");
  const archive =
    asset.filter && canStreamFilteredArtifact(asset) ? undefined : await download(asset, signal ? { signal } : {});
  mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
  await publish(
    async (staging) => {
      let content = staging;
      if (asset.filter) {
        if (asset.format !== "tar" || ![0, 1].includes(asset.strip))
          throw new Error("streaming filters require a supported tar layout");
        content = await extractFilteredArtifact(
          { ...asset, filter: asset.filter },
          staging,
          {
            ...artifactLimits,
            windowLog: asset.zstdWindowLogMax ?? artifactLimits.windowLog,
          },
          signal,
          archive,
        );
      } else if (asset.format === "binary") {
        const name = archivePath(asset.executable ?? "");
        if (basename(name) !== name) throw new Error("binary tool name must be a filename");
        await pipeline(
          createReadStream(required(archive, "expected verified binary download")),
          new ByteLimit(artifactLimits.file, "tool executable"),
          createWriteStream(join(staging, name), { flags: "wx" }),
          {
            signal: signal
              ? AbortSignal.any([signal, AbortSignal.timeout(artifactLimits.milliseconds)])
              : AbortSignal.timeout(artifactLimits.milliseconds),
          },
        );
        chmodSync(join(staging, name), 0o755);
      } else if (asset.format === "deb") {
        const verified = required(archive, "expected verified Debian package");
        const deadline = AbortSignal.timeout(artifactLimits.milliseconds);
        const operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
        const members = (await executeOwnedTool("ar", ["t", verified], { signal: operation, captureLimit: 16 * 1024 }))
          .trim()
          .split(/\r?\n/);
        if (
          members.length !== 3 ||
          members[0] !== "debian-binary" ||
          !/^control\.tar\.(?:gz|xz|zst)$/.test(members[1] ?? "") ||
          !/^data\.tar\.(?:gz|xz|zst)$/.test(members[2] ?? "")
        )
          throw new Error("unsupported Debian package layout");
        const data = required(members[2], "missing Debian payload");
        await executeOwnedTool("ar", ["x", verified, data], { cwd: staging, signal: operation });
        const payload = join(staging, "payload");
        mkdirSync(payload);
        // Runtime packages need their library directory and licenses, not documentation links into other packages.
        const library = archivePath(asset.bin);
        content = await extractArchive(
          join(staging, data),
          payload,
          { ...asset, format: "tar" },
          (name) =>
            name === library || name.startsWith(`${library}/`) || /^usr\/share\/doc\/[^/]+\/copyright$/.test(name),
          operation,
        );
      } else
        content = await extractArchive(
          required(archive, "expected verified archive download"),
          staging,
          asset,
          asset.build === "rakudo" ? rakudoStarSource : undefined,
          signal,
        );
      if (asset.build === "lua") {
        content = await buildLua(
          content,
          staging,
          runtimeBuildCommands(signal ?? new AbortController().signal),
          buildEnvironment,
        );
      } else if (asset.build) {
        const build = {
          ruby: buildRuby,
          php: buildPhp,
          perl: buildPerl,
          rakudo: buildRakudo,
          erlang: buildErlang,
          ghc: installGhcBindist,
        }[asset.build];
        content = await build(
          content,
          staging,
          directory,
          runtimeBuildCommands(signal ?? new AbortController().signal),
        );
      }
      if (asset.phpExtensions) {
        if (process.platform !== "win32" || asset.phpExtensions.some((name) => !/^[a-z]+$/.test(name)))
          throw new Error("invalid native PHP extension configuration");
        writeFileSync(
          join(content, "php.ini"),
          [
            `extension_dir="${join(directory, "ext").replaceAll("\\", "/")}"`,
            ...asset.phpExtensions.map((name) => `extension=${name}`),
            "",
          ].join("\n"),
        );
      }
      if (!existsSync(resolve(content, asset.bin))) throw new Error("tool archive is missing its executable directory");
      writeFileSync(join(content, ".workbench-artifact"), `${asset.sha256}\n`);
      return relative(staging, content).split(sep).join("/") || ".";
    },
    { mode: "create", externalWriters: asset.format !== "binary" || asset.build !== undefined },
  );
}
