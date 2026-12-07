import { expect, test } from "vitest";
import { defaultImagePruneSelection, supersededImages } from "../../../src/core/artifacts/image-retention.ts";
import type { LocalImageEntry, LocalImageReport } from "../../../src/core/artifacts/image-contract.ts";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function entry(reference: string, verified?: string): LocalImageEntry {
  return {
    key: reference,
    checkout: "/project",
    profile: "native",
    reference,
    image: `sha256:${reference}`,
    bytes: 1000,
    lock: "/profile",
    receipt: "/profile",
    identity: reference,
    catalog: `/catalog/${reference}`,
    platform: "linux-x64",
    ...(verified ? { verified } : {}),
  };
}
const first = "2026-10-01T00:00:00Z",
  second = "2026-10-02T00:00:00Z",
  third = "2026-10-03T00:00:00Z";

test("a verified active replacement retires older images while keeping attached images and other consumers' requirements", () => {
  const old = entry("old", first),
    working = { ...entry("current", second), blockedBy: "container", blockedReason: "attached" as const };
  const report: LocalImageReport = { location: "local", entries: [old, working], issues: [] };
  const shared = {
    ...old,
    owners: [
      { checkout: "/project", profile: "native" },
      { checkout: "/other", profile: "native" },
    ],
  };
  expect(supersededImages({ ...report, entries: [shared, working] }, "/project", new Set([working.image]), 1)).toEqual(
    [],
  );
  expect(supersededImages(report, "/project", new Set([working.image]), 1)).toEqual([old]);
  expect(supersededImages(report, "/project", new Set([working.image, old.image]), 1)).toEqual([]);
  expect(
    supersededImages(
      { ...report, entries: [{ ...old, blockedBy: "container", blockedReason: "attached" }, working] },
      "/project",
      new Set([working.image]),
      1,
    ),
  ).toEqual([]);
  expect(supersededImages(report, "/project", new Set([working.image]), 0)).toEqual([]);
});

test("unverified or changed replacements cannot retire images; newer failed attempts, separate profiles and platforms remain", () => {
  const old = entry("old", first),
    working = entry("current", second),
    failed = { ...entry("failed"), assembled: third };
  const different = { ...old, reference: "arm", image: "arm", platform: "linux-arm64" };
  const other = { ...old, reference: "other", image: "other", profile: "guix" };
  const report: LocalImageReport = { location: "local", entries: [old, working, failed, different, other], issues: [] };
  expect(supersededImages(report, "/project", new Set(), 1)).toEqual([]);
  expect(supersededImages(report, "/project", new Set([working.image]), 1)).toEqual([old]);
  expect(
    supersededImages(
      { ...report, entries: [old, { ...working, blockedBy: "changed", blockedReason: "changed" }] },
      "/project",
      new Set([working.image]),
      1,
    ),
  ).toEqual([]);
  expect(
    supersededImages({ ...report, issues: ["unknown ownership"] }, "/project", new Set([working.image]), 1),
  ).toEqual([]);
});

test("interactive cleanup preselects superseded tags after a replacement is accepted", () => {
  const directory = mkdtempSync(join(tmpdir(), "workbench-retained-receipt-"));
  try {
    const receipt = join(directory, "profile.json");
    const old = { ...entry("old", first), receipt };
    const current = { ...entry("current", second), receipt, image: `sha256:${"1".repeat(64)}` };
    const pending = { ...entry("pending"), receipt, assembled: third };
    const report: LocalImageReport = { location: "local", entries: [old, current, pending], issues: [] };
    expect(defaultImagePruneSelection(report)).toEqual(new Set());
    writeFileSync(receipt, JSON.stringify({ ...current, version: 1, inputs: "a".repeat(64) }));
    expect(defaultImagePruneSelection(report)).toEqual(new Set(["old"]));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a different checkout can retain the same image under another tag while an independent image retires", () => {
  const old = entry("old", first),
    other = entry("other", first),
    working = entry("current", second);
  const away = { ...entry("away", first), checkout: "/offline", image: old.image };
  expect(
    supersededImages(
      { location: "local", entries: [away, old, other, working], issues: [] },
      "/project",
      new Set([working.image]),
      1,
    ),
  ).toEqual([other]);
});
