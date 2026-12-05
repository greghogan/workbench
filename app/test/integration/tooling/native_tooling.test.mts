import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { test, expect } from "vitest";
import {
  nativeSources,
  toolingArtifact,
  untrackedToolingOutput,
  unshippedToolingOutput,
} from "../../../src/core/distribution/tooling-artifacts.mts";
import { verifyNativeTooling } from "../../../../scripts/runtime-dependencies.mjs";
import { launchdHelperBytes } from "../../../../scripts/launchd-helper.mts";
import { buildTooling } from "../../../../scripts/build-tooling.mts";

test.runIf(process.platform === "darwin")("a source build compiles and signs the universal macOS helper", () => {
  const helper = launchdHelperBytes(resolve(import.meta.dirname, "../../../.."));
  expect(helper).toBeDefined();
  expect(helper?.readUInt32BE(0)).toBe(0xcafebabe);
  expect(helper?.readUInt32BE(4)).toBe(2);
});

test("new helpers are neither shipped nor committed implicitly, while bootstrap tracking is independent of shipment", () => {
  expect(toolingArtifact("scripts/future-tool.mts")).toMatchObject({ tracked: false, shipped: false });
  expect(toolingArtifact("scripts/check-bootstrap.mts")).toMatchObject({ tracked: true, shipped: false });
  expect(untrackedToolingOutput("scripts/check-bootstrap.mjs")).toBe(false);
  expect(unshippedToolingOutput("scripts/check-bootstrap.mjs")).toBe(true);
  expect(toolingArtifact("app/src/core/runtime/owned-child.mts")).toMatchObject({ tracked: true, shipped: true });
  expect(toolingArtifact("scripts/check-pgo.mts")).toMatchObject({ tracked: false, shipped: true });
  expect(untrackedToolingOutput("scripts/check-pgo.mjs")).toBe(true);
  expect(unshippedToolingOutput("scripts/check-pgo.mjs")).toBe(false);
  for (const source of nativeSources) {
    const consumer = source.startsWith("examples/") || source.startsWith("languages/");
    expect(toolingArtifact(source)).toMatchObject({
      tracked: consumer,
      shipped: consumer,
      emission: "none",
      output: null,
    });
  }
});
test("source-run modules reject compiler-only syntax and do not regenerate obsolete JavaScript", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-native-tooling-"));
  try {
    mkdirSync(join(root, "scripts"));
    const source = join(root, "scripts/ci-plan.mts"),
      output = join(root, "scripts/ci-plan.mjs");
    writeFileSync(source, "enum Mode { First }\nconsole.log(Mode.First);\n");
    expect(() => {
      verifyNativeTooling(root);
    }).toThrow(/erasableSyntaxOnly/);
    writeFileSync(source, 'const value: string = "direct TypeScript"; console.log(value);\n');
    verifyNativeTooling(root);
    writeFileSync(
      output,
      '// Generated from ci-plan.mts; edit the TypeScript source.\nthrow new Error("stale output");\n',
    );
    await expect(buildTooling({ root, operation: "verify" })).rejects.toThrow(/obsolete/);
    await buildTooling({ root, operation: "build" });
    expect(existsSync(output)).toBe(false);
    await buildTooling({ root, operation: "prepare-development" });
    expect(existsSync(output)).toBe(false);
    const result = spawnSync(process.execPath, [source], { encoding: "utf8" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("direct TypeScript");
    writeFileSync(output, "// user-authored content\n");
    await expect(buildTooling({ root, operation: "build" })).rejects.toThrow(/Preserving unrecognized/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("deleting a helper removes only its recognized generated output before coverage can load it", async () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-deleted-tooling-"));
  try {
    const directory = join(root, "scripts/maintenance");
    mkdirSync(directory, { recursive: true });
    const source = join(directory, "retired.mts"),
      output = join(directory, "retired.mjs"),
      authored = join(directory, "authored.mjs");
    writeFileSync(source, "export const retired = true;\n");
    writeFileSync(authored, "// user-authored content\n");
    await buildTooling({ root, operation: "prepare-development" });
    expect(existsSync(output)).toBe(true);
    rmSync(source);
    await expect(buildTooling({ root, operation: "verify" })).rejects.toThrow(/retired.mjs is obsolete/);
    expect(existsSync(output)).toBe(true);
    await buildTooling({ root, operation: "prepare-development" });
    expect(existsSync(output)).toBe(false);
    expect(existsSync(authored)).toBe(true);
    await buildTooling({ root, operation: "verify" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("CI planning runs from source before development dependency installation", () => {
  const root = resolve(import.meta.dirname, "../../../.."),
    directory = mkdtempSync(join(tmpdir(), "workbench-native-plan-"));
  try {
    const result = spawnSync(process.execPath, [join(root, "scripts/ci-platform.mts"), "plan"], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GITHUB_OUTPUT: join(directory, "output"),
        GITHUB_SHA: "a".repeat(40),
        RUNNER_TEMP: directory,
        CI_MATRIX: JSON.stringify({
          os: process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform,
          architecture: process.arch,
          node: process.versions.node,
          paths: ["."],
          msvc: false,
          images:
            process.platform === "linux"
              ? [
                  {
                    version: 1,
                    profile: "native-toolchain",
                    platform: `linux-${process.arch}`,
                    inputs: "a".repeat(64),
                    reference: "registry.example/project/native:pinned",
                    published: `registry.example/project/native@sha256:${"b".repeat(64)}`,
                  },
                ]
              : [],
        }),
      },
    });
    expect(result.status, result.stdout + result.stderr).toBe(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
