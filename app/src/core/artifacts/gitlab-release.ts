import { createHash } from "node:crypto";
import { openAsBlob } from "node:fs";
import { basename } from "node:path";
import { record, records, string } from "../runtime/values.mjs";
import type { ArtifactDestination } from "./artifact-catalog.js";
import { metadataJSON } from "../toolchains/acquisition/metadata-http.mts";
import {
  networkResponse,
  retryNetwork,
  readNetworkBody,
  transientNetworkFailure,
} from "../toolchains/acquisition/network-retry.mts";
import { requirePortableReleaseNames, sameReleaseAssets, type ReleaseFile } from "./release-assets.mjs";
import {
  releaseDisposition,
  requireReleaseVersion,
  hostedReleaseVersions,
  type ReleaseVersioning,
} from "./release-version.mjs";

/** GitLab stores immutable package bytes and exposes them through release asset links. */
export async function publishGitLabFiles(
  destination: Extract<ArtifactDestination, { kind: "gitlab" }>,
  tag: string,
  revision: string,
  description: string,
  files: readonly ReleaseFile[],
  signal: AbortSignal,
  env = process.env,
  versioning?: ReleaseVersioning,
) {
  requirePortableReleaseNames(files.map((file) => basename(file.path)));
  const version = requireReleaseVersion(tag, versioning);
  const title = version.prerelease ? `${tag} (prerelease)` : tag;
  const token = env.GITLAB_TOKEN ?? env.CI_JOB_TOKEN;
  if (!token) throw new Error("GitLab publication needs GITLAB_TOKEN or CI_JOB_TOKEN");
  const header = env.GITLAB_TOKEN ? "PRIVATE-TOKEN" : "JOB-TOKEN";
  const base = `${destination.host}/api/v4/projects/${encodeURIComponent(destination.project)}`;
  const encodedTag = encodeURIComponent(tag);
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(900_000)]);
  const request = async (path: string, method = "GET", body?: BodyInit, contentType?: string) => {
    const headers = new Headers({ [header]: token });
    if (contentType) headers.set("Content-Type", contentType);
    let response = await networkResponse(base + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: deadline,
      redirect: "manual",
    });
    const redirects = method === "GET" ? 3 : 0;
    for (let hop = 0; response.status >= 300 && response.status < 400 && hop < redirects; hop++) {
      const location = response.headers.get("Location");
      await response.body?.cancel();
      if (!location) throw new Error("GitLab download redirect did not identify a destination");
      const url = new URL(location, response.url || base + path);
      if (url.protocol !== "https:" || url.username || url.password) throw new Error("Unsafe GitLab download redirect");
      response = await networkResponse(url, {
        ...(url.origin === destination.host ? { headers } : {}),
        signal: deadline,
        redirect: "manual",
      });
    }
    if (response.status === 404 && method === "GET") {
      await response.body?.cancel();
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`GitLab ${method} returned HTTP ${String(response.status)}`);
    }
    return response;
  };
  // A successful HTTP status alone cannot establish that the body arrived.
  function read<T>(path: string, consume: (response: Response) => Promise<T>) {
    return retryNetwork(
      "Read GitLab release evidence",
      async () => {
        const response = await request(path);
        return response ? consume(response) : undefined;
      },
      { signal: deadline },
    );
  }
  const json = (path: string) =>
    read(path, (response) => metadataJSON(response, 8 * 1024 ** 2, "GitLab release metadata", deadline));
  const verifyTag = async () => {
    const remoteTag = await json(`/repository/tags/${encodedTag}`);
    if (!remoteTag || record(record(remoteTag, "Invalid tag").commit, "Missing tag commit").id !== revision)
      throw new Error("The remote GitLab tag must identify the reviewed release commit");
  };
  const verifyVersions = async () => {
    const versions = await hostedReleaseVersions("GitLab", async (path) =>
      records(await json(path), "Invalid GitLab release inventory").map((entry) => ({
        tag: string(entry.tag_name, "Missing GitLab release tag"),
      })),
    );
    releaseDisposition(version, versions, versioning);
  };
  // A mutating request can succeed remotely even if its reply was lost. Never replay it blindly.
  async function writeOnce(
    path: string,
    method: "PUT" | "POST",
    body: BodyInit,
    confirm: () => Promise<boolean | undefined>,
  ) {
    let interrupted: unknown;
    try {
      const response = await request(
        path,
        method,
        body,
        method === "PUT" ? "application/octet-stream" : "application/json",
      );
      await response?.body?.cancel();
    } catch (error) {
      if (deadline.aborted || !transientNetworkFailure(error)) throw error;
      interrupted = error;
    }
    if (!(await confirm()))
      throw new Error(`GitLab could not confirm ${method} ${path} after publication`, { cause: interrupted });
  }
  const links = files.map((file) => {
    const name = basename(file.path);
    return {
      name,
      url: base + `/packages/generic/workbench-artifacts/${encodedTag}/${encodeURIComponent(name)}`,
      link_type: "package",
      direct_asset_path: "/" + name,
    };
  });
  async function verifyRelease() {
    const value = await json(`/releases/${encodedTag}`);
    if (value === undefined) return false;
    const data = record(value, "Invalid GitLab release");
    if (data.tag_name !== tag || data.description !== description || data.name !== title)
      throw new Error("Existing GitLab release has a different immutable identity");
    const published = records(record(data.assets, "Missing release assets").links, "Missing release links");
    const asset = ({ name, url }: { name?: unknown; url?: unknown }) => JSON.stringify([name, url]);
    if (!sameReleaseAssets(links.map(asset), published.map(asset)))
      throw new Error("GitLab release links do not match the verified publication");
    return true;
  }
  await verifyTag();
  const release = await verifyRelease();
  await verifyVersions();
  for (const file of files) {
    const name = basename(file.path);
    const remotePath = `/packages/generic/workbench-artifacts/${encodedTag}/${encodeURIComponent(name)}`;

    const verify = () =>
      read(remotePath, async (response) => {
        const digest = createHash("sha256");
        let bytes = 0;
        for await (const chunk of readNetworkBody(response, name, { signal: deadline })) {
          bytes += chunk.byteLength;
          if (bytes > file.bytes) throw new Error(`Published ${name} is larger than its verified source`);
          digest.update(chunk);
        }
        if (bytes !== file.bytes || digest.digest("hex") !== file.sha256)
          throw new Error(`Published ${name} differs from the verified artifact; preserving existing bytes`);
        return true;
      });
    if (!(await verify())) {
      if (release) throw new Error(`Published release is missing ${name}; refusing mutation`);
      await writeOnce(remotePath, "PUT", await openAsBlob(file.path), verify);
    }
  }
  if (!release) {
    await verifyTag();
    await verifyVersions();
    await writeOnce(
      "/releases",
      "POST",
      JSON.stringify({ tag_name: tag, name: title, description, assets: { links } }),
      verifyRelease,
    );
  } else if (!(await verifyRelease())) {
    throw new Error("The existing GitLab release disappeared during publication");
  }
  await verifyTag();
  return links.map(({ url }) => url);
}
