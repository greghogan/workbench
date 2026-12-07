import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { promised } from "../../fixtures/promised.mjs";
import { required } from "../../../src/core/runtime/invariants.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test as baseTest, vi } from "vitest";
import {
  withProjectBuilder,
  inspectBuildkitCache,
  parseBuildkitPruneTotal,
  buildProjectImage,
  prepareVerifierImage,
} from "../../../src/core/artifacts/buildkit.ts";
import { inspectBuilderCache, pruneBuilderCache } from "../../../src/core/storage/builder-cache.ts";
import { keepCacheAsset } from "../../../src/core/projects/project-registry.ts";

const test = baseTest.skipIf(process.platform === "win32");
baseTest("BuildKit reclaim reports the daemon total independently of disk space", () => {
  expect(parseBuildkitPruneTotal("ID\tRECLAIMABLE\tSIZE\nrecord\ttrue\t960MB\nTotal:\t1.25GB\n")).toBe(1250000000);
  expect(parseBuildkitPruneTotal("Total:\t0B\n")).toBe(0);
  expect(parseBuildkitPruneTotal("Pruned two cache records")).toBeUndefined();
});

const state = vi.hoisted(() => ({
  volumes: [] as { Name: string; CreatedAt: string; Labels: Record<string, string> }[],
  containers: [] as {
    Id: string;
    Created: string;
    Config: { Image: string; Env: string[] };
    Mounts: { Name: string; Destination: string }[];
  }[],
  calls: [] as {
    command: string;
    args: string[];
    options: Parameters<typeof import("../../../src/core/execution/ci/support/ci-lifecycle.mjs").executeCI>[2];
  }[],
  image: "",
  token: "",
  name: "",
  engine: "engine-one",
  fail: false,
  failRemove: false,
  verifierImages: new Map<string, string>(),
  verifierBuilds: 0,
  verifierFailure: false,
  usageScans: 0,
}));
vi.mock("../../../src/core/execution/ci/support/ci-lifecycle.mjs", () => ({
  executeCI: vi.fn<typeof import("../../../src/core/execution/ci/support/ci-lifecycle.mjs").executeCI>(
    (command, args, options) => {
      return promised(() => {
        state.calls.push({ command, args, options });
        if (args[0] === "build" && args.includes("--tag")) {
          if (state.verifierFailure) throw new Error("verifier build failed");
          const tag = required(args[args.indexOf("--tag") + 1], "Missing verifier tag");
          state.verifierImages.set(tag, `sha256:${String(++state.verifierBuilds).padStart(64, "0")}`);
        }
        if (args[0] === "buildx" && args[1] === "create") {
          state.name = required(args[args.indexOf("--node") + 1], "Builder node name");
          state.image = required(
            args.find((arg: string) => arg.startsWith("image=")),
            'Expected fixture value: args.find((arg: string) => arg.startsWith("image="))',
          ).slice(6);
          state.token = required(
            args.find((arg: string) => arg.startsWith("env.WORKBENCH_BUILDER_TOKEN=")),
            'Expected fixture value: args.find((arg: string) => arg.startsWith("env.WORKBENCH_BUILDER_TOKEN="))',
          ).slice(4);
        }
        if (args[0] === "buildx" && args[1] === "inspect") {
          state.containers = [
            {
              Id: "c".repeat(64),
              Created: "created-container",
              Config: { Image: state.image, Env: [state.token] },
              Mounts: [{ Name: `buildx_buildkit_${state.name}_state`, Destination: "/var/lib/buildkit" }],
            },
          ];
          if (state.fail) throw new Error("bootstrap failed");
        }
        if (args[0] === "container" && args[1] === "rm") state.containers = [];
        if (args[0] === "volume" && args[1] === "rm") {
          if (state.failRemove) throw new Error("volume deletion failed");
          state.volumes = [];
        }
        return "";
      });
    },
  ),
}));
vi.mock("../../../src/core/artifacts/docker-query.js", () => ({
  dockerQuery: (args: string[]) => {
    const result = spawnSync("docker", args, { encoding: "utf8" });
    if (result.error || result.status !== 0) return Promise.reject(new Error(result.stderr, { cause: result.error }));
    return Promise.resolve(result.stdout.trim());
  },
}));
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: vi.fn(
    (
      command: string,
      args: string[],
      options: SpawnSyncOptionsWithStringEncoding,
      callback: (error: Error | null, stdout: string, stderr: string) => void,
    ) => {
      const result = spawnSync(command, args, options);
      callback(result.status === 0 ? null : new Error(result.stderr), result.stdout, result.stderr);
    },
  ),
  spawnSync: vi.fn((command: string, args: string[]) => {
    let result;
    if (command === "sh") result = "/usr/bin/docker";
    else if (args[0] === "info") result = state.engine;
    else if (args[0] === "buildx" && args[1] === "version") result = "github.com/docker/buildx v0.12.2";
    else if (args[0] === "image" && args[1] === "ls")
      result = state.verifierImages.get(args.at(-1)?.replace(/^reference=/, "") ?? "") ?? "";
    else if (args[0] === "image" && args[1] === "inspect") result = state.verifierImages.get(args.at(-1) ?? "") ?? "";
    else if (args[0] === "system") {
      state.usageScans++;
      result = state.volumes.map(({ Name }) => ({ Name, Size: "1.5GB", Links: 0 }));
    } else if (args[0] === "ps")
      result = args.includes("--no-trunc")
        ? state.containers.map(({ Id }) => Id).join("\n")
        : (state.containers[0]?.Id ?? "");
    else if (args[0] === "volume" && args[1] === "create") {
      state.volumes = [
        {
          Name: required(args.at(-1), "Volume name"),
          CreatedAt: "created-volume",
          Labels: Object.fromEntries(
            args
              .filter((arg: string) => arg.startsWith("org.workbench."))
              .map((arg: string) => {
                const separator = arg.indexOf("=");
                return [arg.slice(0, separator), arg.slice(separator + 1)] as const;
              }),
          ),
        },
      ];
      result = args.at(-1);
    } else if (args[0] === "volume" && args[1] === "ls") result = state.volumes.map(({ Name }) => Name).join("\n");
    else if (args[0] === "volume" && args[1] === "inspect")
      result = args.slice(2).map((name) => state.volumes.find(({ Name }) => Name === name));
    else if (args[0] === "container" && args[1] === "inspect") result = state.containers;
    else throw new Error(`Unexpected Docker operation: ${args.join(" ")}`);
    return { status: 0, stdout: typeof result === "string" ? result : JSON.stringify(result), stderr: "" };
  }),
}));
const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  state.volumes = [];
  state.containers = [];
  state.calls = [];
  state.engine = "engine-one";
  state.fail = false;
  state.failRemove = false;
  state.verifierImages.clear();
  state.verifierBuilds = 0;
  state.verifierFailure = false;
  state.usageScans = 0;
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-buildkit-test-"));
  temporary.push(root);
  writeFileSync(join(root, "docker"), "#!/bin/sh\nexit 0\n", { mode: 0o700 });
  vi.stubEnv("PATH", root);
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "cache"));
  vi.stubEnv("WORKBENCH_CONFIG_HOME", join(root, "config"));
  vi.stubEnv("WORKBENCH_STATE_HOME", join(root, "state"));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", process.cwd());
  vi.stubEnv("WORKBENCH_CONTAINER_CHECKOUT", root);
  return root;
}

test("verifier cache binds the lockfile and does not trust a replaced local tag after a failed rebuild", async () => {
  const root = fixture();
  for (const name of ["Dockerfile", "flake.nix", "flake.lock"]) writeFileSync(join(root, name), name);
  const base = "example.invalid/nix@sha256:" + "f".repeat(64);
  const prepare = (resources: string) => prepareVerifierImage(root, root, base, resources);
  const initial = await prepare("first-resources");
  expect(await prepare("first-resources")).toBe(initial);
  expect(state.verifierBuilds).toBe(1);

  const tag = required(state.verifierImages.keys().next().value, "Missing verifier tag");
  state.verifierImages.set(tag, "sha256:" + "c".repeat(64));
  state.verifierFailure = true;
  await expect(prepare("first-resources")).rejects.toThrow(/verifier build failed/);
  state.verifierFailure = false;
  const recovered = await prepare("first-resources");
  expect(recovered).not.toBe(initial);
  expect(await prepare("second-resources")).toBe(recovered);
  writeFileSync(join(root, "flake.lock"), "new lock");
  const revised = await prepare("first-resources");
  expect(revised).not.toBe(recovered);
  expect(await prepare("first-resources")).toBe(revised);
  expect(state.verifierBuilds).toBe(3);
});

test("builder inventory measures BuildKit separately from shared stores without Docker volume registrations", async () => {
  const root = fixture();
  await withProjectBuilder(root, () => Promise.resolve());
  const cache = join(root, "cache", "managed-stores", "nix", "a".repeat(24), "store");
  mkdirSync(cache, { recursive: true });
  writeFileSync(join(cache, "profile"), Buffer.alloc(8192));
  state.volumes.push({ Name: "unrelated", CreatedAt: "created-volume", Labels: {} });

  const scansBeforeInspection = state.usageScans;
  const report = await inspectBuilderCache();
  expect(report.issues).toEqual([]);
  expect(report.entries.map(({ builder, bytes }) => [builder, bytes])).toEqual([
    ["buildkit", 1_500_000_000],
    ["nix", 8192],
  ]);
  const shared = required(report.entries[1], "Shared store");
  await expect(pruneBuilderCache({ ...report, entries: [shared] })).rejects.toThrow(/not removable/);
  expect(state.volumes).toHaveLength(2);
  expect(state.usageScans - scansBeforeInspection).toBe(1);
});

test("project builds reuse an owned volume and leave the default builder unchanged", async () => {
  const root = fixture();
  let wrapper = "";
  await withProjectBuilder(root, async (client) => {
    wrapper = client.docker;
    expect(readFileSync(wrapper, "utf8")).toContain(`--builder '${client.name}' --load`);
    expect(client.env.BUILDX_CONFIG).toBeDefined();
    expect(
      required(
        (await inspectBuildkitCache(root)).entries[0],
        "Expected fixture value: inspectBuildkitCache(root).entries[0]",
      ).blockedBy,
    ).toMatch(/lock/);
    await expect(pruneBuilderCache(await inspectBuildkitCache(root))).rejects.toThrow(/not removable/);
  });
  expect(existsSync(wrapper)).toBe(false);
  const first = (await inspectBuildkitCache(root)).entries[0];
  expect(required(first, "Expected fixture value: first").bytes).toBe(1500000000);
  expect(required(first, "Expected fixture value: first").blockedBy).toBeUndefined();
  await buildProjectImage(root, ["--tag", "example:test", "/context"]);
  expect(
    required(
      (await inspectBuildkitCache(root)).entries[0],
      "Expected fixture value: inspectBuildkitCache(root).entries[0]",
    ).identity,
  ).toBe(required(first, "Expected fixture value: first").identity);
  expect(state.calls.filter(({ args }) => args.includes("create"))).toHaveLength(2);
  expect(state.calls.some(({ args }) => args.includes("--use"))).toBe(false);
  const build = state.calls.find(({ args }) => args[0] === "build");
  expect(required(build, "Expected fixture value: build").args).toEqual(["build", "--tag", "example:test", "/context"]);
  await pruneBuilderCache(await inspectBuildkitCache(root));
  expect(state.containers).toEqual([]);
  expect(state.volumes).toEqual([]);
  expect((await inspectBuildkitCache(root)).entries).toEqual([]);
});

test("successful builds collect only their owned builder; explicit keeps and disabled auto-pruning preserve its cache", async () => {
  const root = fixture();
  await withProjectBuilder(root, () => Promise.resolve());
  const collection = state.calls.filter(({ args }) => args[0] === "buildx" && args[1] === "prune");
  expect(collection).toHaveLength(2);
  expect(collection.every(({ args }) => args.includes("--builder") && args.includes(state.name.slice(0, -1)))).toBe(
    true,
  );
  const entry = required((await inspectBuildkitCache(root)).entries[0], "owned builder");
  keepCacheAsset(required(entry.receipt, "builder receipt"), true);
  state.calls = [];
  await withProjectBuilder(root, () => Promise.resolve());
  expect(state.calls.some(({ args }) => args[1] === "prune")).toBe(false);
  keepCacheAsset(required(entry.receipt, "builder receipt"), false);
  mkdirSync(join(root, "config"), { recursive: true });
  writeFileSync(join(root, "config/config.toml"), "[cache]\nauto_prune=false\n");
  state.calls = [];
  await withProjectBuilder(root, () => Promise.resolve());
  expect(state.calls.some(({ args }) => args[1] === "prune")).toBe(false);
});

test("failed builds never collect the builder cache needed for diagnosis and retry", async () => {
  const root = fixture();
  await expect(withProjectBuilder(root, () => Promise.reject(new Error("compilation failed")))).rejects.toThrow(
    /compilation failed/,
  );
  expect(state.calls.some(({ args }) => args[1] === "prune")).toBe(false);
});

test.each(["volume", "container", "engine"])("replaced %s identity blocks use and cleanup", async (kind) => {
  const root = fixture();
  await withProjectBuilder(root, () => {
    return promised(() => undefined);
  });
  const selected = await inspectBuildkitCache(root);
  if (kind === "volume")
    required(state.volumes[0], "Expected fixture value: state.volumes[0]").CreatedAt = "replacement";
  if (kind === "container")
    required(state.containers[0], "Expected fixture value: state.containers[0]").Id = "d".repeat(64);
  if (kind === "engine") state.engine = "engine-two";
  await expect(pruneBuilderCache(selected)).rejects.toThrow();
  expect(state.calls.some(({ args }) => args[1] === "rm")).toBe(false);
  if (kind !== "engine")
    await expect(
      withProjectBuilder(root, () => {
        return promised(() => undefined);
      }),
    ).rejects.toThrow(/ownership receipt/);
});

test("failed bootstrap records its owned partial installation and can recover", async () => {
  const root = fixture();
  state.fail = true;
  await expect(
    withProjectBuilder(root, () => {
      return promised(() => undefined);
    }),
  ).rejects.toThrow(/bootstrap failed/);
  expect(
    required(
      (await inspectBuildkitCache(root)).entries[0],
      "Expected fixture value: inspectBuildkitCache(root).entries[0]",
    ).blockedBy,
  ).toBeUndefined();
  state.fail = false;
  await withProjectBuilder(root, () => {
    return promised(() => undefined);
  });
  state.containers = []; // docker system prune may remove the daemon, preserving its labeled volume.
  await withProjectBuilder(root, () => {
    return promised(() => undefined);
  });
  expect(
    required(
      (await inspectBuildkitCache(root)).entries[0],
      "Expected fixture value: inspectBuildkitCache(root).entries[0]",
    ).blockedBy,
  ).toBeUndefined();
});

test("an unowned volume is never adopted by name", async () => {
  const root = fixture();
  await withProjectBuilder(root, () => {
    return promised(() => undefined);
  });
  const receipt = required(
    (await inspectBuildkitCache(root)).entries[0],
    "Expected fixture value: inspectBuildkitCache(root).entries[0]",
  ).receipt;
  rmSync(required(receipt, "Fixture value receipt"));
  state.containers = [];
  await expect(
    withProjectBuilder(root, () => {
      return promised(() => undefined);
    }),
  ).rejects.toThrow(/ownership receipt/);
  expect(state.volumes).toHaveLength(1);
});

test("foreign attachments and malformed ownership receipts stay protected", async () => {
  const root = fixture();
  await withProjectBuilder(root, () => {
    return promised(() => undefined);
  });
  const entry = (await inspectBuildkitCache(root)).entries[0];
  state.containers.push({ ...required(state.containers[0], "Owned container"), Id: "foreign" });
  expect(
    required(
      (await inspectBuildkitCache(root)).entries[0],
      "Expected fixture value: inspectBuildkitCache(root).entries[0]",
    ).blockedBy,
  ).toMatch(/another Docker container/);
  writeFileSync(
    required(
      required(entry, "Expected fixture value: entry").receipt,
      'Fixture value required(entry, "Expected fixture value: entry").receipt',
    ),
    JSON.stringify({ checkout: root }),
  );
  expect((await inspectBuildkitCache(root)).issues[0]).toMatch(/invalid BuildKit ownership/);
});

test("discovery without receipts neither probes Docker nor starts a builder", async () => {
  const root = fixture();
  mkdirSync(join(root, "cache"), { recursive: true });
  expect(await inspectBuildkitCache(root)).toEqual({ entries: [], issues: [] });
  expect(state.calls).toEqual([]);
});

test("partial cleanup retains ownership so the remaining volume can be pruned later", async () => {
  const root = fixture();
  await withProjectBuilder(root, () => {
    return promised(() => undefined);
  });
  state.failRemove = true;
  await expect(pruneBuilderCache(await inspectBuildkitCache(root))).rejects.toThrow(/volume deletion failed/);
  const remaining = (await inspectBuildkitCache(root)).entries[0];
  expect(
    existsSync(
      required(
        required(remaining, "Expected fixture value: remaining").receipt,
        'Fixture value required(remaining, "Expected fixture value: remaining").receipt',
      ),
    ),
  ).toBe(true);
  expect(required(remaining, "Expected fixture value: remaining").blockedBy).toBeUndefined();
  expect(state.containers).toEqual([]);
  state.failRemove = false;
  await pruneBuilderCache(await inspectBuildkitCache(root));
  expect(state.volumes).toEqual([]);
});

test("failed builds release their lock and private client configuration", async () => {
  const root = fixture();
  let client: Parameters<Parameters<typeof withProjectBuilder>[1]>[0] | undefined;
  await expect(
    withProjectBuilder(root, (value) => {
      return promised(() => {
        client = value;
        throw new Error("build failed");
      });
    }),
  ).rejects.toThrow(/build failed/);
  expect(existsSync(required(client, "Expected fixture value: client").docker)).toBe(false);
  expect(
    required(
      (await inspectBuildkitCache(root)).entries[0],
      "Expected fixture value: inspectBuildkitCache(root).entries[0]",
    ).blockedBy,
  ).toBeUndefined();
});
