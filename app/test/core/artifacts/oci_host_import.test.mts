import { createZstdDecompress, gunzipSync, zstdDecompressSync } from "node:zlib";
import { Readable } from "node:stream";
import { layerCompression } from "../../../src/core/artifacts/profile-schema.ts";
import { execFileSync } from "node:child_process";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import tar from "tar-stream";
import {
  appendOciMetadataLayer,
  stageOciLayout,
  writeOciArchive,
} from "../../../src/core/artifacts/oci-archive-layout.ts";
import { stageOciCache } from "../../../src/core/artifacts/oci-host-inputs.ts";
import * as offlineProfiles from "../../../src/core/artifacts/offline-profiles.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { webServers } from "../../fixtures/web.mjs";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mts";
import { publisherSigningPolicy, checkPublisherKeys } from "../../../src/core/artifacts/publisher-signatures.mts";
import { canonicalJson } from "../../../src/core/artifacts/component-manifests.ts";
import { signOciComponents } from "../../../src/core/artifacts/oci-image-components.ts";
import { installSignedOciImage } from "../../../src/core/artifacts/signed-oci-image.ts";
import * as nativeTools from "../../../src/core/toolchains/native/native-tools.ts";

import { ociImage, sha256 as digest, tarBytes } from "../../fixtures/oci-image.mts";

const fixtures = webServers();

test.skipIf(process.platform !== "linux")(
  "a signed OCI image installs selected or complete tool components without their original downloads",
  async () => {
    const transfer = await mkdtemp(join(tmpdir(), "workbench-oci-components-"));
    const root = fixtures.project();
    const publisher = publisherSigningFixture(root);
    try {
      vi.stubEnv("GNUPGHOME", publisher.home);
      const cache = join(transfer, "cache");
      vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
      const signal = AbortSignal.timeout(20_000);
      const platform = `linux-${process.arch}`;
      const architecture = process.arch === "x64" ? "amd64" : process.arch;
      const profile = {
        name: "fixture",
        builder: "native",
        workspace: "devcontainer",
        offline: { inputs: [] },
      } as const;
      const configured = { ...profile, offline: { ...profile.offline, inputs: [], verify: ["verify"] } };
      const identity = {
        kind: "development",
        target: platform,
        profile: profile.name,
        inputs: "a".repeat(64),
      } as const;
      vi.spyOn(offlineProfiles, "offlineProfile").mockReturnValue(configured);
      vi.spyOn(offlineProfiles, "offlineInputs").mockReturnValue(identity.inputs);
      const tools = ["sdk", "linter"].map((tool) => {
        const sha256 = digest(`download of ${tool}`);
        const version = "1.0";
        const url = `https://example.invalid/${tool}.tar.gz`;
        const location = `toolchains/${tool}/${version}/${platform}/${sha256.slice(0, 16)}`;
        const asset = { url, sha256, format: "tar", strip: 0, bin: "bin" } as const;
        return {
          id: `${tool}-${sha256.slice(0, 16)}`,
          tool,
          version,
          url,
          sha256,
          location,
          destination: join(cache, location),
          asset,
          dependencies: tool === "linter" ? ["sdk"] : [],
        };
      });
      vi.spyOn(nativeTools, "nativeArtifactDownloads").mockReturnValue(tools);
      const cacheDirectories = [
        { name: "opt/workbench", mode: 0o750, uid: 1244, gid: 1245 },
        { name: "opt/workbench/cache", mode: 0o2770, uid: 1244, gid: 1245 },
      ];
      const payload = await tarBytes(
        [
          ...tools.flatMap(({ location, tool, sha256 }) => [
            [`opt/workbench/cache/${location}/.workbench-artifact`, sha256] as const,
            [`opt/workbench/cache/${location}/bin/tool`, `#!/bin/sh\nprintf '%s' '${tool}'\n`, 0o755] as const,
          ]),
          ["opt/workbench/cache/downloads/project-input", "locked dependency"],
        ],
        cacheDirectories,
      );
      const original = join(transfer, "unsigned.tar");
      await writeFile(original, await tarBytes([...ociImage([payload], architecture).files]));
      const layout = await stageOciLayout(original, join(transfer, "original-layout"), signal);
      const metadata = join(transfer, "metadata");
      const parents = await signOciComponents(
        root,
        configured,
        identity,
        "b".repeat(40),
        layout,
        join(transfer, "payload"),
        metadata,
        await checkPublisherKeys(publisherSigningPolicy(root), ["toolchain"], signal),
        signal,
      );
      for (const { location, sha256 } of tools) {
        const staged = join(transfer, "payload", location);
        expect(await readFile(join(staged, "bin/tool"))).toHaveLength(0);
        expect(await readFile(join(staged, ".workbench-artifact"), "utf8")).toBe(sha256);
      }
      const image = await appendOciMetadataLayer(layout, join(transfer, "original-layout"), metadata, parents, signal);
      expect(image.layers.slice(0, -1)).toEqual(layout.layers);
      const componentLayer = required(image.layers.at(-1), "Missing OCI metadata layer");
      const headers = new Map<string, tar.Header>();
      for await (const entry of createReadStream(componentLayer.path)
        .pipe(createZstdDecompress())
        .pipe(tar.extract())) {
        headers.set(entry.header.name, entry.header);
        entry.resume();
      }
      for (const directory of cacheDirectories)
        expect(headers.get(directory.name)).toMatchObject({ ...directory, type: "directory" });
      await writeOciArchive(image, join(transfer, "image.oci.tar"), join(transfer, "image.partial"), signal);
      const proof = join(transfer, "image-digest.json");
      await writeFile(proof, canonicalJson({ schema_version: 1, ...identity, digest: image.digest }));
      publisher.sign(proof, proof + ".sig");
      const [sdk, linter] = tools;
      const first = required(sdk, "test SDK");
      const other = required(linter, "test linter");
      const install = (selected?: string[]) =>
        installSignedOciImage(root, profile.name, process.arch, transfer, selected);
      const componentIds = [...tools.map(({ id }) => id), "project-dependencies"].sort();
      await expect(installSignedOciImage(root, profile.name, process.arch, transfer, undefined, true)).resolves.toEqual(
        componentIds,
      );
      await expect(install([first.id])).resolves.toEqual([first.id]);
      expect(execFileSync(join(first.destination, "bin/tool"), { encoding: "utf8" })).toBe("sdk");
      await expect(readFile(join(other.destination, "bin/tool"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      await mkdir(join(cache, "downloads"));
      await writeFile(join(cache, "downloads/unrelated"), "other project");
      await expect(install()).resolves.toEqual(componentIds);
      expect(await readFile(join(cache, "downloads/unrelated"), "utf8")).toBe("other project");
      expect(await readFile(join(cache, "downloads/project-input"), "utf8")).toBe("locked dependency");
      expect(execFileSync(join(other.destination, "bin/tool"), { encoding: "utf8" })).toBe("linter");
      await expect(install()).resolves.toEqual(componentIds);
      const extra = join(first.destination, "bin/extra");
      await writeFile(extra, "unexpected tool file");
      await expect(install([first.id])).rejects.toThrow(/different installation.*extra/);
      await rm(extra);
      await rm(other.destination, { recursive: true });
      await rm(first.destination, { recursive: true });
      await mkdir(first.destination, { recursive: true });
      await expect(install()).rejects.toThrow(/different installation/);
      await expect(readFile(join(other.destination, "bin/tool"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
      await rm(first.destination, { recursive: true });
      await expect(install([other.id])).resolves.toEqual(tools.map(({ id }) => id).sort());
      expect(execFileSync(join(first.destination, "bin/tool"), { encoding: "utf8" })).toBe("sdk");
      await writeFile(proof, "tampered proof");
      await expect(install()).rejects.toThrow(/signature/);
      expect(await readFile(join(cache, "downloads/project-input"), "utf8")).toBe("locked dependency");
      expect(execFileSync(join(first.destination, "bin/tool"), { encoding: "utf8" })).toBe("sdk");
      expect(execFileSync(join(other.destination, "bin/tool"), { encoding: "utf8" })).toBe("linter");
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      publisher.finish();
      await rm(transfer, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform !== "linux")(
  "OCI host import verifies the platform manifest and layer bytes across compressed export variants",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "workbench-oci-import-"));
    try {
      const base = "opt/workbench/cache";
      const first = await tarBytes([
        [`${base}/downloads/tool`, "unneeded version"],
        [`${base}/downloads/removed`, "obsolete archive"],
        [`${base}/authentication/proof`, "upstream proof"],
      ]);
      const replacement = await tarBytes([
        [`${base}/downloads/.wh.removed`, ""],
        [`${base}/downloads/tool`, "current original archive"],
        [`${base}/go-mod/dependency.zip`, "locked input"],
        ["usr/sbin/other", "excluded"],
      ]);
      const { files: artifacts, manifest } = ociImage([first, replacement]);
      const source = join(root, "image.oci.tar");
      await writeFile(source, await tarBytes([...artifacts]));
      const signal = AbortSignal.timeout(10_000);
      const staged = await stageOciLayout(source, join(root, "original"), signal);
      expect(staged.digest).toBe(manifest.digest);
      const inputs = join(root, "toolchain-inputs");
      const archives = ["authentication", "downloads"];
      const expected = [
        { path: "authentication/proof", type: "file", mode: 0o600, bytes: 14, sha256: digest("upstream proof") },
        { path: "downloads/tool", type: "file", mode: 0o600, bytes: 24, sha256: digest("current original archive") },
      ];
      expect(await stageOciCache(staged, inputs, archives, signal)).toEqual(expected);
      expect(await readFile(join(inputs, "downloads/tool"), "utf8")).toBe("current original archive");
      for (const codec of ["gz", "bz2", "zst"]) {
        const destination = join(root, `image.oci.tar.${codec}`);
        await writeOciArchive(staged, destination, join(root, "packing"), signal);
        const exported = await stageOciLayout(destination, join(root, codec), signal);
        expect(exported.digest).toBe(manifest.digest);
        const development = await stageOciCache(
          exported,
          join(root, `development-${codec}`),
          [...archives, "go-mod"],
          signal,
        );
        expect(development).toEqual([
          ...expected,
          { path: "go-mod/dependency.zip", type: "file", mode: 0o600, bytes: 12, sha256: digest("locked input") },
        ]);
      }
      artifacts.set(`blobs/sha256/${digest(first)}`, Buffer.from("altered layer"));
      await writeFile(source, await tarBytes([...artifacts]));
      await expect(stageOciLayout(source, join(root, "altered"), signal)).rejects.toThrow(/OCI blob does not match/);
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  },
);

test.each(["zstd:3", "gzip:2", "zstd:-1"])(
  "Docker export streams %s layers without changing the filesystem identity",
  async (codec) => {
    const tmp = await mkdtemp(join(tmpdir(), "oci-encoding-"));
    try {
      const layer = await tarBytes([["payload", "repeat".repeat(10000)]]);
      const source = ociImage([layer, layer]);
      const archive = await tarBytes([...source.files]);
      const signal = AbortSignal.timeout(10000);
      const diffID = "sha256:" + digest(layer);
      const directory = join(tmp, "layout");
      const docker = { diffIDs: new Set([diffID]), compression: layerCompression(codec) };
      const layout = await stageOciLayout(Readable.from([archive]), directory, signal, docker);
      expect(layout.configDigest).toBe(source.config.digest);
      expect(layout.digest).not.toBe(source.manifest.digest);
      expect(layout.layers.map((item) => item.diffID)).toEqual([diffID, diffID]);
      const first = required(layout.layers[0], "Missing layer");
      const bytes = await readFile(first.path);
      const gzip = codec.startsWith("gzip");
      expect(first.suffix).toBe(gzip ? ".tar.gz" : ".tar.zst");
      expect((gzip ? gunzipSync : zstdDecompressSync)(bytes).equals(layer)).toBe(true);
      expect(bytes.length).toBeLessThan(layer.length);
      const output = join(tmp, "image.tar");
      await writeOciArchive(layout, output, join(tmp, "temporary"), signal);
      expect((await stageOciLayout(output, join(tmp, "reloaded"), signal)).digest).toBe(layout.digest);
      const reencoded = await stageOciLayout(output, join(tmp, "transcode"), signal, {
        ...docker,
        compression: layerCompression(gzip ? "zstd:3" : "gzip:2"),
      });
      expect(reencoded.layers.map((layer) => layer.diffID)).toEqual([diffID, diffID]);
      expect(reencoded.layers[0]?.suffix).toBe(gzip ? ".tar.zst" : ".tar.gz");
      const cancelled = new AbortController();
      cancelled.abort(new Error("cancelled"));
      await expect(
        stageOciLayout(Readable.from([archive]), join(tmp, "cancelled"), cancelled.signal, docker),
      ).rejects.toThrow();
      if (codec === "zstd:3") {
        // A truncated or aborted producer must release the encoder so another attempt can run.
        const short = archive.subarray(0, archive.indexOf(layer) + Math.floor(layer.length / 2));
        await expect(stageOciLayout(Readable.from([short]), join(tmp, "short"), signal, docker)).rejects.toThrow();
        const retry = await stageOciLayout(Readable.from([archive]), join(tmp, "retry"), signal, docker);
        expect(retry.configDigest).toBe(layout.configDigest);
        const controller = new AbortController();
        const failing = Readable.from(
          (function* () {
            yield short;
            controller.abort();
            yield archive.subarray(short.length);
          })(),
        );
        await expect(stageOciLayout(failing, join(tmp, "interrupted"), controller.signal, docker)).rejects.toThrow();
      }
      const corrupted = Buffer.from(archive);
      const at = corrupted.indexOf(layer) + 1;
      corrupted[at] = corrupted.readUInt8(at) ^ 1;
      await expect(stageOciLayout(Readable.from([corrupted]), join(tmp, "corrupt"), signal, docker)).rejects.toThrow(
        /digest/,
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  },
);
