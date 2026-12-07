import { link, lstat, mkdir, opendir, readlink, rename, symlink } from "node:fs/promises";
import { basename, dirname, join, posix, relative, sep } from "node:path";
import { readLanguageRoots } from "../projects/project-configuration.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { hashFileAsync, readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { records, strings } from "../runtime/values.mjs";
import { withCacheInstallation } from "../storage/cache-operations.js";
import { withCacheLocksSync } from "../storage/cache-lock.js";
import { invalidateCacheSize } from "../storage/cache-size.js";
import { userDirectory } from "../storage/storage.js";
import { nativeArtifactDownloads } from "../toolchains/native/native-tools.js";
import { assertAssetHost } from "../toolchains/tool-host.js";
import type { OciDirectoryMetadata, StagedOciLayout } from "./oci-archive-layout.js";
import type { offlineProfile } from "./offline-profiles.js";
import type { PublisherSigningPolicy } from "./publisher-signatures.mts";
import {
  canonicalJson,
  componentDirectory,
  componentIndexName,
  signComponentIndex,
  verifyComponentIndex,
  type ComponentIdentity,
  type ComponentManifest,
} from "./component-manifests.js";
import { stageOciCache } from "./oci-host-inputs.js";
import { portableOciDevelopmentRoots as dependencyRoots } from "./dependency-inventory.js";

const componentMetadata = [componentDirectory, componentIndexName, componentIndexName + ".sig"];
type NativeImageProfile = ReturnType<typeof offlineProfile>;

function imageTools(root: string, profile: NativeImageProfile, target: string) {
  const paths = profile.offline.paths ?? readLanguageRoots(root).map(({ path }) => path);
  const cache = userDirectory("cache");
  return new Map(
    nativeArtifactDownloads(root, paths, profile.toolchain, target)
      // Source builds may encode both the image's userspace ABI and its installation prefix.
      .filter(({ asset }) => asset.build === undefined)
      .map((tool) => [relative(cache, tool.destination).split(sep).join("/"), tool]),
  );
}

function inside(path: string, root: string) {
  return path === root || path.startsWith(root + "/");
}

export async function signOciComponents(
  root: string,
  profile: NativeImageProfile,
  identity: ComponentIdentity,
  revision: string,
  layout: StagedOciLayout,
  payload: string,
  metadata: string,
  policy: PublisherSigningPolicy,
  signal: AbortSignal,
) {
  const tools = imageTools(root, profile, identity.target);
  const paths = [...tools.keys(), ...(identity.kind === "development" ? dependencyRoots : [])];
  const cacheParents = new Map<string, OciDirectoryMetadata>();
  const files = await stageOciCache(layout, payload, paths, signal, cacheParents);
  const components = new Map<string, ComponentManifest & { roots: string[] }>();
  const idsByTool = new Map<string, Set<string>>();
  const dependenciesByComponent = new Map<string, readonly string[]>();
  for (const [location, { tool, version, url, sha256, dependencies }] of tools) {
    const entries = files.filter(({ path }) => inside(path, location));
    if (!entries.length)
      throw new InvalidInput(`The image is missing its selected portable tool '${tool}' at ${location}`);
    if (
      readBoundedFile(join(payload, location, ".workbench-artifact"), 256, "tool installation receipt")
        .toString()
        .trim() !== sha256
    )
      throw new InvalidInput(`Installed tool '${tool}' does not match its declared download`);
    const id = `${tool}-${sha256.slice(0, 16)}`;
    const previous = components.get(id);
    if (previous) {
      previous.roots.push(location);
      previous.files.push(...entries);
      continue;
    }
    components.set(id, {
      id,
      version,
      payload: "installed",
      roots: [location],
      downloads: [{ name: basename(new URL(url).pathname), sha256 }],
      files: entries,
      requires: [],
    });
    dependenciesByComponent.set(id, dependencies);
    const ids = idsByTool.get(tool) ?? new Set<string>();
    ids.add(id);
    idsByTool.set(tool, ids);
  }
  for (const [id, component] of components)
    for (const tool of dependenciesByComponent.get(id) ?? []) component.requires.push(...(idsByTool.get(tool) ?? []));
  const dependencies = files.filter(({ path }) => dependencyRoots.some((directory) => inside(path, directory)));
  if (dependencies.length) {
    const roots = [...new Set(dependencies.map(({ path }) => path.split("/")[0] ?? ""))];
    components.set("project-dependencies", {
      id: "project-dependencies",
      payload: "installed",
      roots,
      downloads: [],
      files: dependencies,
      requires: [],
    });
  }
  await mkdir(metadata, { mode: 0o700 });
  await signComponentIndex(metadata, identity, revision, [...components.values()], policy, signal);
  return cacheParents;
}

export async function importOciComponents(
  root: string,
  profile: NativeImageProfile,
  identity: ComponentIdentity,
  layout: StagedOciLayout,
  scratch: string,
  policy: PublisherSigningPolicy,
  signal: AbortSignal,
  selected?: readonly string[],
) {
  const metadata = join(scratch, "component-metadata");
  await stageOciCache(layout, metadata, componentMetadata, signal);
  const { manifests, files: expected } = await verifyComponentIndex(metadata, identity, policy, signal, selected);
  const tools = imageTools(root, profile, identity.target);
  const paths = new Set<string>();
  for (const [id, manifest] of manifests) {
    if (manifest.payload !== "installed") throw new InvalidInput("OCI host import requires installed component files");
    const roots = strings(manifest.roots, "Missing OCI component roots");
    if (!roots.length) throw new InvalidInput(`Component '${id}' has no installation root`);
    for (const path of roots) {
      if (paths.has(path)) throw new InvalidInput(`Duplicate component installation root '${path}'`);
      const tool = tools.get(path);
      if (tool) {
        assertAssetHost(tool.asset);
        const downloads = records(manifest.downloads, "Missing original OCI component downloads");
        if (
          manifest.version !== tool.version ||
          !downloads.some(({ name, sha256 }) => name === basename(new URL(tool.url).pathname) && sha256 === tool.sha256)
        )
          throw new InvalidInput(`Component '${id}' does not match the host's pinned tool`);
      } else if (id !== "project-dependencies" || identity.kind !== "development" || !dependencyRoots.includes(path))
        throw new InvalidInput(`Component '${id}' does not match a portable installation in this profile`);
      paths.add(path);
    }
  }
  const staged = join(scratch, "selected-inputs");
  const actual = await stageOciCache(layout, staged, [...paths], signal);
  if (
    actual.length !== expected.size ||
    actual.some((entry) => canonicalJson(expected.get(entry.path) ?? null) !== canonicalJson(entry))
  )
    throw new StateConflict("OCI installed files do not match the signed component inventory");
  const installations = [...paths].sort().map((path) => ({
    path,
    tool: tools.get(path),
    destination: ownedPath(userDirectory("cache"), path),
    entries: actual.filter((entry) => inside(entry.path, path)),
  }));
  for (const { path, tool, entries } of installations) {
    if (
      tool &&
      readBoundedFile(join(staged, path, ".workbench-artifact"), 256, "tool installation receipt")
        .toString()
        .trim() !== tool.sha256
    )
      throw new InvalidInput(`Component '${tool.tool}' has a different original download digest`);
    for (const entry of entries) {
      if (entry.type !== "hardlink" && entry.type !== "symlink") continue;
      const target = entry.type === "hardlink" ? entry.target : posix.join(posix.dirname(entry.path), entry.target);
      if (!inside(target, path)) throw new InvalidInput(`Component link crosses installation roots: ${entry.path}`);
    }
  }
  for (const { destination } of installations) await mkdir(dirname(destination), { recursive: true, mode: 0o700 });

  const cache = userDirectory("cache");
  // Hold the complete destination set while checking conflicts and publishing each installation.
  await withCacheLocksSync(
    installations.map(({ destination }) => destination),
    async () => {
      const missingRoots = [];
      const missingFiles: typeof actual = [];
      for (const { path, destination, tool, entries } of installations) {
        signal.throwIfAborted();
        const present = await cacheStat(destination);
        if (!present) {
          missingRoots.push({ path, destination });
          continue;
        }
        if (!present.isDirectory()) throw new StateConflict(`Cache installation is not a directory: ${destination}`);
        if (tool) await verifyToolInventory(destination, path, new Set(entries.map((entry) => entry.path)), signal);
        for (const entry of entries) {
          const file = cacheEntryPath(cache, entry.path);
          if (!tool && !(await cacheStat(file))) {
            missingFiles.push(entry);
            continue;
          }
          if (!(await matchesCacheFile(cache, file, entry, signal)))
            throw new StateConflict(`The host cache already has a different installation at ${file}`);
        }
      }
      for (const { path, destination } of missingRoots) {
        signal.throwIfAborted();
        await withCacheInstallation(destination, false, async (stage) => {
          const candidate = join(stage, "component");
          await rename(join(staged, path), candidate);
          signal.throwIfAborted();
          await rename(candidate, destination);
        });
        invalidateCacheSize(destination);
      }
      // Populate an existing shared package cache without replacing entries from another project.
      for (const entry of [
        ...missingFiles.filter(({ type }) => type !== "hardlink"),
        ...missingFiles.filter(({ type }) => type === "hardlink"),
      ]) {
        signal.throwIfAborted();
        const file = cacheEntryPath(cache, entry.path);
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        try {
          if (entry.type === "symlink") await symlink(entry.target, file);
          else
            await link(
              entry.type === "hardlink" ? cacheEntryPath(cache, entry.target) : join(staged, entry.path),
              file,
            );
        } catch (error) {
          if (
            (error as NodeJS.ErrnoException).code !== "EEXIST" ||
            !(await matchesCacheFile(cache, file, entry, signal))
          )
            throw error;
        }
        invalidateCacheSize(file);
      }
    },
    { mutable: false },
  );
  return [...manifests.keys()].sort();
}

async function verifyToolInventory(
  directory: string,
  relative: string,
  expected: ReadonlySet<string>,
  signal: AbortSignal,
) {
  const pending = [{ directory, relative }];
  for (let location = pending.pop(); location; location = pending.pop()) {
    for await (const entry of await opendir(location.directory)) {
      signal.throwIfAborted();
      const path = posix.join(location.relative, entry.name);
      const absolute = join(location.directory, entry.name);
      if (entry.isDirectory() && !expected.has(path)) pending.push({ directory: absolute, relative: path });
      else if (entry.isDirectory() || !expected.has(path))
        throw new StateConflict(`The host cache already has a different installation at ${absolute}`);
    }
  }
}

function cacheEntryPath(cache: string, path: string): string {
  return join(ownedPath(cache, posix.dirname(path)), posix.basename(path));
}

async function matchesCacheFile(
  cache: string,
  file: string,
  entry: Awaited<ReturnType<typeof stageOciCache>>[number],
  signal: AbortSignal,
) {
  const stat = await cacheStat(file);
  if (!stat) return false;
  switch (entry.type) {
    case "file":
      return (
        stat.isFile() && (stat.mode & 0o777) === entry.mode && (await hashFileAsync(file, signal)) === entry.sha256
      );
    case "symlink":
      return stat.isSymbolicLink() && (await readlink(file)) === entry.target;
    case "hardlink": {
      const target = await cacheStat(cacheEntryPath(cache, entry.target));
      return stat.isFile() && target?.isFile() === true && target.dev === stat.dev && target.ino === stat.ino;
    }
  }
}

function cacheStat(path: string) {
  return lstat(path).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  });
}
