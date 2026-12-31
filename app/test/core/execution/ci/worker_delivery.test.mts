import { createWriteStream, mkdtempSync, rmSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import tar from "tar-stream";
import { test, expect } from "vitest";
import { receivePreparedExport } from "../../../../src/core/artifacts/image-transfer.ts";
import {
  parsePublication,
  assertPublicationAllowed,
  deliveryEvidence,
} from "../../../../src/core/execution/ci/worker-delivery.ts";
import { digest } from "../../../../src/core/execution/ci/worker-store.ts";
import type { WorkerTask } from "../../../../src/core/execution/ci/worker-job.ts";

const manifest = digest("verified");
const repository = "example.org:5000/tools/dev";
const reference = repository + ":native";
const registryDigest = "sha256:" + digest("published");
const inputs = digest("inputs");
const imageID = "sha256:" + digest("prepared");

test("publication checks exact repositories, replacement digests and manifest identity", () => {
  const publication = { reference, manifest, replace: registryDigest };
  expect(parsePublication(publication)).toEqual(publication);
  expect(() => {
    assertPublicationAllowed(publication, [repository]);
  }).not.toThrow();
  expect(() => {
    assertPublicationAllowed(publication, []);
  }).toThrow("authorized");
  expect(() => {
    assertPublicationAllowed({ reference: repository + "-other:native" }, [repository]);
  }).toThrow("authorized");
  expect(() => parsePublication({ ...publication, replace: "latest" })).toThrow("digest");
  expect(() => parsePublication({ ...publication, manifest: "latest" })).toThrow();
  expect(() => parsePublication({ ...publication, reference: "owner/dev:tag" })).toThrow("registry");
});

test("a resumed publication must have verification and an immutable digest in the requested repository", () => {
  const task = {
    operation: "publish",
    publication: { reference, manifest },
    profile: "native",
    platform: "linux-x64",
    inputs,
  } as WorkerTask;
  const file = { bytes: 1, blocks: [digest("x")] };
  const result = {
    manifest,
    profile: "native",
    architecture: "x64",
    inputs,
    verified: "2026-09-01T00:00:00.000Z",
    imageID,
    published: repository + "@" + registryDigest,
    metadata: file,
    archive: file,
  };
  expect(deliveryEvidence(task, result)).toEqual(result);
  for (const invalid of [
    { manifest: digest("changed") },
    { published: reference },
    { published: "example.org/other@" + registryDigest },
    { verified: "" },
    { inputs: digest("different") },
  ])
    expect(() => deliveryEvidence(task, { ...result, ...invalid })).toThrow();
  expect(() => deliveryEvidence({ ...task, operation: "export", expectedManifest: digest("changed") }, result)).toThrow(
    "export",
  );
});

test("an engine-free worker export validates and publishes only complete archives and preserves existing files", async () => {
  const parent = mkdtempSync(join(tmpdir(), "worker-export-"));
  try {
    const path = join(parent, "fixture.tar");
    const config = JSON.stringify({ os: "linux", architecture: "amd64" });
    const configName = digest(config) + ".json";
    const pack = tar.pack();
    const saved = pipeline(pack, createWriteStream(path));
    pack.entry({ name: configName }, config);
    pack.entry({ name: "manifest.json" }, JSON.stringify([{ Config: configName, Layers: [] }]));
    pack.finalize();
    await saved;
    const archive = readFileSync(path);
    const metadata = Buffer.from(
      JSON.stringify({
        version: 1,
        profile: "native",
        inputs,
        platform: "linux-x64",
        image: "sha256:" + digest(config),
        bytes: archive.length,
        sha256: digest(archive),
        verification: "verified",
      }),
    );
    const receive = (bytes: Buffer) =>
      receivePreparedExport(
        "native",
        "x64",
        inputs,
        { metadata, archive: Readable.from([bytes]) as AsyncIterable<Buffer> },
        digest(metadata),
        parent,
      );
    await expect(receive(archive.subarray(0, 256))).rejects.toThrow();
    expect(readdirSync(parent)).toEqual(["fixture.tar"]);
    const delivered = await receive(archive);
    expect(readFileSync(join(delivered.directory, "workbench-image.json"))).toEqual(metadata);
    expect(readFileSync(join(delivered.directory, "image.tar")).equals(archive)).toBe(true);
    expect(await receive(archive)).toEqual(delivered);
    writeFileSync(join(delivered.directory, "image.tar"), "preserve");
    await expect(receive(archive)).rejects.toThrow();
    expect(readFileSync(join(delivered.directory, "image.tar"), "utf8")).toBe("preserve");
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});
