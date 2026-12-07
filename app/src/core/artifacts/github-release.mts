import { requirePortableReleaseNames, sameReleaseAssets, type ReleaseFile } from "./release-assets.mjs";
import { acquireCommand, acquisitionAttempt } from "../toolchains/acquisition/network-command.mts";
import {
  AcquisitionReason,
  acquisitionReason,
  retryNetwork,
  AcquisitionRejected,
} from "../toolchains/acquisition/network-retry.mts";
import { ciProcessOwner, withCIScratch } from "../execution/ci/support/ci-lifecycle.mjs";
import { captureOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { existsSync, lstatSync, mkdirSync, renameSync } from "node:fs";
import { hashFileAsync } from "../runtime/file-reads.ts";
import { basename, dirname, join } from "node:path";
import { record, records, required, string } from "../runtime/values.mjs";
import {
  hostedReleaseVersions,
  releaseDisposition,
  requireReleaseVersion,
  type ReleaseVersioning,
} from "./release-version.mjs";
export interface PublishedRelease {
  target_commitish: string;
  body: string;
  draft: boolean;
  prerelease?: boolean;
  published_at?: string;
  assets: { name: string; id?: number; size?: number; digest?: string; uploaded?: true }[];
}
function readPublishedRelease(value: unknown): PublishedRelease {
  const data = record(value, "Invalid release");
  if (
    (data.prerelease !== undefined && typeof data.prerelease !== "boolean") ||
    typeof data.draft !== "boolean" ||
    !Array.isArray(data.assets)
  )
    throw new Error("Invalid release state");
  return {
    target_commitish: string(data.target_commitish, "Missing release source"),
    body: string(data.body, "Missing release identity"),
    draft: data.draft,
    prerelease: data.prerelease === true,
    ...(typeof data.published_at === "string" ? { published_at: data.published_at } : {}),
    assets: data.assets.map((asset: unknown) => {
      const entry = record(asset, "Invalid release asset");
      return {
        name: string(entry.name, "Missing release asset name"),
        ...(typeof entry.id === "number" && Number.isSafeInteger(entry.id) && entry.id > 0 ? { id: entry.id } : {}),
        ...(typeof entry.size === "number" && Number.isSafeInteger(entry.size) && entry.size >= 0
          ? { size: entry.size }
          : {}),
        ...(typeof entry.digest === "string" ? { digest: entry.digest } : {}),
        ...(entry.state === "uploaded" ? { uploaded: true as const } : {}),
      };
    }),
  };
}

/** All authenticated GitHub effects stay behind one narrowly scoped transport. */
export class GitHubRelease {
  readonly repository: string;
  private readonly env: NodeJS.ProcessEnv;
  readonly signal: AbortSignal;
  constructor(repository: string, env: NodeJS.ProcessEnv, signal: AbortSignal) {
    this.repository = repository;
    this.env = env;
    this.signal = signal;
  }
  /** Mutations run once and drain before cancellation returns, so a retry must first reconcile server state. */
  private async command(...args: string[]): Promise<void> {
    this.signal.throwIfAborted();
    const owner = ciProcessOwner();
    const deadline = AbortSignal.timeout(args[1] === "upload" ? 30 * 60_000 : 120_000);
    const result = await captureOwnedChild(
      "gh",
      args,
      {
        cwd: process.cwd(),
        env: this.env,
        signal: AbortSignal.any([this.signal, deadline]),
        ...(owner ? { owner } : {}),
      },
      16 * 1024 * 1024,
    );
    this.signal.throwIfAborted();
    deadline.throwIfAborted();
    const failure = processFailure("GitHub release mutation", result, result);
    if (failure) throw failure;
    this.signal.throwIfAborted();
  }
  private query(...args: string[]): Promise<string> {
    return acquireCommand("Read GitHub release metadata", "gh", args, {
      env: this.env,
      capture: true,
      signal: this.signal,
      timeoutMs: 120_000,
      attemptTimeoutMs: 30_000,
    });
  }
  async api(path: string): Promise<unknown> {
    return JSON.parse(await this.query("api", `/repos/${this.repository}${path}`)) as unknown;
  }
  async versions() {
    function flag(value: unknown) {
      if (value !== undefined && typeof value !== "boolean") throw new Error("Invalid GitHub release state");
      return value === true;
    }
    return hostedReleaseVersions("GitHub", async (path) =>
      records(await this.api(path), "Invalid hosted releases").map((entry) => ({
        tag: string(entry.tag_name, "Missing hosted release tag"),
        draft: flag(entry.draft),
        prerelease: flag(entry.prerelease),
      })),
    );
  }
  private async optional(path: string): Promise<unknown> {
    try {
      return await this.api(path);
    } catch (error) {
      if (acquisitionReason(error) === AcquisitionReason.Missing) return undefined;
      throw error;
    }
  }
  /** Each download attempt is private; only a complete directory becomes visible to verification. */
  private async downloadFiles(directory: string, args: string[]): Promise<void> {
    if (existsSync(directory)) throw new Error("Release acquisition requires a new destination directory");
    mkdirSync(dirname(directory), { recursive: true });
    const signal = this.signal;
    await retryNetwork(
      "Download verified release inputs",
      () =>
        withCIScratch(dirname(directory), "workbench-release-download", async (staging) => {
          const incoming = join(staging, "incoming");
          const owner = ciProcessOwner();
          await acquisitionAttempt("Download verified release inputs", "gh", [...args, "--dir", incoming], {
            env: this.env,
            signal,
            quiet: true,
            ...(owner ? { owner } : {}),
          });
          signal.throwIfAborted();
          try {
            renameSync(incoming, directory);
          } catch (cause) {
            throw new AcquisitionRejected("Could not publish complete release inputs locally", { cause });
          }
        }),
      { signal: signal },
    );
  }
  async release(tag: string) {
    const [owner, name] = this.repository.split("/");
    // Pending draft tags are queryable through GraphQL; REST's tag endpoint covers published releases only.
    const query =
      "query($owner:String!,$name:String!,$tag:String!){repository(owner:$owner,name:$name){release(tagName:$tag){databaseId}}}";
    const response: unknown = JSON.parse(
      await this.query(
        "api",
        "graphql",
        "--raw-field",
        `query=${query}`,
        "--raw-field",
        `owner=${required(owner, "Missing release owner")}`,
        "--raw-field",
        `name=${required(name, "Missing release repository")}`,
        "--raw-field",
        `tag=${tag}`,
      ),
    );
    const repository = record(
      record(record(response, "Invalid release lookup").data, "Invalid release data").repository,
      "Missing release repository",
    );
    if (repository.release === null) return undefined;
    const id = record(repository.release, "Invalid release identity").databaseId;
    if (!Number.isSafeInteger(id) || Number(id) < 1) throw new Error("Invalid release database identity");
    return readPublishedRelease(await this.api(`/releases/${String(id)}`));
  }
  async verifyTag(tag: string, revision: string): Promise<void> {
    const value = await this.optional(`/git/ref/tags/${encodeURIComponent(tag)}`);
    if (value === undefined) throw new Error("Push the reviewed release tag before publishing its assets");
    let target = record(record(value, "Invalid tag").object, "Invalid tag target");
    for (let depth = 0; target.type === "tag" && depth < 8; depth++) {
      const oid = string(target.sha, "Invalid annotated tag");
      if (!/^[a-f0-9]{40}$/.test(oid)) throw new Error("Invalid remote annotated tag identity");
      const annotated = record(await this.api(`/git/tags/${oid}`), "Invalid annotated tag");
      target = record(annotated.object, "Invalid annotated tag target");
    }
    if (target.type !== "commit" || target.sha !== revision)
      throw new Error("Release tag already identifies different source");
  }
  async downloadRun(id: string, artifact: string, directory: string): Promise<void> {
    await this.downloadFiles(directory, ["run", "download", id, "--repo", this.repository, "--name", artifact]);
  }
  async create(tag: string, revision: string, marker: string, prerelease: boolean): Promise<void> {
    await this.command(
      "release",
      "create",
      tag,
      "--repo",
      this.repository,
      "--draft",
      ...(prerelease ? ["--prerelease"] : []),
      "--verify-tag",
      "--target",
      revision,
      "--title",
      `Workbench ${tag}`,
      "--notes",
      marker,
    );
  }
  async upload(tag: string, path: string): Promise<void> {
    await this.command("release", "upload", tag, path, "--repo", this.repository);
  }
  async download(tag: string, directory: string, names: readonly string[]): Promise<void> {
    await this.downloadFiles(directory, [
      "release",
      "download",
      tag,
      "--repo",
      this.repository,
      ...names.flatMap((name) => ["--pattern", name]),
    ]);
  }
  async publish(tag: string, latest: boolean): Promise<void> {
    await this.command(
      "release",
      "edit",
      tag,
      "--repo",
      this.repository,
      "--draft=false",
      `--latest=${String(latest)}`,
    );
  }
  assetURL(tag: string, name: string): string {
    return `https://github.com/${this.repository}/releases/download/${encodeURIComponent(tag)}/${name}`;
  }
}

/** A retry reconciles a matching draft and validates every remote file before making it public. */
export async function publishGitHubFiles(
  github: Pick<GitHubRelease, "versions" | "release" | "verifyTag" | "create" | "upload" | "download" | "publish"> & {
    signal?: AbortSignal;
  },
  tag: string,
  revision: string,
  marker: string,
  files: readonly ReleaseFile[],
  scratch: string,
  { retainVerifiedFiles = false, versioning }: { retainVerifiedFiles?: boolean; versioning?: ReleaseVersioning } = {},
): Promise<PublishedRelease> {
  const version = requireReleaseVersion(tag, versioning);
  const names = files.map(({ path }) => basename(path));
  requirePortableReleaseNames(names);
  const unique = new Set(names);
  const signal = github.signal;
  signal?.throwIfAborted();
  const matches = async (path: string, file: ReleaseFile) => {
    const info = lstatSync(path);
    return info.isFile() && info.size === file.bytes && (await hashFileAsync(path, signal, file.bytes)) === file.sha256;
  };
  const owns = (release: PublishedRelease) =>
    release.target_commitish === revision &&
    release.body === marker &&
    (release.prerelease ?? false) === version.prerelease &&
    new Set(release.assets.map((asset) => asset.name)).size === release.assets.length &&
    release.assets.every(({ name }) => unique.has(name));
  // One read-back after an uncertain mutation. Any mismatch leaves the
  // original failure visible and the remote work available for inspection.
  async function mutate(
    write: () => Promise<void>,
    draft: boolean,
    asset?: ReleaseFile,
  ): Promise<PublishedRelease | undefined> {
    signal?.throwIfAborted();
    try {
      await write();
      return undefined;
    } catch (failure) {
      signal?.throwIfAborted();
      try {
        await github.verifyTag(tag, revision);
        const state = await github.release(tag);
        if (state?.draft !== draft || !owns(state)) throw new Error("Release state changed", { cause: failure });
        if (asset) {
          const name = basename(asset.path),
            stored = state.assets.find((item) => item.name === name);
          if (!stored || (stored.size !== undefined && stored.size !== asset.bytes))
            throw new Error("Uploaded asset missing or incomplete", { cause: failure });
          const directory = join(scratch, "upload-verification-" + name);
          await github.download(tag, directory, [name]);
          if (!(await matches(join(directory, name), asset)))
            throw new Error("Uploaded bytes differ", { cause: failure });
        }
        return state;
      } catch (cause) {
        signal?.throwIfAborted();
        throw new AggregateError(
          [failure, cause],
          failure instanceof Error ? failure.message : "Could not confirm GitHub publication",
          { cause },
        );
      }
    }
  }
  const expected = files.map((file) => ({ ...file, name: basename(file.path) }));
  await github.verifyTag(tag, revision);
  let existing = await github.release(tag);
  if (existing && !owns(existing)) throw new Error("Existing release differs from the selected immutable publication");
  const disposition = () => github.versions().then((versions) => releaseDisposition(version, versions, versioning));
  await disposition();
  existing ??= await mutate(() => github.create(tag, revision, marker, version.prerelease), true);
  for (const entry of expected) {
    if (existing?.assets.some((asset) => asset.name === entry.name)) continue;
    if (existing && !existing.draft) throw new Error("Published release is missing required assets; refusing mutation");
    await mutate(() => github.upload(tag, entry.path), true, entry);
  }
  const verify = async (destination: string, draft: boolean, proven?: PublishedRelease) => {
    const release = await github.release(tag);
    if (
      release?.draft !== draft ||
      !owns(release) ||
      !sameReleaseAssets(
        names,
        release.assets.map(({ name }) => name),
      )
    )
      throw new Error(`Release ${tag} has an unexpected ${draft ? "draft" : "published"} identity or asset list`);
    const prior = new Map(proven?.assets.map((asset) => [asset.name, asset]));
    const current = new Map(release.assets.map((asset) => [asset.name, asset]));
    const needsDownload = expected.filter(({ name, sha256, bytes }) => {
      const before = prior.get(name),
        after = current.get(name);
      if (after?.size !== undefined && after.size !== bytes)
        throw new Error(`Release ${tag} has incorrect bytes for ${name} (declared size)`);
      return !(
        before?.id &&
        before.id === after?.id &&
        before.uploaded &&
        after.uploaded &&
        before.size === bytes &&
        after.size === bytes &&
        before.digest === `sha256:${sha256}` &&
        after.digest === before.digest
      );
    });
    if (needsDownload.length)
      await github.download(
        tag,
        destination,
        needsDownload.map(({ name }) => name),
      );
    for (const entry of needsDownload)
      if (!(await matches(join(destination, entry.name), entry)))
        throw new Error(
          draft
            ? `Draft ${tag} has incorrect bytes for ${entry.name}. Inspect the draft and explicitly remove that asset before retrying.`
            : `Published ${entry.name} differs from the tested artifact; preserving release for inspection`,
        );
    if (proven && retainVerifiedFiles) {
      mkdirSync(destination, { recursive: true });
      const downloaded = new Set(needsDownload.map(({ name }) => name));
      for (const name of names)
        if (!downloaded.has(name)) renameSync(join(scratch, "draft-verification", name), join(destination, name));
    }
    return release;
  };
  let draft: PublishedRelease | undefined;
  if (!existing || existing.draft) {
    draft = await verify(join(scratch, "draft-verification"), true);
    await github.verifyTag(tag, revision);
    const { latest } = await disposition();
    await mutate(() => github.publish(tag, latest), false);
  }
  const published = await verify(join(scratch, "published-verification"), false, draft);
  await github.verifyTag(tag, revision);
  return published;
}
