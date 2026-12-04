import { readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath, relativePath } from "../runtime/paths.js";
import { distributionFiles, distributionPathIncluded } from "../distribution/distribution-layout.js";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import tar from "tar-stream";
import type { Header } from "tar-stream";
import { required } from "../runtime/invariants.js";
import { packageOutput } from "./package-output.js";
export { packageOutput } from "./package-output.js";
export { verifyWorkbenchPackage } from "./package-verify.js";
export { verifyPackedRelease } from "./release-directory.js";
export {
  decodeJavaRuntime,
  javaRuntime,
  javaRuntimeArguments,
  packageJavaRelease,
} from "../toolchains/java-release.js";
export type { JavaSourceArtifacts } from "../toolchains/java-release.js";
export { readMavenWorkspace, mavenWorkspaceIdentity } from "../toolchains/maven/maven-workspace.js";
import { distributionSourceFile, launchdNativeHelper } from "../distribution/distribution-identity.js";
import { distributionManifestFile } from "../distribution/distribution-source-manifest.js";
import { minimumBootstrapNode } from "../distribution/node-runtimes.mjs";

interface PackageMetadata {
  files: string[];
  repository?: string | { url?: string };
  devDependencies?: unknown;
  scripts?: unknown;
  [key: string]: unknown;
}
interface CommittedSource {
  repository: string;
  revision: string;
  committedAt: string;
  files: Map<string, { mode: string; type: string; object: string }>;
}
interface PackageEntry {
  header: Partial<Header> & Pick<Header, "name" | "mode" | "type">;
  name: string;
  bytes?: Buffer;
}
const sourceIdentity = distributionSourceFile;

function git(root: string, args: string[]) {
  const env = { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" };
  for (const key of [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_PREFIX",
  ])
    Reflect.deleteProperty(env, key);
  return spawnSync("git", ["--no-optional-locks", "-C", root, ...args], {
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

function cleanRevision(root: string): string | undefined {
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  if (top.status !== 0 || realpathSync(top.stdout.trim()) !== realpathSync(root)) return undefined;
  const revision = git(root, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const status = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (revision.status !== 0 || status.status !== 0 || status.stdout.length) return undefined;
  const value = revision.stdout.trim();
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value) ? value : undefined;
}

function committedSource(root: string, metadata: PackageMetadata): CommittedSource | undefined {
  const revision = cleanRevision(root);
  if (!revision) return undefined;
  const declared = typeof metadata.repository === "string" ? metadata.repository : metadata.repository?.url;
  if (typeof declared !== "string") return undefined;
  let repository: URL;
  try {
    repository = new URL(declared.replace(/^git\+/, ""));
  } catch {
    throw new Error("Release repository must be an HTTPS or SSH Git URL without embedded credentials");
  }
  if (
    !["https:", "ssh:"].includes(repository.protocol) ||
    !repository.hostname ||
    repository.password ||
    (repository.protocol === "https:" && repository.username) ||
    repository.search ||
    repository.hash ||
    /[\s\\\p{Cc}]/u.test(declared)
  )
    throw new Error("Release repository must be an HTTPS or SSH Git URL without embedded credentials");
  const tree = git(root, ["ls-tree", "-rz", "--full-tree", revision]);
  if (tree.status !== 0) throw new Error("Cannot inspect committed Workbench source");
  const date = git(root, ["show", "-s", "--format=%cI", revision]);
  const timestamp = Date.parse(date.stdout.trim());
  if (date.status !== 0 || !Number.isFinite(timestamp))
    throw new Error("Cannot identify the Workbench source commit date");
  const files: CommittedSource["files"] = new Map();
  for (const entry of tree.stdout.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [mode, type, object] = entry.slice(0, tab).split(" ");
    if (tab < 0 || !mode || !type || !object) throw new Error("Invalid committed source tree entry");
    files.set(entry.slice(tab + 1), { mode, type, object });
  }
  return { repository: repository.href, revision, committedAt: new Date(timestamp).toISOString(), files };
}

function verifyCommittedFile(source: CommittedSource, name: string, bytes: Buffer, mode: number, link: boolean): void {
  const tracked = source.files.get(name);
  if (tracked?.type !== "blob") throw new Error(`${name}: package input is not a committed file`);
  const algorithm = source.revision.length === 64 ? "sha256" : "sha1";
  const object = createHash(algorithm)
    .update(`blob ${String(bytes.length)}\0`)
    .update(bytes)
    .digest("hex");
  if (
    object !== tracked.object ||
    (link ? tracked.mode !== "120000" : !["100644", "100755"].includes(tracked.mode)) ||
    (!link && process.platform !== "win32" && Boolean(mode & 0o111) !== (tracked.mode === "100755"))
  )
    throw new Error(`${name}: package input differs from its committed bytes or executable mode`);
}

function packageEntries(directory: string): PackageEntry[] {
  const entries: PackageEntry[] = [];
  let total = 0;
  const visit = (name: string): void => {
    const path = join(directory, name);
    const metadata = lstatSync(path);
    const header = {
      name: name ? `workbench/${name.replaceAll(sep, "/")}` : "workbench/",
      uid: 0,
      gid: 0,
      uname: "",
      gname: "",
      mtime: new Date(0),
      mode: name ? metadata.mode & 0o777 : 0o755,
    };
    if (metadata.isDirectory()) {
      entries.push({ header: { ...header, type: "directory" }, name });
      for (const child of readdirSync(path).sort()) visit(name ? join(name, child) : child);
    } else if (metadata.isSymbolicLink()) {
      const linkname = readlinkSync(path);
      const lexical = relative(directory, resolve(dirname(path), linkname));
      if (
        isAbsolute(linkname) ||
        linkname.includes("\\") ||
        isAbsolute(lexical) ||
        lexical === ".." ||
        lexical.startsWith(`..${sep}`)
      )
        throw new Error(`${name}: package link escapes its contents or is not portable`);
      const target = relative(directory, realpathSync(path));
      if (
        isAbsolute(linkname) ||
        linkname.includes("\\") ||
        isAbsolute(target) ||
        target === ".." ||
        target.startsWith(`..${sep}`)
      )
        throw new Error(`${name}: package link escapes its contents or is not portable`);
      entries.push({ header: { ...header, type: "symlink", linkname }, name, bytes: Buffer.from(linkname) });
    } else if (metadata.isFile()) {
      const bytes = readBoundedFile(path, metadata.size, "package entry");
      total += bytes.length;
      if (total > 256 * 1024 * 1024) throw new Error("Workbench package exceeds 256 MiB");
      entries.push({ header: { ...header, type: "file", size: bytes.length }, name, bytes });
    } else throw new Error(`${name}: package input must be a file, directory or contained symbolic link`);
  };
  visit("");
  return entries;
}

async function archive(
  entries: PackageEntry[],
  source: CommittedSource | undefined,
  executableGenerated: ReadonlySet<string>,
): Promise<Buffer> {
  // Git owns executable flags even when a Windows checkout cannot represent them.
  // Read/write bits and directory modes are normalized independently of host umask.
  const headerFor = (entry: PackageEntry): PackageEntry["header"] => ({
    ...entry.header,
    mode:
      entry.header.type === "directory"
        ? 0o755
        : entry.header.type === "symlink"
          ? 0o777
          : executableGenerated.has(entry.name.replaceAll(sep, "/")) ||
              (source
                ? source.files.get(entry.name.replaceAll(sep, "/"))?.mode === "100755"
                : Boolean(entry.header.mode & 0o111))
            ? 0o755
            : 0o644,
  });
  const pack = tar.pack();
  const chunks: Buffer[] = [];
  const output = new Writable({
    write(bytes: Buffer, _encoding, callback) {
      chunks.push(Buffer.from(bytes));
      callback();
    },
  });
  const compression = pipeline(pack, createGzip({ level: 9 }), output);
  const populate = (async () => {
    try {
      for (const entry of entries)
        await new Promise<void>((resolve, reject) => {
          const done = (error?: Error | null) => {
            if (error) reject(error);
            else resolve();
          };
          if (entry.header.type === "file")
            pack.entry(headerFor(entry), required(entry.bytes, "missing file bytes"), done);
          else pack.entry(headerFor(entry), done);
        });
      pack.finalize();
    } catch (error) {
      pack.destroy(error instanceof Error ? error : new Error(String(error)));
      throw error;
    }
  })();
  await Promise.all([compression, populate]);
  const bytes = Buffer.concat(chunks);
  bytes[9] = 255; // Identical gzip headers across build hosts.
  return bytes;
}

/** The npm bootstrap package includes only a launcher and its exact default revision. */
export async function prepareWorkbenchLauncherArchive(
  root: string,
  output: string,
  launcher: Uint8Array,
): Promise<void> {
  const manifest = JSON.parse(readBoundedFile(join(root, "package.json"), 1024 * 1024).toString()) as PackageMetadata;
  const source = committedSource(root, manifest);
  if (!source) throw new Error("The npm launcher requires a clean Workbench revision");
  const files = [
    [
      "package.json",
      Buffer.from(
        JSON.stringify({
          name: manifest.name,
          version: manifest.version,
          description: "Launcher for verified Workbench releases",
          license: manifest.license,
          repository: manifest.repository,
          bin: { workbench: "launcher.cjs" },
          engines: { node: `>=${minimumBootstrapNode}` },
          workbenchDefault: { repository: source.repository, revision: source.revision },
        }) + "\n",
      ),
    ],
    [
      "launcher.cjs",
      Buffer.concat([
        Buffer.from("#!/usr/bin/env node\n"),
        launcher,
        Buffer.from(
          "\nmodule.exports.launch(process.argv.slice(2), require('./package.json').workbenchDefault).catch(error => { console.error(module.exports.formatFailure(error)); process.exitCode = 1; });\n",
        ),
      ]),
    ],
    ["LICENSE", readBoundedFile(join(root, "LICENSE"), 1024 * 1024)],
  ] as const;
  const entries = files.map(([name, bytes]): PackageEntry => ({
    name,
    bytes,
    header: {
      name: `package/${name}`,
      mode: 0o644,
      type: "file",
      size: bytes.length,
      uid: 0,
      gid: 0,
      mtime: new Date(0),
    },
  }));
  writeFileSync(output, await archive(entries, undefined, new Set(["launcher.cjs"])), { flag: "wx" });
}

/** Build the native Node package and a deterministic archive without publishing it. */
export async function prepareWorkbenchPackage(
  root: string = process.cwd(),
  options: { output?: string; generated?: readonly { path: string; contents: Uint8Array; executable?: true }[] } = {},
) {
  // The executable distribution carries runtime assets; project policy is adopted separately.

  const parent = resolve(
    root,
    options.output ?? process.env.WORKBENCH_RELEASE_OUTPUT ?? process.env.WORKBENCH_DIST_DIR ?? "dist",
  );
  const destination = join(parent, "workbench");
  const metadataBytes = readFileSync(join(root, "package.json"));
  const parsed = JSON.parse(metadataBytes.toString("utf8")) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid package metadata");
  const metadata = parsed as PackageMetadata;
  const files = distributionFiles(metadata.files);
  const source = committedSource(root, metadata);
  const generated = new Map<string, Uint8Array>();
  const executableGenerated = new Set<string>();
  for (const file of options.generated ?? []) {
    relativePath(file.path, "generated package file");
    if (!file.path.startsWith("bundle/") || generated.has(file.path) || source?.files.has(file.path))
      throw new Error(`${file.path}: generated bundles must be distinct from committed source`);
    if (file.executable) {
      if (file.path !== launchdNativeHelper) throw new Error(`${file.path}: unexpected generated executable`);
      executableGenerated.add(file.path);
    } else if (file.path === launchdNativeHelper) throw new Error("The macOS service helper must be executable");
    generated.set(file.path, file.contents);
  }
  let entries: PackageEntry[] = [];
  packageOutput(root, destination, (output: string) => {
    for (const input of files) {
      if (input === "bundle" && generated.size) continue;
      cpSync(join(root, input), join(output, input), {
        recursive: true,
        mode: constants.COPYFILE_FICLONE,
        verbatimSymlinks: true,
        filter: (path) => distributionPathIncluded(relative(root, path)),
      });
    }
    for (const [path, bytes] of generated) {
      const target = ownedPath(output, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { mode: executableGenerated.has(path) ? 0o755 : 0o644, flag: "wx" });
    }
    for (const reserved of [sourceIdentity, distributionManifestFile])
      if (existsSync(join(output, reserved))) throw new Error(`${reserved} is reserved for verified package metadata`);
    if (source) {
      verifyCommittedFile(source, "package.json", metadataBytes, lstatSync(join(root, "package.json")).mode, false);
      for (const entry of packageEntries(output))
        if (entry.bytes && entry.name !== ".workbench-package.json" && !generated.has(entry.name.replaceAll(sep, "/")))
          verifyCommittedFile(
            source,
            entry.name.replaceAll(sep, "/"),
            entry.bytes,
            entry.header.mode,
            entry.header.type === "symlink",
          );
      if (cleanRevision(root) !== source.revision)
        throw new Error("Workbench source changed during packaging; retry with stable inputs");
      writeFileSync(
        join(output, sourceIdentity),
        JSON.stringify({ schema_version: 1, repository: source.repository, revision: source.revision }, null, 2) + "\n",
      );
    }
    const runtime = {
      ...metadata,
      os: [process.platform],
      cpu: [process.arch],
      ...(source ? { workbenchSourceCommittedAt: source.committedAt } : {}),
    };
    Reflect.deleteProperty(runtime, "devDependencies");
    Reflect.deleteProperty(runtime, "scripts");
    writeFileSync(join(output, distributionManifestFile), metadataBytes);
    writeFileSync(join(output, "package.json"), JSON.stringify(runtime, null, 2) + "\n");
    entries = packageEntries(output);
  });
  const bytes = await archive(entries, source, executableGenerated);
  const artifacts = join(dirname(destination), "workbench-artifacts");
  packageOutput(root, artifacts, (output: string) => {
    writeFileSync(join(output, "workbench.tar.gz"), bytes);
    writeFileSync(
      join(output, "SHA256SUMS"),
      `${createHash("sha256").update(bytes).digest("hex")}  workbench.tar.gz\n`,
    );
  });
  console.log(`Prepared Node.js package at ${destination} and ${join(artifacts, "workbench.tar.gz")}.`);
  console.log(
    source
      ? `Verified source: ${source.repository}#${source.revision}`
      : "Development package: no verified immutable source identity.",
  );

  return {
    directory: destination,
    archive: join(artifacts, "workbench.tar.gz"),
    source: source ? { repository: source.repository, revision: source.revision } : undefined,
  };
}
