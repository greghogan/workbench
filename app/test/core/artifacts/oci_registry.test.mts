import { requires } from "../../fixtures/prerequisite.mts";
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { expect, test, vi } from "vitest";
import { preparedImageTag } from "../../../src/core/artifacts/image-contract.ts";
import { dockerQuery } from "../../../src/core/artifacts/docker-query.ts";
import { findDockerImage } from "../../../src/core/artifacts/image-transfer-archive.ts";
import * as offlineProfiles from "../../../src/core/artifacts/offline-profiles.ts";
import { required } from "../../../src/core/runtime/values.mjs";
import { recordProject } from "../../fixtures/record-project.mjs";
import { distribution, git } from "../../fixtures/adoption.mjs";
import { ociImage, tarBytes } from "../../fixtures/oci-image.mts";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mts";
import {
  imageEnvelope,
  imageProofArtifactType,
  imageProofName,
  orasInstallation,
  registryImageProof,
  discoverRegistryImageProof,
  withOras,
} from "../../../src/core/artifacts/oci-signatures.ts";
import { publisherSigningPolicy, checkPublisherKeys } from "../../../src/core/artifacts/publisher-signatures.mts";
import {
  exportPublishedOciImage,
  confirmRegistryWrite,
  confirmImageAttachment,
  loadSignedOciImage,
  publishSignedOciImage,
  signAndPublishOciImage,
} from "../../../src/core/artifacts/signed-oci-image.ts";
import { toolDownloadPath } from "../../../src/core/toolchains/tool-downloads.ts";
import { stageOciLayout, streamDockerArchive } from "../../../src/core/artifacts/oci-archive-layout.ts";

// Docker Official Image for Distribution 3.1.2, pinned to its multi-platform index.
const registryImage =
  "docker.io/library/registry@sha256:82f6ff4a7f982960c8aa51617fea3aabc485df6e55cce80d22deb1de36f1bc3c";
const encodings = ["none", "gzip", "bzip2", "zstd"];

test(
  "a real registry carries image signatures and authenticated offline exports across compressions",
  { ...requires("Local registry integration", process.env.WORKBENCH_TEST_OCI_REGISTRY === "1"), timeout: 180_000 },
  async () => {
    const root = recordProject();
    const scratch = await mkdtemp(join(tmpdir(), "workbench-oci-registry-"));
    const signal = AbortSignal.timeout(150_000);
    let registry: string | undefined;
    let loadedImage: string | undefined;
    let signedImage: string | undefined;
    let signing: ReturnType<typeof publisherSigningFixture> | undefined;
    const oras = (...args: string[]) => withOras(root, signal, (run) => run.command(scratch, args));
    // Leave the default test environment isolated from Docker. Only this fixture owns real containers.
    const daemon = process.env.WORKBENCH_OCI_TEST_DOCKER_HOST ?? "unix:///var/run/docker.sock";
    const docker = (args: string[], deadline = signal) => dockerQuery(["--host", daemon, ...args], deadline);
    try {
      const tools = process.env.WORKBENCH_OCI_TEST_BIN;
      if (tools) {
        if (!isAbsolute(tools)) throw new Error("WORKBENCH_OCI_TEST_BIN must be an absolute directory");
        vi.stubEnv("PATH", [tools, process.env.PATH].join(delimiter));
      }
      const architecture = process.arch;
      if (process.platform !== "linux" || (architecture !== "x64" && architecture !== "arm64"))
        throw new Error("The registry check requires a native Linux x64 or ARM64 host");
      signing = publisherSigningFixture(root);
      vi.stubEnv("GNUPGHOME", signing.home);
      vi.stubEnv("WORKBENCH_CACHE_HOME", join(scratch, "cache"));
      vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
      if (process.env.WORKBENCH_OCI_TEST_ORAS_ARCHIVE) {
        const { asset } = orasInstallation(distribution);
        const download = toolDownloadPath(asset);
        await mkdir(dirname(download), { recursive: true });
        await copyFile(process.env.WORKBENCH_OCI_TEST_ORAS_ARCHIVE, download);
      }
      await writeFile(join(root, "container.json"), "{}\n");
      const config = join(root, "workbench/config.toml");
      const kinds = ["toolchain", "development"] as const;
      await writeFile(
        config,
        (await readFile(config, "utf8")) +
          kinds
            .map(
              (kind) => `
[[development.profiles]]
name = "${kind}"
builder = "native"
workspace = "host"
container_config = "container.json"
[development.profiles.offline]
${kind === "toolchain" ? 'kind = "toolchain"\n' : ""}inputs = ["container.json"]
`,
            )
            .join(""),
      );
      const prefix = "opt/workbench/cache";
      const layer = await tarBytes([
        [`${prefix}/downloads/tool.tar`, "original tool archive"],
        [`${prefix}/authentication/proof`, "acquisition proof"],
        [`${prefix}/go-mod/locked.zip`, "development dependency"],
      ]);
      const image = ociImage([layer], architecture === "x64" ? "amd64" : architecture, ["/bin/true"]);
      const layout = join(scratch, "layout");
      for (const [name, contents] of image.files) {
        const path = join(layout, name);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, contents);
      }
      const untagged = join(scratch, "untagged.oci.tar");
      const source = join(scratch, "source.oci.tar");
      await writeFile(source, await tarBytes([...image.files]));
      const staged = await stageOciLayout(source, join(scratch, "load-layout"), signal);
      await pipeline(streamDockerArchive(staged, signal), createWriteStream(untagged), { signal });
      await docker(["load", "--input", untagged]);
      vi.stubEnv("DOCKER_HOST", daemon);
      loadedImage = required(
        await findDockerImage([image.manifest.digest, image.config.digest], signal),
        "Docker did not load the fixture image",
      );
      const tags: unknown = JSON.parse(
        await docker(["image", "inspect", "--format", "{{json .RepoTags}}", loadedImage]),
      );
      expect(tags ?? []).toEqual([]);
      registry = await docker(["run", "--detach", "--rm", "--publish", "127.0.0.1::5000", registryImage]);
      const endpoint = await docker(["port", registry, "5000/tcp"]);
      if (!/^127\.0\.0\.1:[0-9]+$/.test(endpoint)) throw new Error("Expected an isolated loopback registry");
      const request = (path: string) => fetch(`http://${endpoint}${path}`, { signal: AbortSignal.timeout(3000) });
      await vi.waitFor(
        async () => {
          const response = await request("/v2/");
          await response.arrayBuffer();
          if (!response.ok) throw new Error(`Registry readiness returned ${String(response.status)}`);
        },
        { timeout: 10_000, interval: 200 },
      );

      for (const kind of kinds) {
        const repository = `${endpoint.replace(/^127\.0\.0\.1:/, "localhost:")}/${kind}`;
        const tagged = `${repository}:fixture`;
        await oras("cp", "--from-oci-layout", `${layout}:fixture`, tagged);
        const profile = offlineProfiles.offlineProfile(root, kind);
        const identity = {
          kind,
          profile: kind,
          target: `linux-${architecture}`,
          inputs: offlineProfiles.offlineInputs(root, profile, architecture),
        };
        const digestRef = repository + "@" + image.manifest.digest;
        await expect(registryImageProof(root, digestRef, identity, signal)).rejects.toThrow(
          "Published OCI image requires",
        );
        const proof = join(scratch, imageProofName);
        await writeFile(proof, imageEnvelope(identity, image.manifest.digest));
        const signer = await checkPublisherKeys(publisherSigningPolicy(root), ["release"], signal);
        await signer.sign("release", proof, proof + ".sig", signal);
        await expect(
          publishSignedOciImage(root, kind, architecture, scratch, tagged, image.manifest.digest),
        ).resolves.toBe(digestRef);
        await expect(
          publishSignedOciImage(root, kind, architecture, scratch, tagged, image.manifest.digest),
        ).resolves.toBe(digestRef);
        const { referrers } = JSON.parse(
          await oras("discover", "--artifact-type", imageProofArtifactType, "--format", "json", digestRef),
        ) as { referrers: unknown[] };
        expect(referrers).toHaveLength(1);
        await rm(proof);
        await rm(proof + ".sig");
        await expect(registryImageProof(root, digestRef, { ...identity, inputs: "wrong" }, signal)).rejects.toThrow(
          "No valid publisher signature",
        );
        const signed = await exportPublishedOciImage(
          root,
          kind,
          architecture,
          tagged,
          join(scratch, "signed-" + kind),
          encodings,
        );
        expect(signed).toHaveLength(encodings.length);
        expect(new Set(signed.map(({ imageDigest }) => imageDigest))).toEqual(new Set([image.manifest.digest]));
        for (const item of signed)
          expect(await readFile(join(item.directory, imageProofName), "utf8")).toBe(
            imageEnvelope(identity, image.manifest.digest),
          );
        const mirror = repository + "-mirror";
        const transfer = required(signed[0], "Missing signed OCI image transfer");
        await expect(
          publishSignedOciImage(root, kind, architecture, transfer.directory, mirror + ":fixture"),
        ).resolves.toBe(mirror + "@" + image.manifest.digest);
        await expect(
          registryImageProof(root, mirror + "@" + image.manifest.digest, identity, signal),
        ).resolves.toMatchObject({ contents: Buffer.from(imageEnvelope(identity, image.manifest.digest)) });
      }
      git(root, "add", ".");
      git(root, "commit", "-m", "Prepare image signing fixture");
      const profile = offlineProfiles.offlineProfile(root, "development");
      const inputs = offlineProfiles.offlineInputs(root, profile, architecture);
      vi.spyOn(offlineProfiles, "preparedOfflineProfile").mockReturnValue({
        version: 1,
        profile: profile.name,
        image: loadedImage,
        platform: `linux-${architecture}`,
        inputs,
        verified: new Date().toISOString(),
      });
      // The fixture has no runnable root filesystem. Actual offline qualification has its own checks.
      const qualified = vi
        .spyOn(offlineProfiles, "qualifyOfflineProfileImage")
        .mockImplementation((_root, _name, _architecture, candidate) => {
          signedImage = candidate;
          return Promise.resolve();
        });
      const destination = endpoint.replace(/^127\.0\.0\.1:/, "localhost:") + "/direct";
      const tag = destination + ":" + preparedImageTag(architecture, inputs);
      const published = await signAndPublishOciImage(root, profile.name, architecture, tag);
      await expect(signAndPublishOciImage(root, profile.name, architecture, tag)).resolves.toBe(published);
      expect(qualified).toHaveBeenCalledTimes(1);
      expect(qualified).toHaveBeenCalledWith(root, profile.name, architecture, signedImage, inputs);
      expect(signedImage).not.toBe(loadedImage);
      await expect(
        signAndPublishOciImage(root, profile.name, architecture, tag, "sha256:" + "0".repeat(64)),
      ).rejects.toThrow(/current registry manifest/);
      const manifest = JSON.parse(await oras("manifest", "fetch", published)) as { layers: { mediaType: string }[] };
      expect(manifest.layers.map((entry: { mediaType: string }) => entry.mediaType)).toEqual([
        "application/vnd.oci.image.layer.v1.tar+zstd",
        "application/vnd.oci.image.layer.v1.tar+zstd",
      ]);
      await expect(
        registryImageProof(
          root,
          published,
          {
            kind: "development",
            profile: profile.name,
            inputs,
            target: `linux-${architecture}`,
          },
          signal,
        ),
      ).resolves.toHaveProperty("signature");
      // Changing only the transport must replace the very same prepared tag under its verified prior digest.
      vi.spyOn(offlineProfiles, "offlineProfile").mockReturnValue({
        ...profile,
        offline: { ...profile.offline, layer_compression: "gzip:2" },
      });
      await expect(signAndPublishOciImage(root, profile.name, architecture, tag)).rejects.toThrow(/--replace/);
      const replaced = await signAndPublishOciImage(root, profile.name, architecture, tag, published.split("@")[1]);
      expect(replaced).not.toBe(published);
      expect(await oras("manifest", "fetch", tag)).toContain("application/vnd.oci.image.layer.v1.tar+gzip");
      expect(await oras("manifest", "fetch", published)).toContain("application/vnd.oci.image.layer.v1.tar+zstd");
      await expect(signAndPublishOciImage(root, profile.name, architecture, tag)).resolves.toBe(replaced);
      expect(qualified).toHaveBeenCalledTimes(2);
      await expect(
        signAndPublishOciImage(root, profile.name, architecture, tag, published.split("@")[1]),
      ).rejects.toThrow(/current registry manifest/);
      await expect(signAndPublishOciImage(root, profile.name, architecture, tag, "")).rejects.toThrow(
        /current registry manifest/,
      );
      const delivery = await exportPublishedOciImage(
        root,
        profile.name,
        architecture,
        tag,
        join(scratch, "load-signed"),
        ["gzip"],
      );
      const verify = vi
        .spyOn(offlineProfiles, "verifyOfflineProfile")
        .mockImplementation(async (_root, _name, _image, _architecture, transfer) => {
          expect(await transfer?.load()).toBe(signedImage);
        });
      const target = required(delivery[0], "Missing signed image export");
      await loadSignedOciImage(root, profile.name, architecture, target.directory);
      expect(verify).toHaveBeenCalledWith(
        root,
        profile.name,
        expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        architecture,
        expect.objectContaining({ inputs }),
      );
    } finally {
      try {
        if (registry) await docker(["container", "rm", "--force", "--volumes", registry], AbortSignal.timeout(15_000));
        if (signedImage) await docker(["image", "rm", "--no-prune", signedImage], AbortSignal.timeout(15_000));
        if (loadedImage) await docker(["image", "rm", loadedImage], AbortSignal.timeout(15_000));
      } finally {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        signing?.finish();
        await rm(scratch, { force: true, recursive: true });
        await rm(root, { force: true, recursive: true });
      }
    }
  },
);

test("OCI discovery permits repair only while the inventory can still be verified", async () => {
  const root = await mkdtemp(join(tmpdir(), "proof-inventory-"));
  try {
    const digest = "sha256:" + "1".repeat(64),
      identity = { kind: "toolchain" as const, inputs: "a".repeat(64), profile: "test", target: "linux-x64" };
    const files = [Buffer.from(imageEnvelope(identity, digest)), Buffer.from("signature")];
    const layers = files.map((bytes, i) => ({
      mediaType: i ? "application/pgp-signature" : "application/json",
      size: bytes.length,
      digest: "sha256:" + createHash("sha256").update(bytes).digest("hex"),
    }));
    const manifest = JSON.stringify({ artifactType: imageProofArtifactType, subject: { digest }, layers });
    async function discover(count: number, valid = false) {
      const referrers = Array.from({ length: count }, (_, i) => ({
        digest: "sha256:" + i.toString(16).padStart(64, "0"),
      }));
      return discoverRegistryImageProof(
        "example.org/test@" + digest,
        identity,
        root,
        new AbortController().signal,
        {
          command: (_cwd, args) => Promise.resolve(args[0] === "discover" ? JSON.stringify({ referrers }) : manifest),
          blob: (_cwd, reference) =>
            Promise.resolve(
              required(files[layers.findIndex((item) => reference.endsWith(item.digest))], "Unexpected request"),
            ),
        },
        () => (valid ? Promise.resolve() : Promise.reject(new Error("untrusted publisher"))),
      );
    }
    await expect(discover(0)).rejects.toMatchObject({ kind: "missing", repairable: true });
    await expect(discover(31)).rejects.toMatchObject({ repairable: true });
    await expect(discover(32)).rejects.toMatchObject({ repairable: false });
    await expect(discover(32, true)).resolves.toMatchObject({ signature: files[1] });
    await expect(discover(33, true)).rejects.toMatchObject({ repairable: false });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a lost attachment response cannot replay an OCI write", async () => {
  const controller = new AbortController();
  const attach = vi.fn(() => Promise.reject(new Error("connection lost")));
  const verify = vi.fn(() => Promise.resolve());
  await confirmImageAttachment(controller.signal, attach, verify);
  expect(attach).toHaveBeenCalledTimes(1);
  expect(verify).toHaveBeenCalledTimes(1);
  controller.abort();
  await expect(confirmImageAttachment(controller.signal, attach, verify)).rejects.toThrow();
  expect(attach).toHaveBeenCalledTimes(1);
});

test("ambiguous registry writes require the exact tag digest without a second write", async () => {
  const stop = new AbortController();
  const lost = new Error("lost response");
  const write = vi.fn(() => Promise.reject(lost));
  const run = (inspect: () => Promise<string>) =>
    confirmRegistryWrite(stop.signal, write, "registry/image:v1", "expected", inspect);
  await run(() => Promise.resolve("expected"));
  await expect(run(() => Promise.resolve("other"))).rejects.toBe(lost);
  await expect(run(() => Promise.reject(new Error("unavailable")))).rejects.toBeInstanceOf(AggregateError);
  stop.abort();
  await expect(run(() => Promise.resolve("expected"))).rejects.toMatchObject({ name: "AbortError" });
  expect(write).toHaveBeenCalledTimes(3);
});
