import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { stageOciLayout, writeOciArchive } from "../../../src/core/artifacts/oci-archive-layout.ts";
import { stageOciHostInputs } from "../../../src/core/artifacts/oci-host-inputs.ts";
import { withOciHostInputs } from "../../../src/core/artifacts/oci-host-import.ts";
import * as offlineProfiles from "../../../src/core/artifacts/offline-profiles.ts";
import { artifactPlan, decodeArtifactCatalog } from "../../../src/core/artifacts/artifact-catalog.ts";
import { importFileArtifact } from "../../../src/core/artifacts/artifact-files.ts";
import * as nativeArchive from "../../../src/core/artifacts/native-archive.ts";
import { required } from "../../../src/core/runtime/invariants.ts";
import { webServers } from "../../fixtures/web.mjs";
import { distribution } from "../../fixtures/adoption.mjs";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mts";

import { jsonBytes as encoded, ociImage, sha256 as digest, tarBytes } from "../../fixtures/oci-image.mts";

const fixtures = webServers();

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
      const expected = [
        { path: `${base}/authentication/proof`, mode: 0o600, size: 14, sha256: digest("upstream proof") },
        { path: `${base}/downloads/tool`, mode: 0o600, size: 24, sha256: digest("current original archive") },
      ];
      expect(await stageOciHostInputs(staged, inputs, "toolchain", signal)).toEqual(expected);
      expect(await readFile(join(inputs, "downloads/tool"), "utf8")).toBe("current original archive");
      for (const codec of ["gz", "bz2", "zst"]) {
        const destination = join(root, `image.oci.tar.${codec}`);
        await writeOciArchive(staged, destination, join(root, "packing"), signal);
        const exported = await stageOciLayout(destination, join(root, codec), signal);
        expect(exported.digest).toBe(manifest.digest);
        const development = await stageOciHostInputs(
          exported,
          join(root, `development-${codec}`),
          "development",
          signal,
        );
        expect(development).toEqual([
          ...expected,
          { path: `${base}/go-mod/dependency.zip`, mode: 0o600, size: 12, sha256: digest("locked input") },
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

test.skipIf(process.platform !== "linux")(
  "signed OCI inputs reach the installer only with the matching publisher, image, and project inputs",
  async (context) => {
    const root = fixtures.project();
    const transfer = await mkdtemp(join(tmpdir(), "workbench-oci-signed-import-"));
    let signing: ReturnType<typeof publisherSigningFixture> | undefined;
    try {
      signing = publisherSigningFixture(root, (reason) => context.skip(reason));
      vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
      vi.stubEnv("WORKBENCH_CACHE_HOME", join(transfer, "cache"));
      vi.stubEnv("WORKBENCH_STORAGE_ROOT", join(transfer, "cache"));
      const inputs = "a".repeat(64);
      vi.spyOn(offlineProfiles, "offlineProfile").mockReturnValue({
        name: "fixture",
        builder: "native",
        workspace: "devcontainer",
        container_config: "devcontainer.json",
        offline: { kind: "toolchain", inputs: [], verify: ["verify"] },
      });
      const currentInputs = vi.spyOn(offlineProfiles, "offlineInputs").mockReturnValue(inputs);
      const source = "opt/workbench/cache/downloads/tool.tar";
      const contents = "original tool bytes";
      const filesystem = await tarBytes([[source, contents]]);
      const architecture = process.arch === "arm64" ? "arm64" : "x64";
      const platform = `linux-${architecture}` as const;
      const { files, manifest: image } = ociImage([filesystem], architecture === "x64" ? "amd64" : architecture);
      await writeFile(join(transfer, "image.oci.tar"), await tarBytes([...files]));
      const manifest = join(transfer, "host-import.json");
      const signature = manifest + ".sig";
      const proof = encoded({
        files: [{ mode: 0o600, path: source, sha256: digest(contents), size: contents.length }],
        imageDigest: image.digest,
        inputs,
        kind: "toolchain",
        target: platform,
        version: 1,
      });
      await writeFile(manifest, proof);
      signing.sign(manifest, signature, "toolchain");
      const installer = vi.fn((cache: string) => readFile(join(cache, "downloads/tool.tar"), "utf8"));
      const install = () => withOciHostInputs(root, transfer, "fixture", architecture, "toolchain", installer);
      await expect(install()).resolves.toBe(contents);
      const catalog = decodeArtifactCatalog(
        {
          schema_version: 1,
          targets: { local: { platform } },
          recipes: {
            inputs: { owner: "demo", native_profile: "fixture", bootstrap_image: "sha256:" + "a".repeat(64) },
          },
          profiles: {
            local: {
              builder: "native",
              projects: ["demo"],
              variants: [{ target: "local", kind: "toolchain", recipe: "inputs", formats: ["archive"] }],
            },
          },
        },
        new Set(["demo"]),
      );
      const [variant] = artifactPlan(catalog, { profiles: ["local"], kinds: ["toolchain"] });
      const row = required(variant, "Native archive fixture");
      const qualifier = vi
        .spyOn(nativeArchive, "runNativeArchivePreparation")
        .mockImplementation(async (_root, _source, cache, _profile, _bootstrap, kind, phase) => {
          expect([kind, phase]).toEqual(["toolchain", "verify"]);
          expect(await readFile(join(cache, "downloads/tool.tar"), "utf8")).toBe(contents);
          await writeFile(join(cache, "downloads/generated"), "qualification output");
        });
      const imported = await importFileArtifact(root, row, transfer, undefined);
      expect(qualifier).toHaveBeenCalledOnce();
      expect(imported.manifest.verification?.sha256).toBe(imported.manifest.sha256);
      const restored = join(transfer, "restored");
      await nativeArchive.restoreNativeArchive(
        join(imported.directory, imported.manifest.file),
        restored,
        {
          platform,
          kind: "toolchain",
          profile: "fixture",
          inputs: imported.manifest.inputs,
          requirements: row.requirements,
          bootstrapImage: "sha256:" + "a".repeat(64),
        },
        imported.manifest.sha256,
      );
      expect(await readFile(join(restored, "downloads/tool.tar"), "utf8")).toBe(contents);
      await expect(readFile(join(restored, "downloads/generated"))).rejects.toMatchObject({ code: "ENOENT" });

      currentInputs.mockReturnValue("b".repeat(64));
      await expect(install()).rejects.toThrow(/selected native profile/);
      currentInputs.mockReturnValue(inputs);
      await writeFile(manifest, Buffer.concat([proof, Buffer.from("\n")]));
      await expect(install()).rejects.toThrow(/signature/);
      expect(installer).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
      signing?.finish();
      await rm(transfer, { force: true, recursive: true });
    }
  },
);
