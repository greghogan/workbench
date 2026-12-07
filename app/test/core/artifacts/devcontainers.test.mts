import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { containerStartup, validateContainerOwnership } from "../../../src/core/artifacts/container-startup.ts";
import { containerToolsDirectory } from "../../../src/core/artifacts/container-tools.ts";
import { devcontainerDependencyMounts } from "../../../src/core/artifacts/prepared-ci-inputs.ts";
import { validateDevelopmentProfiles } from "../../../src/core/artifacts/profile-schema.ts";
import { waitForCondition } from "../../fixtures/coordination.mjs";

test("read-only toolchain dependency mounts reuse prepared entries without creating missing caches", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-container-dependencies-"));
  try {
    expect(() => devcontainerDependencyMounts(root, true, false)).toThrow(/workbench prepare/);
    const writable = devcontainerDependencyMounts(root, false, false);
    const go = writable.find(({ guest }) => guest.endsWith("/go-mod"));
    expect(go?.source).toBe(join(root, "go-mod"));
    writeFileSync(join(root, "go-mod", "dependency"), "prepared");
    expect(devcontainerDependencyMounts(root, true, false)).toEqual(
      writable.map((mount) => ({ ...mount, readOnly: true })),
    );
    expect(readFileSync(join(root, "go-mod", "dependency"), "utf8")).toBe("prepared");
    expect(writable.some(({ guest }) => guest === "/opt/workbench/cache/toolchains")).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("mounted dependency caches require a prepared toolchain profile", () => {
  const profile = {
    name: "tools",
    builder: "native",
    workspace: "devcontainer",
    container_config: "container.json",
    dependency_cache: "read-only",
    offline: { inputs: ["Dockerfile"] },
  };
  expect(() => {
    validateDevelopmentProfiles([profile], "development.profiles");
  }).toThrow(/prepared toolchain/);
  const toolchain = { ...profile, offline: { ...profile.offline, kind: "toolchain" } };
  expect(() => {
    validateDevelopmentProfiles([toolchain], "development.profiles");
  }).not.toThrow();
  expect(() => {
    validateDevelopmentProfiles([{ ...toolchain, dependency_cache: "host" }], "development.profiles");
  }).toThrow(/read-only or read-write/);
});

test("host container CLI selection follows locked inputs independently of workspace package links", () => {
  const temporary = mkdtempSync(join(tmpdir(), "workbench-container-tools-"));
  try {
    vi.stubEnv("WORKBENCH_CACHE_HOME", join(temporary, "cache"));
    const checkout = join(temporary, "checkout");
    mkdirSync(checkout);
    cpSync(new URL("../../../../scripts/container-tools", import.meta.url), join(checkout, "scripts/container-tools"), {
      recursive: true,
    });
    const selected = containerToolsDirectory(checkout);
    expect(selected.startsWith(join(temporary, "cache/container-tools", `${process.platform}-${process.arch}`))).toBe(
      true,
    );
    expect(existsSync(selected)).toBe(false);
    mkdirSync(join(checkout, "node_modules"));
    writeFileSync(join(checkout, "node_modules/.modules.yaml"), "guest package links");
    writeFileSync(join(checkout, "package.json"), '{"devDependencies":{}}');
    writeFileSync(join(checkout, "pnpm-lock.yaml"), "unrelated development graph");
    expect(containerToolsDirectory(checkout)).toBe(selected);
    const lock = join(checkout, "scripts/container-tools/package-lock.json");
    writeFileSync(lock, readFileSync(lock, "utf8") + "\n");
    expect(containerToolsDirectory(checkout)).not.toBe(selected);
  } finally {
    vi.unstubAllEnvs();
    rmSync(temporary, { recursive: true, force: true });
  }
});

test("prebuilt workspaces require immutable images and managed builders reject inherited independent Features", () => {
  expect(() => {
    validateContainerOwnership({ configuration: { image: "example:latest" } }, "native");
  }).toThrow(/pinned/);
  const image = `example@sha256:${"a".repeat(64)}`;
  expect(() => {
    validateContainerOwnership({ configuration: { image } }, "guix");
  }).not.toThrow();
  for (const field of ["configuration", "mergedConfiguration"])
    expect(() => {
      validateContainerOwnership({ [field]: { features: { "example/compiler": {} } } }, "nix");
    }).toThrow(/Features/);
  expect(() => {
    validateContainerOwnership({ configuration: { features: { "example/compiler": {} } } }, "native");
  }).not.toThrow();
});

test.skipIf(process.platform === "win32")(
  "concurrent container startups own isolated scratch directories and remove them on success and failure",
  async () => {
    const script = `const fs = require('node:fs'); const os = require('node:os');
const path = os.tmpdir(); fs.writeFileSync(require('node:path').join(path, 'updateUID.Dockerfile'), 'owned');
process.stdout.write(JSON.stringify({path, TMPDIR: process.env.TMPDIR, TMP: process.env.TMP, TEMP: process.env.TEMP}));`;
    const results = await Promise.all(
      [0, 1].map(() => containerStartup(process.execPath, ["-e", script], process.env)),
    );
    const directories = results.map((result) => (JSON.parse(result) as { path: string }).path);
    expect(new Set(directories).size).toBe(2);
    for (const result of results) {
      const { path, ...variables } = JSON.parse(result) as { path: string; TMPDIR: string; TMP: string; TEMP: string };
      expect(variables).toEqual({ TMPDIR: path, TMP: path, TEMP: path });
      expect(existsSync(path)).toBe(false);
    }
    const root = mkdtempSync(join(tmpdir(), "workbench-container-scratch-"));
    const receipt = join(root, "directory");
    try {
      await expect(
        containerStartup(
          process.execPath,
          [
            "-e",
            'require("node:fs").writeFileSync(process.argv[1], require("node:os").tmpdir()); process.exit(9)',
            receipt,
          ],
          process.env,
        ),
      ).rejects.toThrow(/startup failed: 9/);
      expect(existsSync(readFileSync(receipt, "utf8"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "container startup cleans up attached clients on success and failure without waiting for their output pipes",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "workbench-container-processes-"));
    const script = join(root, "startup.cjs");
    const receipt = join(root, "stopped");
    // The attached client inherits output pipes and deliberately outlives its parent, like docker run -a.
    writeFileSync(
      script,
      `const { spawn } = require('node:child_process');
const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => { require("node:fs").writeFileSync(process.argv[1], "stopped"); process.exit(0); }); process.stdout.write("ready\\\\n"); setInterval(() => undefined, 1000);', process.argv[2]], {stdio: ['ignore', 'pipe', 'inherit']});
child.stdout.once('data', () => { process.stdout.write(JSON.stringify({outcome: 'success'})); process.exit(Number(process.argv[3])); });
`,
    );
    try {
      expect(JSON.parse(await containerStartup(process.execPath, [script, receipt, "0"], process.env))).toEqual({
        outcome: "success",
      });
      expect(readFileSync(receipt, "utf8")).toBe("stopped");
      rmSync(receipt);
      await expect(containerStartup(process.execPath, [script, receipt, "9"], process.env)).rejects.toThrow(
        /startup failed: 9/,
      );
      expect(readFileSync(receipt, "utf8")).toBe("stopped");
      await expect(containerStartup(join(root, "missing"), [], process.env)).rejects.toThrow(/ENOENT/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === "win32")(
  "container preparation records child ownership until the client drains",
  async () => {
    const { acquireProcessLock } = await import("../../../src/core/storage/process-lock.ts");
    const { withCIProcessOwner } = await import("../../../src/core/execution/ci/support/ci-lifecycle.mjs");
    const root = mkdtempSync(join(tmpdir(), "workbench-container-owner-"));
    const ready = join(root, "ready"),
      release = join(root, "release");
    const owner = acquireProcessLock(join(root, "activity"), true);
    if (!owner) throw new Error("Missing fixture ownership");
    const running = withCIProcessOwner(owner, () =>
      containerStartup(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import {writeFileSync,renameSync,existsSync} from 'node:fs';
writeFileSync(process.argv[1]+'.partial',String(process.pid));renameSync(process.argv[1]+'.partial',process.argv[1]);
while(!existsSync(process.argv[2]))await new Promise(resolve=>setTimeout(resolve,10));`,
          ready,
          release,
        ],
        process.env,
      ),
    );
    try {
      await waitForCondition(() => existsSync(ready), running, "container client readiness");
      const pid = Number(readFileSync(ready, "utf8"));
      const active = JSON.parse(readFileSync(join(root, "activity/owner.json"), "utf8")) as {
        children: { pid: number; group: boolean }[];
      };
      expect(active.children).toContainEqual({ pid, group: true });
      expect(() => {
        owner.release();
      }).toThrow("Owned processes may still be active");
      writeFileSync(release, "release");
      await running;
      const drained = JSON.parse(readFileSync(join(root, "activity/owner.json"), "utf8")) as { children: unknown[] };
      expect(drained.children).toEqual([]);
      owner.release();
      expect(existsSync(join(root, "activity"))).toBe(false);
    } finally {
      writeFileSync(release, "release");
      await Promise.allSettled([running]);
      rmSync(root, { recursive: true, force: true });
    }
  },
);
