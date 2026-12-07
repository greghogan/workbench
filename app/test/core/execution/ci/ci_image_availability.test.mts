import { diagnosticError, UserFacingError } from "../../../../src/core/diagnostics/diagnostics.mjs";
import { promised } from "../../../fixtures/promised.mjs";
import { AcquisitionRejected, AcquisitionReason } from "../../../../src/core/toolchains/acquisition/network-retry.mts";
import { acquireCommand } from "../../../../src/core/toolchains/acquisition/network-command.mts";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  acquireCIImage,
  resolveCIImage,
  restoreCIImage,
  verifyCIImages,
} from "../../../../src/core/execution/ci/ci-images.ts";
import { readConfig } from "../../../../src/core/projects/project-configuration.ts";
import { ciTargets } from "../../../../src/core/execution/ci/ci-targets.ts";
import {
  offlineProfile,
  offlineInputs,
  imageReferenceForInputs,
} from "../../../../src/core/artifacts/offline-profiles.ts";
import { registryImageDigest, registryImageStatus } from "../../../../src/core/artifacts/registry-images.ts";
import * as artifactCatalog from "../../../../src/core/artifacts/artifact-catalog.ts";
import { executeCI } from "../../../../src/core/execution/ci/support/ci-lifecycle.mjs";
import { ImageSignatureError, verifyPublishedImage } from "../../../../src/core/artifacts/oci-signatures.ts";
import { hasPublisherSigningPolicy } from "../../../../src/core/artifacts/publisher-signatures.mts";

vi.mock("../../../../src/core/toolchains/acquisition/network-command.mts", () => ({ acquireCommand: vi.fn() }));
vi.mock("../../../../src/core/projects/project-configuration.ts", () => ({ readConfig: vi.fn() }));
vi.mock("../../../../src/core/execution/ci/ci-targets.ts", () => ({ ciTargets: vi.fn() }));
vi.mock("../../../../src/core/artifacts/offline-profiles.ts", () => ({
  offlineProfile: vi.fn(),
  offlineInputs: vi.fn(),
  imageReferenceForInputs: vi.fn(),
}));
vi.mock("../../../../src/core/artifacts/registry-images.ts", () => ({
  registryImageStatus: vi.fn(),
  registryImageDigest: vi.fn(),
}));
vi.mock("../../../../src/core/artifacts/oci-signatures.ts", async (original) => ({
  ...(await original<typeof import("../../../../src/core/artifacts/oci-signatures.ts")>()),
  verifyPublishedImage: vi.fn(),
  withPublishedImageVerification: (
    root: string,
    signal: AbortSignal,
    action: (
      verify: (reference: string, identity: Parameters<typeof verifyPublishedImage>[2]) => Promise<void>,
    ) => Promise<unknown>,
  ) => action((reference, identity) => verifyPublishedImage(root, reference, identity, signal)),
}));
vi.mock("../../../../src/core/artifacts/publisher-signatures.mts", async (original) => ({
  ...(await original<typeof import("../../../../src/core/artifacts/publisher-signatures.mts")>()),
  hasPublisherSigningPolicy: vi.fn(),
}));
vi.mock("../../../../src/core/execution/ci/support/ci-lifecycle.mjs", async (original) => ({
  ...(await original<typeof import("../../../../src/core/execution/ci/support/ci-lifecycle.mjs")>()),
  executeCI: vi.fn(),
}));

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.mocked(readConfig).mockReturnValue({ ci: { images: { native: "native", nix: "nix" } } });
  vi.mocked(offlineProfile).mockImplementation((_root, name) => ({
    name,
    builder: name === "nix" ? "nix" : "native",
    workspace: "devcontainer",
    offline: { inputs: [], verify: [], registry: `ghcr.io/fixture/${name}` },
  }));
  vi.mocked(offlineInputs).mockReturnValue("a".repeat(64));
  vi.mocked(imageReferenceForInputs).mockImplementation(
    (_root, { name }, _inputs, architecture = process.arch) => `ghcr.io/fixture/${name}:linux-${architecture}-inputs`,
  );
  vi.mocked(registryImageStatus).mockResolvedValue({ state: "available" });
  vi.mocked(hasPublisherSigningPolicy).mockReturnValue(false);
  const target = (
    architecture: string,
    environment = "native",
    os = "linux",
  ): ReturnType<typeof ciTargets>[number] => ({
    id: `${os}-${architecture}-${environment}`,
    path: ".",
    kind: environment === "native" ? "native" : "environment",
    os,
    architecture,
    environment,
    checks: [],
    phases: [],
    release: false,
  });
  vi.mocked(ciTargets).mockReturnValue([
    target("x64"),
    target("x64"),
    target("arm64"),
    target("x64", "nix"),
    target("arm64", "native", "macos"),
  ]);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

test("availability covers the configured image platforms once without acquiring or building layers", async () => {
  await verifyCIImages("/fixture");
  expect(vi.mocked(registryImageStatus).mock.calls.map(([reference]) => reference)).toEqual([
    "ghcr.io/fixture/native:linux-x64-inputs",
    "ghcr.io/fixture/native:linux-arm64-inputs",
    "ghcr.io/fixture/nix:linux-x64-inputs",
  ]);
  expect(executeCI).not.toHaveBeenCalled();
});

test("a package-only target requires the matching published toolchain image", async () => {
  vi.spyOn(artifactCatalog, "readArtifactCatalog").mockReturnValue(
    artifactCatalog.decodeArtifactCatalog(
      {
        schema_version: 1,
        targets: { arm: { platform: "linux-arm64" } },
        recipes: { release: { owner: "fixture", inputs: ["flake.lock"], build: ["true"], verify: ["true"] } },
        profiles: {
          nix: {
            builder: "nix",
            projects: ["fixture"],
            variants: [{ target: "arm", kind: "release", recipe: "release", formats: ["archive"] }],
          },
        },
      },
      new Set(["fixture"]),
    ),
  );
  vi.mocked(offlineProfile).mockReturnValue({
    name: "nix",
    builder: "nix",
    workspace: "devcontainer",
    offline: { kind: "toolchain", inputs: [], verify: [], registry: "ghcr.io/fixture/nix" },
  });
  await verifyCIImages("/fixture");
  expect(registryImageStatus).toHaveBeenCalledWith("ghcr.io/fixture/nix:linux-arm64-inputs", expect.anything());

  vi.mocked(readConfig).mockReturnValue({});
  await expect(verifyCIImages("/fixture")).rejects.toThrow("nix CI release packaging requires ci.images.nix");
});

test("missing images and unavailable registries block the push with actionable distinctions", async () => {
  vi.mocked(registryImageStatus).mockImplementation((reference) =>
    promised(() =>
      reference.includes("native:linux-arm64")
        ? { state: "missing" }
        : reference.includes("/nix:")
          ? { state: "unavailable", detail: "access denied" }
          : { state: "available" },
    ),
  );
  const error: unknown = await verifyCIImages("/fixture").catch((error: unknown) => error);
  expect(error).toBeInstanceOf(UserFacingError);
  const details = diagnosticError(error);
  expect(details.summary).toContain("Not published:\n  - native (linux-arm64)");
  expect(details.summary).toContain("Registry check failed:\n  - nix (linux-x64)");
  expect(details.summary).toContain("workbench development publish --help");
  expect(details.summary).not.toContain("ghcr.io/");
  const causes = details.causes?.[0]?.causes;
  expect(causes).toHaveLength(2);
  expect(causes?.[0]?.message).toContain("ghcr.io/fixture/native:linux-arm64-inputs");
  expect(causes?.[1]?.message).toContain("ghcr.io/fixture/nix:linux-x64-inputs");
  expect(causes?.[1]?.message).toContain("access denied");
  expect(registryImageStatus).toHaveBeenCalledTimes(3);
  expect(executeCI).not.toHaveBeenCalled();
});

test("a registry outage does not misreport images as missing or recommend rebuilding", async () => {
  vi.mocked(registryImageStatus).mockResolvedValue({ state: "unavailable", detail: "connection timed out" });
  const error: unknown = await verifyCIImages("/fixture").catch((error: unknown) => error);
  const details = diagnosticError(error);
  expect(details.summary).toContain("Registry check failed");
  expect(details.summary).toContain("Check registry connectivity and authentication");
  expect(details.summary).not.toContain("Not published");
  expect(details.summary).not.toContain("Prepare");
  expect(details.causes?.[0]?.causes).toHaveLength(3);
  expect(executeCI).not.toHaveBeenCalled();
});

test("signed preflight distinguishes missing images and proofs and checks the exact digest without pulling", async () => {
  vi.mocked(hasPublisherSigningPolicy).mockReturnValue(true);
  const digest = `sha256:${"b".repeat(64)}`;
  vi.mocked(registryImageDigest).mockImplementation((tag) =>
    Promise.resolve(tag.includes("linux-arm64") ? undefined : `${tag.slice(0, tag.lastIndexOf(":"))}@${digest}`),
  );
  vi.mocked(verifyPublishedImage).mockImplementation((_root, _reference, { profile }) =>
    Promise.reject(new ImageSignatureError(profile === "native" ? "missing" : "invalid", "signature unavailable")),
  );
  const error: unknown = await verifyCIImages("/fixture").catch((error: unknown) => error);
  const details = diagnosticError(error);
  expect(details.summary).toContain("Not published:\n  - native (linux-arm64)");
  expect(details.summary).toContain("Publisher signature missing:\n  - native (linux-x64)");
  expect(details.summary).toContain("Publisher signature invalid:\n  - nix (linux-x64)");
  expect(verifyPublishedImage).toHaveBeenCalledWith(
    "/fixture",
    `ghcr.io/fixture/native@${digest}`,
    { profile: "native", inputs: "a".repeat(64), target: "linux-x64", kind: "development" },
    expect.anything(),
  );
  expect(registryImageStatus).not.toHaveBeenCalled();
  expect(executeCI).not.toHaveBeenCalled();
});

test("projects without prepared CI images need no registry client", async () => {
  vi.mocked(readConfig).mockReturnValue({});
  await verifyCIImages("/fixture");
  expect(ciTargets).not.toHaveBeenCalled();
  expect(registryImageStatus).not.toHaveBeenCalled();
});

test("hosted planning selects an immutable native image from registry metadata alone", async () => {
  const registry = await vi.importActual<typeof import("../../../../src/core/artifacts/registry-images.ts")>(
    "../../../../src/core/artifacts/registry-images.ts",
  );
  vi.mocked(registryImageDigest).mockImplementation(registry.registryImageDigest);
  const digest = `sha256:${"b".repeat(64)}`;
  vi.mocked(acquireCommand).mockResolvedValueOnce(JSON.stringify(digest));
  await expect(resolveCIImage("/fixture", "native", "arm64", undefined, new AbortController().signal)).resolves.toEqual(
    {
      version: 1,
      profile: "native",
      platform: "linux-arm64",
      reference: "ghcr.io/fixture/native:linux-arm64-inputs",
      inputs: "a".repeat(64),
      published: `ghcr.io/fixture/native@${digest}`,
    },
  );
  expect(acquireCommand).toHaveBeenCalledOnce();
  expect(executeCI).not.toHaveBeenCalled();
});

test.skipIf(process.platform !== "linux" || !["x64", "arm64"].includes(process.arch))(
  "CI image acquisition fails on missing publication without running preparation",
  async () => {
    vi.mocked(acquireCommand).mockRejectedValue(
      new AcquisitionRejected("manifest unknown", undefined, AcquisitionReason.Missing),
    );
    await expect(acquireCIImage("/fixture", "native")).rejects.toThrow(/Required CI image is not published/);
    expect(acquireCommand).toHaveBeenCalledOnce();
    expect(executeCI).not.toHaveBeenCalled();
  },
);

test.skipIf(process.platform !== "linux" || !["x64", "arm64"].includes(process.arch))(
  "transferred images restore the exact published digest across Docker image stores and reject invalid handoffs",
  async () => {
    const published = `ghcr.io/fixture/native@sha256:${"c".repeat(64)}`;
    const handoff = {
      version: 1 as const,
      profile: "native",
      platform: process.arch === "x64" ? ("linux-x64" as const) : ("linux-arm64" as const),
      inputs: "a".repeat(64),
      reference: `ghcr.io/fixture/native:linux-${process.arch}-inputs`,
      published,
    };
    const inspected = {
      Id: `sha256:${"b".repeat(64)}`,
      Os: "linux",
      Architecture: process.arch === "x64" ? "amd64" : "arm64",
      RepoDigests: [`ghcr.io/fixture/native@sha256:${"d".repeat(64)}`, published],
      Config: { Labels: { "org.workbench.inputs": handoff.inputs, "org.workbench.builder": "native" } },
    };
    vi.mocked(acquireCommand).mockResolvedValue("");
    vi.mocked(executeCI).mockImplementation((_command, args) =>
      Promise.resolve(args[0] === "pull" ? "" : JSON.stringify(inspected)),
    );
    await expect(restoreCIImage("/fixture", "native", handoff)).resolves.toMatchObject(handoff);
    expect(vi.mocked(acquireCommand).mock.calls[0]?.slice(1, 3)).toEqual(["docker", ["pull", published]]);
    vi.mocked(executeCI).mockClear();
    await expect(restoreCIImage("/fixture", "native", { ...handoff, inputs: "e".repeat(64) })).rejects.toThrow(
      /current inputs/,
    );
    expect(executeCI).not.toHaveBeenCalled();
    inspected.Id = published.slice(published.indexOf("@") + 1);
    await expect(restoreCIImage("/fixture", "native", handoff)).resolves.toMatchObject({ image: inspected.Id });
    inspected.Architecture = process.arch === "x64" ? "arm64" : "amd64";
    await expect(restoreCIImage("/fixture", "native", handoff)).rejects.toThrow(/native platform/);
    inspected.Architecture = process.arch === "x64" ? "amd64" : "arm64";
    inspected.Config.Labels["org.workbench.inputs"] = "d".repeat(64);
    await expect(restoreCIImage("/fixture", "native", handoff)).rejects.toThrow(/declared inputs/);
    inspected.Config.Labels["org.workbench.inputs"] = handoff.inputs;
    inspected.RepoDigests = [`ghcr.io/fixture/native@sha256:${"d".repeat(64)}`];
    await expect(restoreCIImage("/fixture", "native", handoff)).rejects.toThrow(/no immutable registry identity/);
  },
);
