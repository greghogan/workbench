import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import {
  publisherSigningPolicy,
  stagePublisherSignatures,
  verifyPublisherFiles,
} from "../../../src/core/artifacts/publisher-signatures.mts";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mts";

test("publication verifies exact archive bytes and enforces each signing subkey", async (context) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-signatures-"));
  let publisher: ReturnType<typeof publisherSigningFixture> | undefined;
  try {
    publisher = publisherSigningFixture(root, (reason) => context.skip(reason));
    const signing = join(root, "provided");
    mkdirSync(signing);
    const file = join(root, "example-linux-x64.tar.zst");
    const signature = join(signing, "example-linux-x64.tar.zst.sig");
    const signal = AbortSignal.timeout(10_000);
    writeFileSync(file, "tested archive");
    publisher.sign(file, signature);
    const staged = await stagePublisherSignatures(root, [file], signing, signal);
    expect(staged).toEqual([{ file, signature: `${file}.sig` }]);
    const policy = publisherSigningPolicy(root);
    await expect(verifyPublisherFiles(policy, "toolchain", staged, signal)).rejects.toThrow(/fingerprint/);
    writeFileSync(file, "different archive");
    await expect(verifyPublisherFiles(policy, "release", staged, signal)).rejects.toThrow(/signature/);
  } finally {
    publisher?.finish();
    rmSync(root, { recursive: true, force: true });
  }
});
