import { captureOwnedChild } from "../runtime/owned-child.mjs";
import { createWindowsDirectoryAlias } from "../runtime/windows-directory-alias.js";
import type { ProcessLock } from "../storage/process-lock.js";
import { settleNetworkCleanup } from "./acquisition/network-retry.mts";
import { execute } from "./tool-execution.js";
import { archivePath, unsafeArchiveText } from "./acquisition/archive-paths.js";
import { boundTarArchive, extractZipArchive } from "./acquisition/archive-extraction.js";
import { required } from "../runtime/invariants.js";
import { randomUUID } from "node:crypto";
import { withCacheLock } from "../storage/cache-lock.js";
import { formatByteCount } from "../runtime/byte-size.js";
import { redact } from "../diagnostics/diagnostics.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import {
  chmodSync,
  closeSync,
  createReadStream,
  createWriteStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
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
import { extractFilteredArtifact, verifyFilteredInstallation } from "./filtered-artifacts.js";
import type { ArchiveFilter } from "./acquisition/artifact-policy.js";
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
import { buildRuby, buildPhp, buildPerl } from "../artifacts/runtime-builds.js";
import { reportImageTool } from "../artifacts/image-tool-progress.mjs";
import { extractSevenZip } from "./seven-zip.js";
import { authenticateRepository, type AptRepository } from "./acquisition/artifact-repositories.js";
import { assertAssetHost } from "./tool-host.js";
import { recoverCacheAssetLock, recoverCacheDestination, withCacheInstallation } from "../storage/cache-operations.js";

const zstdWindowLogMinimum = 10;
const zstdWindowLogLimit = 30;

export interface ToolAsset extends ArtifactSource {
  sha256: string;
  format: "tar" | "zip" | "7z" | "binary" | "deb";
  strip: number;
  bin: string;
  executable?: string;
  build?: "ruby" | "php" | "perl";
  phpExtensions?: string[];
  glibcMinimum?: string;
  filter?: ArchiveFilter;
  signature?: ArtifactSignature;
  checksums?: SignedChecksums;
  authenticationUnavailable?: { reason: string; source: string; checked: string };
  repository?: AptRepository;
  attestation?: ArtifactAttestation;
  zstdWindowLogMax?: number;
  archiveLimits?: { entries: number };
  zipLinks?: Record<string, string>;
}

export function toolDownloadPath(asset: Pick<ToolAsset, "sha256" | "url">): string {
  return join(userDirectory("cache"), "downloads", `${asset.sha256}-${basename(new URL(asset.url).pathname)}`);
}

/** Redirects never downgrade transport. Content is verified before extraction or execution. */
export async function download(
  asset: Pick<ToolAsset, "url" | "backupUrls" | "sha256" | "attestation" | "signature" | "checksums" | "repository">,
  options: { signal?: AbortSignal; compressed?: number } = {},
): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(asset.sha256)) throw new Error("tool artifact requires a recorded SHA-256 digest");
  artifactSourceUrls(asset.url, asset.backupUrls);
  const target = toolDownloadPath(asset);
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.partial`;
  const deadline = AbortSignal.timeout(artifactLimits.milliseconds);
  const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
  if (asset.attestation && !asset.attestation.format)
    await authenticateAttestation(asset.attestation, asset.sha256, signal);
  if (asset.checksums) await authenticateChecksums(asset.checksums, asset.sha256, signal);
  if (asset.repository) await authenticateRepository(asset.repository, asset, signal, download);
  const cached = existsSync(target);
  if (cached && (!lstatSync(target).isFile() || lstatSync(target).isSymbolicLink()))
    throw new Error(`${target}: cached artifact checksum mismatch; remove it and retry installation`);
  const consume = async (source: import("node:stream").Readable) => {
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
      await pipeline([source, incoming, ...(signature ? [signature.relay] : []), output], { signal });
      if (incoming.hash.digest("hex") !== asset.sha256) {
        if (cached) throw new Error(`${target}: cached artifact checksum mismatch; remove it and retry installation`);
        throw new Error(`tool artifact checksum mismatch: ${redact(asset.url)}`);
      }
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
      await settleNetworkCleanup(
        [
          () => signature?.cancel(),
          () => {
            rmSync(temporary, { force: true });
          },
        ],
        failure,
      );
    }
  };
  return cached
    ? await consume(createReadStream(target))
    : await withArtifactResponse(asset.url, consume, signal, asset.backupUrls);
}

// tar quotes non-ASCII bytes under the C locale (for example, Go's Unicode test fixtures).
// Decode octal runs before path validation; control bytes and backslashes remain forbidden.
function archiveListing(value: string): string {
  return value.replace(/(?:\\[0-7]{3})+/g, (run) =>
    new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.from(
        required(run.match(/[0-7]{3}/g), "expected run.match(/[0-7]{3}/g)").map((byte) => Number.parseInt(byte, 8)),
      ),
    ),
  );
}

/** Inspect every member and link before the system extractor sees a private, empty destination. */
export async function extractArchive(
  archive: string,
  destination: string,
  asset: ToolAsset,
  include?: (path: string) => boolean,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  const limits = { ...artifactLimits, entries: asset.archiveLimits?.entries ?? artifactLimits.entries };
  if (asset.format === "zip")
    return extractZipArchive(archive, destination, asset.strip, limits, asset.zipLinks, undefined, signal);
  if (asset.format === "7z") return extractSevenZip(archive, destination, asset.strip, limits);
  await boundTarArchive(archive, limits, signal);
  const windows = process.platform === "win32";
  if (windows && !process.env.SystemRoot) throw new Error("SystemRoot is required to locate Windows tar.exe");
  const tar = windows
    ? join(required(process.env.SystemRoot, "expected process.env.SystemRoot"), "System32/tar.exe")
    : "tar";
  // bsdtar otherwise interprets UTF-8 ustar names using the Windows ANSI code page.
  const runTar = async (mode: string, args: string[], options: Parameters<typeof execute>[2], owner?: ProcessLock) => {
    const invocation = windows ? [mode, "-", "--options=hdrcharset=UTF-8", ...args] : [mode, resolve(archive), ...args];
    if (signal) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(limits.milliseconds)]);
      deadline.throwIfAborted();
      const input = windows ? createReadStream(archive) : undefined;
      try {
        const result = await captureOwnedChild(
          tar,
          invocation,
          {
            cwd: options?.cwd ?? process.cwd(),
            env: { ...process.env, LC_ALL: "C" },
            signal: deadline,
            ...(owner ? { owner, stopDescendantsOnExit: true } : {}),
            ...(input ? { input } : {}),
          },
          options?.maxBuffer,
        );
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(`Could not extract archive with tar: ${result.stderr.trim()}`);
        return result.stdout;
      } finally {
        input?.destroy();
      }
    }
    if (!windows) return execute(tar, invocation, options);
    // Windows tar interprets archive filename arguments using the active code page. Open the path in Node.
    const input = openSync(archive, "r");
    try {
      return execute(tar, invocation, { ...options, stdin: input });
    } finally {
      closeSync(input);
    }
  };
  const members = archiveListing(
    await runTar("-tf", [], {
      timeout: limits.milliseconds,
      capture: true,
      maxBuffer: 128 * 1024 * 1024,
    }),
  )
    .trim()
    .split(/\r?\n/)
    .filter((member) => member !== "." && member !== "./");
  const names = members.map((member) => archivePath(member));
  const key = (name: string) => (process.platform === "win32" ? name.toLowerCase() : name);
  if (new Set(names.map(key)).size !== names.length) throw new Error("tool archive contains duplicate paths");
  const links = new Set<string>();
  const listing = archiveListing(
    await runTar("-tvf", [], {
      timeout: limits.milliseconds,
      capture: true,
      maxBuffer: 128 * 1024 * 1024,
    }),
  );
  for (const line of listing.split(/\r?\n/)) {
    if (line) {
      if (!/^[dlh-]/.test(line)) throw new Error("tool archive contains a special file");
      if (/^[lh]/.test(line)) {
        const separator = line.startsWith("l") ? " -> " : " link to ";
        const index = line.lastIndexOf(separator);
        if (index < 0) throw new Error("cannot verify tool archive link");
        const target = line.slice(index + separator.length);
        if (!target || unsafeArchiveText(target) || target.startsWith("/"))
          throw new Error("unsafe tool archive link target");
        const member = members.find((name) => line.slice(0, index).endsWith(` ${name}`));
        if (!member) throw new Error("cannot identify tool archive link");
        links.add(key(archivePath(member)));
        const resolved = line.startsWith("l") ? posix.normalize(posix.join(posix.dirname(member), target)) : target;
        archivePath(resolved);
        if (asset.strip === 1 && resolved.split("/")[0] !== member.split("/")[0])
          throw new Error("tool archive link escapes its top directory");
      }
    }
  }
  for (const name of names) {
    let parent = posix.dirname(name);
    while (parent !== ".") {
      if (links.has(key(parent))) throw new Error("tool archive entry has a link as its parent");
      parent = posix.dirname(parent);
    }
  }
  // CreateProcessW's working directory limit includes a backslash and terminator.
  const alias = await createWindowsDirectoryAlias(destination, 258);
  let scratch: string | undefined;
  let failure: unknown;
  try {
    scratch = alias?.directory ?? (include ? mkdtempSync(join(dirname(destination), ".members-")) : undefined);
    const cwd = alias?.path ?? destination;
    const list = include && scratch ? join(scratch, "paths") : undefined;
    if (list) writeFileSync(list, members.filter((member) => include?.(archivePath(member))).join("\0") + "\0");
    await runTar(
      "-xf",
      [
        "--no-same-owner",
        "-C",
        ".",
        // --null also makes GNU tar's names literal; BSD tar does not support --verbatim-files-from.
        ...(list ? ["--no-recursion", "--null", "--files-from", relative(cwd, list)] : []),
      ],
      { timeout: limits.milliseconds, cwd },
      alias?.owner,
    );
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
      signal?.throwIfAborted();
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

export async function installAsset(directory: string, asset: ToolAsset): Promise<void> {
  assertAssetHost(asset);
  recoverCacheAssetLock(directory);
  // Installations publish atomically and are then immutable; receipt verification does not change their size.
  await withCacheLock(directory, () => installLockedAsset(directory, asset), undefined, undefined, { mutable: false });
}

async function installLockedAsset(directory: string, asset: ToolAsset): Promise<void> {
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
  if (
    asset.archiveLimits &&
    (!Number.isSafeInteger(asset.archiveLimits.entries) ||
      asset.archiveLimits.entries < 1 ||
      asset.archiveLimits.entries > 400_000)
  )
    throw new Error("artifact entry override must be between 1 and 400,000");
  const receipt = join(directory, ".workbench-artifact");
  await recoverCacheDestination(directory);
  if (existsSync(receipt)) {
    if (readFileSync(receipt, "utf8").trim() !== asset.sha256)
      throw new Error(`${directory}: tool installation receipt does not match its artifact`);
    if (asset.filter) await verifyFilteredInstallation(directory, { ...asset, filter: asset.filter });
    return;
  }
  if (existsSync(directory)) throw new Error(`${directory}: incomplete or foreign installation; refusing to overwrite`);
  if (asset.build) reportImageTool(asset.build, "acquire");
  const archive = asset.filter ? undefined : await download(asset);
  mkdirSync(dirname(directory), { recursive: true, mode: 0o700 });
  await withCacheInstallation(directory, asset.format !== "binary" || asset.build !== undefined, async (staging) => {
    let content = staging;
    if (asset.filter) {
      if (asset.format !== "tar" || ![0, 1].includes(asset.strip))
        throw new Error("streaming filters require a supported tar layout");
      content = await extractFilteredArtifact({ ...asset, filter: asset.filter }, staging, {
        ...artifactLimits,
        windowLog: asset.zstdWindowLogMax ?? artifactLimits.windowLog,
      });
    } else if (asset.format === "binary") {
      const name = archivePath(asset.executable ?? "");
      if (basename(name) !== name) throw new Error("binary tool name must be a filename");
      await pipeline(
        createReadStream(required(archive, "expected verified binary download")),
        new ByteLimit(artifactLimits.file, "tool executable"),
        createWriteStream(join(staging, name), { flags: "wx" }),
        { signal: AbortSignal.timeout(artifactLimits.milliseconds) },
      );
      chmodSync(join(staging, name), 0o755);
    } else if (asset.format === "deb") {
      const verified = required(archive, "expected verified Debian package");
      const members = execute("ar", ["t", verified], { capture: true, timeout: artifactLimits.milliseconds })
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
      execute("ar", ["x", verified, data], { cwd: staging, timeout: artifactLimits.milliseconds });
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
      );
    } else content = await extractArchive(required(archive, "expected verified archive download"), staging, asset);
    if (asset.build === "ruby") content = buildRuby(content, staging, directory, execute);
    if (asset.build === "php") content = buildPhp(content, staging, directory, execute);
    if (asset.build === "perl") content = buildPerl(content, staging, directory, execute);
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
    try {
      renameSync(content, directory);
    } catch (error) {
      if (!existsSync(receipt) || readFileSync(receipt, "utf8").trim() !== asset.sha256) throw error;
      if (asset.filter) await verifyFilteredInstallation(directory, { ...asset, filter: asset.filter });
    }
  });
}
