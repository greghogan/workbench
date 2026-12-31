import { test, expect } from "vitest";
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
