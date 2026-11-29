import { mkdtempSync, mkdirSync, symlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  checkPublisherKeys,
  usableSigningSubkey,
  publisherSigningPolicy,
  stagePublisherSignatures,
  verifyPublisherFiles,
} from "../../../src/core/artifacts/publisher-signatures.mts";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mts";

test("publication verifies exact archive bytes and enforces each signing subkey", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-signatures-"));
  let publisher: ReturnType<typeof publisherSigningFixture> | undefined;
  try {
    publisher = publisherSigningFixture(root);
    const signing = join(root, "provided");
    mkdirSync(signing);
    const file = join(root, "example-linux-x64.tar.zst");
    const signature = join(signing, "example-linux-x64.tar.zst.sig");
    const signal = AbortSignal.timeout(60_000);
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

test("publisher signing selects the enrolled keyring and respects explicit CI isolation", async () => {
  // GnuPG binds an agent socket below the selected home. The macOS
  // runner's per-user TMPDIR plus both policy links exceeds sun_path.
  const root = mkdtempSync(join(process.platform === "darwin" ? "/private/tmp" : tmpdir(), "wb-sign-"));
  let publisher: ReturnType<typeof publisherSigningFixture> | undefined;
  try {
    publisher = publisherSigningFixture(root);
    const state = join(root, "state");
    mkdirSync(state);
    symlinkSync(join(root, "workbench"), join(state, "publisher-signing"), "junction");
    symlinkSync(publisher.home, join(root, "workbench", "gnupg"), "junction");
    vi.stubEnv("WORKBENCH_STATE_HOME", state);
    vi.stubEnv("GNUPGHOME", undefined);
    const policy = publisherSigningPolicy(root);
    const signal = AbortSignal.timeout(60_000);
    const signer = await checkPublisherKeys(policy, ["release", "toolchain"], signal);
    const file = join(root, "image-digest.json");
    writeFileSync(file, "qualified image");
    const signature = file + ".sig";
    expect(process.env.GNUPGHOME).toBeUndefined();
    vi.stubEnv("GNUPGHOME", join(root, "missing"));
    await expect(checkPublisherKeys(policy, ["release"], signal)).rejects.toThrow(/keyring directory is missing/);
    await signer.sign("release", file, signature, signal);
    await verifyPublisherFiles(policy, "release", [{ file, signature }], signal);
    const empty = join(root, "empty");
    mkdirSync(empty, { mode: 0o700 });
    vi.stubEnv("GNUPGHOME", empty);
    await expect(checkPublisherKeys(policy, ["release"], signal)).rejects.toThrow(/release signing subkey/);
  } finally {
    vi.unstubAllEnvs();
    publisher?.finish();
    rmSync(root, { recursive: true, force: true });
  }
});

test("publisher preflight binds an available signing subkey to its valid primary", () => {
  const key = (type: string, id: string, secret: string, expiry = "0", validity = "u", usage = "s") =>
    [type, validity, "", "", "", "", expiry, "", "", "", "", usage, "", "", secret].join(":") +
    "\nfpr:::::::::" +
    id +
    ":\n";
  const primary = key("sec", "parent", "#", "0", "u", "c");
  const sub = key("ssb", "child", "+");
  const usable = (listing: string) => usableSigningSubkey(listing, "parent", "child", 1000);
  expect(usable(primary + sub)).toBe(true);
  expect(usable(primary + key("ssb", "child", "D27600012401"))).toBe(true);
  expect(usable(primary + key("ssb", "child", "#"))).toBe(false);
  expect(usable(primary + key("ssb", "child", "+", "1"))).toBe(false);
  expect(usable(primary + key("ssb", "child", "+", "0", "u", "e"))).toBe(false);
  expect(usable(key("sec", "parent", "+", "0", "r") + sub)).toBe(false);
  expect(usable(primary + key("sec", "other", "+") + sub)).toBe(false);
});
