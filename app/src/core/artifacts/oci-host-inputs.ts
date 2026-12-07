import { createReadStream, createWriteStream } from "node:fs";
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, posix } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import tar from "tar-stream";
import { archiveDecoder, transferArchive } from "../toolchains/acquisition/artifact-decoders.js";
import { archivePath } from "../toolchains/acquisition/archive-paths.js";
import { artifactLimits, DigestStream, TarGuard } from "../toolchains/acquisition/artifact-streams.js";
import { InvalidInput } from "../runtime/input-errors.js";
import {
  ociCacheRoot as cachePrefix,
  rawLayerLimit,
  ociMetadataParents,
  type OciDirectoryMetadata,
  type StagedOciLayout,
} from "./oci-archive-layout.js";
import type { ComponentFile } from "./component-manifests.js";

const limits = {
  ...artifactLimits,
  decompressed: rawLayerLimit,
  retained: 16 * 1024 ** 3,
  entries: 500_000,
};

/** Compose selected cache paths without following links through the layer overlay. */
export async function stageOciCache(
  layout: StagedOciLayout,
  cache: string,
  paths: readonly string[],
  signal: AbortSignal,
  inventory?: { parents: Map<string, OciDirectoryMetadata> },
): Promise<Exclude<ComponentFile, { type: "directory" }>[]> {
  const cacheParents = inventory?.parents;
  const roots = paths.map((name) => `${cachePrefix}/${archivePath(name)}`);
  const containsInput = (path: string) =>
    path === "." || roots.some((root) => path === root || root.startsWith(path + "/") || path.startsWith(root + "/"));
  const input = (path: string) => roots.some((root) => path === root || path.startsWith(root + "/"));
  const relative = (path: string) => path.slice(cachePrefix.length + 1);
  await mkdir(cache, { mode: 0o700 });
  let retained = 0;
  const stored = new Map<string, Exclude<ComponentFile, { type: "directory" }>>();
  const discardFile = async (path: string) => {
    const file = stored.get(path);
    if (!file) return;
    await rm(join(cache, relative(path)), { force: true });
    stored.delete(path);
    if (file.type === "file") retained -= file.bytes;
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
    const files = new Map<
      string,
      | { temporary: string; file: Extract<ComponentFile, { type: "file" }> }
      | { file: Extract<ComponentFile, { type: "symlink" | "hardlink" }> }
    >();
    const directories = new Set<string>();
    const parents = cacheParents && new Map<string, OciDirectoryMetadata>();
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
          if (parents && ociMetadataParents.some((parent) => parent === path))
            parents.set(path, { mode: entry.header.mode & 0o7777, uid: entry.header.uid, gid: entry.header.gid });
          entry.resume();
          continue;
        }
        if (!input(path)) throw new InvalidInput(`OCI cache ancestor is not a directory: ${path}`);
        const type = entry.header.type;
        if (type === "symlink" || type === "link") {
          const target = entry.header.linkname;
          const resolved = type === "link" ? archivePath(target) : posix.normalize(posix.join(parent, target));
          if (
            !target ||
            target.startsWith("/") ||
            !input(resolved) ||
            archivePath(resolved) !== resolved ||
            entry.header.size !== 0
          )
            throw new InvalidInput(`OCI cache link escapes its selected payload: ${path}`);
          files.set(path, {
            file: {
              path: relative(path),
              type: type === "link" ? "hardlink" : "symlink",
              mode: entry.header.mode & 0o777,
              target: type === "link" ? relative(resolved) : target,
            },
          });
          entry.resume();
          continue;
        }
        if (type !== "file") throw new InvalidInput(`OCI native input is not a regular file: ${path}`);
        const size = entry.header.size;
        if (!Number.isSafeInteger(size) || size < 0 || size > limits.file || (bytes += size) > limits.retained)
          throw new InvalidInput("OCI native layer exceeds its input byte limit");
        const output = join(temporary, String(files.size));
        const mode = entry.header.mode & 0o777;
        const measured = new DigestStream(size, "OCI native input");
        // Signing needs only the bytes of installation receipts. Zero-length
        // placeholders let the same overlay and link checks run for both modes.
        if (inventory && name !== ".workbench-artifact") {
          await pipeline(
            entry,
            measured,
            new Writable({
              write(_data, _encoding, done) {
                done();
              },
            }),
            { signal },
          );
          await writeFile(output, "", { flag: "wx", mode });
        } else await pipeline(entry, measured, createWriteStream(output, { flags: "wx", mode }), { signal });
        if (measured.bytes !== size) throw new InvalidInput("Incomplete OCI native input: " + path);
        files.set(path, {
          temporary: output,
          file: {
            type: "file",
            path: relative(path),
            bytes: size,
            mode,
            sha256: measured.hash.digest("hex"),
          },
        });
      }
      await transfer;
      if (`sha256:${digest.hash.digest("hex")}` !== layer.diffID)
        throw new InvalidInput("OCI layer does not match the verified image filesystem digest");
      if (removed.size || opaque.size) {
        const hidden = (path: string) => {
          let covered = removed.has(path);
          for (let parent = posix.dirname(path); !covered; parent = posix.dirname(parent)) {
            covered = removed.has(parent) || opaque.has(parent);
            if (parent === ".") break;
          }
          return covered;
        };
        for (const path of stored.keys()) {
          if (hidden(path)) await discardFile(path);
        }
        if (cacheParents) for (const path of cacheParents.keys()) if (hidden(path)) cacheParents.delete(path);
      }
      if (cacheParents && parents) for (const [path, permissions] of parents) cacheParents.set(path, permissions);
      for (const path of directories) {
        await discardFile(path);
        await mkdir(join(cache, relative(path)), { recursive: true, mode: 0o700 });
      }
      for (const [path, entry] of files) {
        const { file } = entry;
        await discardFile(path);
        for (let parent = posix.dirname(path); input(parent); parent = posix.dirname(parent)) await discardFile(parent);
        if (file.type === "file") retained += file.bytes;
        if (retained > limits.retained || stored.size >= limits.entries)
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
        if ("temporary" in entry) {
          await rename(entry.temporary, target);
          await chmod(target, file.mode);
        }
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
  if (!retained) throw new InvalidInput("OCI host import requires the selected payload under /opt/workbench/cache");
  for (const [path, entry] of stored) {
    if (entry.type !== "hardlink") continue;
    const target = stored.get(`${cachePrefix}/${entry.target}`);
    if (target?.type !== "file" || target.mode !== entry.mode)
      throw new InvalidInput(`OCI cache hard link has no compatible regular target: ${path}`);
    await link(join(cache, entry.target), join(cache, entry.path));
  }
  for (const entry of stored.values())
    if (entry.type === "symlink") await symlink(entry.target, join(cache, entry.path));
  const prefix = (await realpath(cache)) + "/";
  for (const entry of stored.values()) {
    if (entry.type !== "symlink") continue;
    const resolved = await realpath(join(cache, entry.path));
    if (!resolved.startsWith(prefix) || !input(`${cachePrefix}/${resolved.slice(prefix.length)}`))
      throw new InvalidInput(`OCI cache symbolic link escapes its selected payload: ${entry.path}`);
  }
  const usedRoots = new Set([...stored.keys()].map((path) => relative(path).split("/")[0]));
  for (const root of await readdir(cache)) if (!usedRoots.has(root)) await rm(join(cache, root), { recursive: true });
  return [...stored.values()].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}
