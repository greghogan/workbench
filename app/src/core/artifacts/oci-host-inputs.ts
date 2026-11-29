import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { pipeline } from "node:stream/promises";
import tar from "tar-stream";
import { archiveDecoder, transferArchive } from "../toolchains/acquisition/artifact-decoders.js";
import { archivePath } from "../toolchains/acquisition/archive-paths.js";
import { artifactLimits, DigestStream, TarGuard } from "../toolchains/acquisition/artifact-streams.js";
import { InvalidInput } from "../runtime/input-errors.js";
import { nativeArchiveRoots } from "./native-archive.js";
import type { StagedOciLayout } from "./oci-archive-layout.js";

const cachePrefix = "opt/workbench/cache";
const limits = {
  ...artifactLimits,
  decompressed: 32 * 1024 ** 3,
  retained: 16 * 1024 ** 3,
  entries: 500_000,
};

interface HostFile {
  path: string;
  mode: number;
  size: number;
  sha256: string;
}

type NativeArchiveKind = "toolchain" | "development";

/** Compose only the original download, proof and dependency paths the native installer consumes. */
export async function stageOciHostInputs(
  layout: StagedOciLayout,
  cache: string,
  kind: NativeArchiveKind,
  signal: AbortSignal,
): Promise<HostFile[]> {
  const roots = nativeArchiveRoots(kind).map((name) => `${cachePrefix}/${name}`);
  const containsInput = (path: string) =>
    path === "." || roots.some((root) => path === root || root.startsWith(path + "/") || path.startsWith(root + "/"));
  const input = (path: string) => roots.some((root) => path === root || path.startsWith(root + "/"));
  const relative = (path: string) => path.slice(cachePrefix.length + 1);
  await mkdir(cache, { mode: 0o700 });
  let retained = 0;
  const stored = new Map<string, HostFile>();
  const discardFile = async (path: string) => {
    const file = stored.get(path);
    if (!file) return;
    await rm(join(cache, relative(path)), { force: true });
    stored.delete(path);
    retained -= file.size;
  };

  for (const layer of layout.layers) {
    const temporary = await mkdtemp(join(cache, ".layer-"));
    const parser = tar.extract();
    const digest = new DigestStream(limits.decompressed, "OCI filesystem layer");
    const transfer = transferArchive(
      createReadStream(layer.path),
      parser,
      (operation) => archiveDecoder(layer.suffix, operation, limits.windowLog),
      signal,
      [],
      [digest, new TarGuard(limits)],
    );
    void transfer.catch(() => undefined);
    const removed = new Set<string>();
    const opaque = new Set<string>();
    const files = new Map<string, { temporary: string; file: HostFile }>();
    const directories = new Set<string>();
    const seen = new Set<string>();
    let bytes = 0;
    try {
      for await (const entry of parser) {
        if (entry.header.name === "." || entry.header.name === "./") {
          if (entry.header.type !== "directory") throw new InvalidInput("Invalid OCI layer root");
          entry.resume();
          continue;
        }
        // Unrelated image paths can use valid OCI names the native archive deliberately excludes.
        const normalized = posix.normalize(entry.header.name).replace(/^\/+|\/$/g, "");
        const name = posix.basename(normalized);
        const location = posix.dirname(normalized);
        const affected =
          name === ".wh..wh..opq"
            ? location
            : name.startsWith(".wh.")
              ? posix.join(location, name.slice(4))
              : normalized;
        if (!containsInput(affected)) {
          entry.resume();
          continue;
        }
        const path = archivePath(entry.header.name);
        const base = posix.basename(path);
        const parent = posix.dirname(path);
        if (base === ".wh..wh..opq" && containsInput(parent)) {
          opaque.add(parent);
          if (entry.header.type !== "file" || entry.header.size !== 0)
            throw new InvalidInput("Invalid opaque OCI directory marker");
          entry.resume();
          continue;
        }
        if (base.startsWith(".wh.") && containsInput(posix.join(parent, base.slice(4)))) {
          removed.add(posix.join(parent, base.slice(4)));
          if (entry.header.type !== "file" || entry.header.size !== 0)
            throw new InvalidInput("Invalid OCI removal marker");
          entry.resume();
          continue;
        }
        if (!containsInput(path)) {
          entry.resume();
          continue;
        }
        if (seen.has(path) || seen.size >= limits.entries)
          throw new InvalidInput("OCI layer contains duplicate or excessive native inputs");
        seen.add(path);
        if (entry.header.type === "directory") {
          if (input(path)) directories.add(path);
          entry.resume();
          continue;
        }
        if (!input(path) || roots.includes(path) || entry.header.type !== "file")
          throw new InvalidInput(`OCI native input is not a regular file: ${path}`);
        const size = entry.header.size;
        if (!Number.isSafeInteger(size) || size < 0 || size > limits.file || (bytes += size) > limits.retained)
          throw new InvalidInput("OCI native layer exceeds its input byte limit");
        const output = join(temporary, String(files.size));
        const mode = 0o600 | (entry.header.mode & 0o100);
        const measured = new DigestStream(size, "OCI native input");
        await pipeline(entry, measured, createWriteStream(output, { flags: "wx", mode }), { signal });
        files.set(path, { temporary: output, file: { path, size, mode, sha256: measured.hash.digest("hex") } });
      }
      await transfer;
      if (`sha256:${digest.hash.digest("hex")}` !== layer.diffID)
        throw new InvalidInput("OCI layer does not match the verified image filesystem digest");
      if (removed.size || opaque.size)
        for (const path of stored.keys()) {
          let covered = removed.has(path);
          for (let parent = posix.dirname(path); !covered; parent = posix.dirname(parent)) {
            covered = removed.has(parent) || opaque.has(parent);
            if (parent === ".") break;
          }
          if (covered) await discardFile(path);
        }
      for (const path of directories) {
        await discardFile(path);
        await mkdir(join(cache, relative(path)), { recursive: true, mode: 0o700 });
      }
      for (const [path, { file, temporary }] of files) {
        await discardFile(path);
        for (let parent = posix.dirname(path); input(parent); parent = posix.dirname(parent)) await discardFile(parent);
        if ((retained += file.size) > limits.retained || stored.size >= limits.entries)
          throw new InvalidInput("OCI native inputs exceed their retained limits");
        const target = join(cache, relative(path));
        const existing = await lstat(target).catch((error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          return undefined;
        });
        if (existing?.isDirectory()) {
          for (const child of stored.keys()) if (child.startsWith(path + "/")) await discardFile(child);
          await rm(target, { recursive: true });
        }
        await mkdir(dirname(target), { recursive: true, mode: 0o700 });
        await rename(temporary, target);
        await chmod(target, file.mode);
        stored.set(path, file);
      }
    } catch (error) {
      parser.destroy(error as Error);
      await transfer.catch(() => undefined);
      throw error;
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }
  if (!retained)
    throw new InvalidInput("OCI host import requires the original downloads and proofs under /opt/workbench/cache");
  const usedRoots = new Set([...stored.keys()].map((path) => relative(path).split("/")[0]));
  for (const root of await readdir(cache)) if (!usedRoots.has(root)) await rm(join(cache, root), { recursive: true });
  return [...stored.values()].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}
