import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { activeImageBuilds, ImageBuildReporter } from "../../../src/core/artifacts/image-build-progress.ts";
import { containerStartup } from "../../../src/core/artifacts/container-startup.ts";
import { imageHash, imageProfileLock } from "../../../src/core/artifacts/image-contract.ts";
import { imageToolMarker, imageToolReader } from "../../../src/core/artifacts/image-tool-progress.mjs";
import { buildPhp, buildRuby } from "../../../src/core/artifacts/runtime-builds.ts";
import { acquireProcessLock } from "../../../src/core/storage/process-lock.ts";
import { required } from "../../../src/core/runtime/invariants.ts";

test.skipIf(process.platform === "win32")(
  "live image progress follows the same owner, phase and target through container output",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "workbench-image-status-"));
    vi.stubEnv("WORKBENCH_CACHE_HOME", root);
    const target = process.arch === "arm64" ? "x64" : "arm64";
    const activity = imageProfileLock(root, "native", target) + ".activity";
    const owner = required(acquireProcessLock(activity, true), "image owner");
    const terminal: string[] = [];
    const progress = new ImageBuildReporter(root, "native", "native", target, (line) => terminal.push(line));
    try {
      progress.set("build");
      const data = JSON.stringify({
        type: "text",
        channel: "build",
        text: "#15 14.2 " + imageToolMarker("ruby", "compile"),
      });
      const output = await containerStartup(
        process.execPath,
        ["-e", "process.stderr.write(process.argv[1]+'\\n');process.stdout.write('protocol')", data],
        process.env,
        progress.native,
      );
      expect(output).toBe("protocol");
      expect(terminal.at(-1)).toContain(`linux-${target} (emulated on linux-${process.arch}) · ruby compile`);
      expect(await activeImageBuilds()).toEqual([expect.stringContaining("ruby compile")]);
      expect(await activeImageBuilds(imageHash(root + "/different-checkout"))).toEqual([]);
      expect(await activeImageBuilds(imageHash(root))).toEqual([expect.stringContaining("ruby compile")]);
      progress.set("verify");
      expect(await activeImageBuilds()).toEqual([expect.stringContaining("native verify")]);
    } finally {
      progress.close();
      owner.release();
      try {
        expect(await activeImageBuilds()).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
        rmSync(root, { recursive: true, force: true });
      }
    }
  },
);

test("idle image discovery does not traverse historical namespaces and cleans stale live entries", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-idle-image-progress-"));
  vi.stubEnv("WORKBENCH_CACHE_HOME", root);
  try {
    // A non-directory at the legacy namespace makes accidental historical traversal fail with ENOTDIR.
    writeFileSync(join(root, "offline-profiles"), "historical namespaces");
    expect(await activeImageBuilds()).toEqual([]);
    rmSync(join(root, "offline-profiles"));
    const active = join(root, "active-image-builds");
    mkdirSync(active);
    writeFileSync(join(active, imageHash(root) + ".native.arm64.12345678-1234-1234-1234-123456789abc"), "{}");
    expect(await activeImageBuilds()).toEqual([]);
    expect(readdirSync(active)).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});

test("quiet native image preparation forwards only known markers across output chunks", () => {
  const report = vi.fn();
  const read = imageToolReader(report);
  read("compiler command and credentials: token=private\n[workbench-image-to");
  read("ol php configure]\n[workbench-image-tool unknown compile]\n");
  read("[workbench-image-tool php compile]\n[workbench-image-tool php secret]\n");
  expect(report.mock.calls).toEqual([
    ["php", "configure"],
    ["php", "compile"],
  ]);
});

test.skipIf(process.platform === "win32").each([
  ["ruby", buildRuby],
  ["php", buildPhp],
] as const)("the %s source installer announces the command that actually starts", async (tool, build) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-source-build-progress-"));
  vi.stubEnv("WORKBENCH_IMAGE_TOOL_PROGRESS", "1");
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const observed: [string, string][] = [];
  try {
    await build(join(root, "source"), root, join(root, "prefix"), {
      query: () => "/opt/package",
      run(command, args) {
        observed.push([
          command.endsWith("configure") ? "configure" : String(args[0]),
          String(stderr.mock.lastCall?.[0]).trim(),
        ]);
        return Promise.resolve();
      },
    });
    expect(observed).toEqual([
      ["configure", imageToolMarker(tool, "configure")],
      [expect.stringMatching(/^-j\d+$/), imageToolMarker(tool, "compile")],
      ["install", imageToolMarker(tool, "install")],
    ]);
    expect(stderr.mock.lastCall?.[0]).toBe(imageToolMarker(tool, "complete") + "\n");
  } finally {
    stderr.mockRestore();
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
