import { afterEach, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createHash } from "node:crypto";
import { preparedDependenciesMatch, setupDevelopment } from "../../../../scripts/setup-development.mts";
import { bundleInputDigest, saveBundleCache } from "../../../../scripts/bundle-cache.mts";
import { bundleEntries, compressedBundles } from "../../../src/core/distribution/bundle-layout.mts";

const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-source-dependencies-"));
  temporary.push(root);
  const write = (path: string, bytes: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  };
  const manifest = { packageManager: "pnpm@12.0.0", devDependencies: { esbuild: "1.0.0" } };
  const project = {
    lockfileVersion: "9.0",
    importers: { ".": { devDependencies: { esbuild: { specifier: "1.0.0", version: "1.0.0" } } } },
    packages: { "esbuild@1.0.0": { resolution: { integrity: "fixture-integrity" } } },
  };
  write("package.json", JSON.stringify(manifest));
  write(
    "pnpm-lock.yaml",
    JSON.stringify({ importers: { ".": { packageManagerDependencies: {} } } }) + "\n---\n" + JSON.stringify(project),
  );
  write("pnpm-workspace.yaml", "{}\n");
  write(".node-version", process.versions.node);
  write(
    "node_modules/.modules.yaml",
    JSON.stringify({ packageManager: manifest.packageManager, virtualStoreDir: join(root, "external-store") }),
  );
  write("external-store/lock.yaml", JSON.stringify(project, null, 2));
  mkdirSync(join(root, "node_modules/esbuild"));
  return { root, write, manifest, project };
}

test("prepared source dependencies require the selected graph, manifest, manager, and hook", () => {
  const { root, write, manifest, project } = fixture();
  expect(preparedDependenciesMatch(root)).toBe(true);
  write("external-store/lock.yaml", JSON.stringify({ ...project, packages: {} }));
  expect(preparedDependenciesMatch(root)).toBe(false);
  write("external-store/lock.yaml", JSON.stringify(project));
  write("package.json", JSON.stringify({ ...manifest, devDependencies: { esbuild: "2.0.0" } }));
  expect(preparedDependenciesMatch(root)).toBe(false);
  write("package.json", JSON.stringify({ ...manifest, packageManager: "pnpm@13.0.0" }));
  expect(preparedDependenciesMatch(root)).toBe(false);
  write("package.json", JSON.stringify(manifest));
  write(".pnpmfile.cjs", "module.exports = {};\n");
  expect(preparedDependenciesMatch(root)).toBe(false);
  const selected = {
    ...project,
    pnpmfileChecksum: `sha256-${createHash("sha256")
      .update(readFileSync(join(root, ".pnpmfile.cjs")))
      .digest("base64")}`,
  };
  write("pnpm-lock.yaml", JSON.stringify(selected));
  write("external-store/lock.yaml", JSON.stringify(selected));
  expect(preparedDependenciesMatch(root)).toBe(true);
  rmSync(join(root, "external-store/lock.yaml"));
  expect(preparedDependenciesMatch(root)).toBe(false);
  rmSync(join(root, "node_modules/.modules.yaml"));
  expect(preparedDependenciesMatch(root)).toBe(false);
});

test.each([false, true])(
  "source snapshots reject a stale dependency provider even with cached bundles (cached=%s)",
  async (cached) => {
    const { root: provider, write, project } = fixture();
    const { root: target } = fixture();
    if (cached) {
      const paths = [
        ...bundleEntries.map((name) => `bundle/${name}.cjs`),
        ...compressedBundles.map((name) => `bundle/${name}.cjs.br`),
        "bundle/THIRD_PARTY_NOTICES.txt",
      ];
      const contents = Buffer.from("Cached fixture");
      for (const path of paths) write(path, contents.toString());
      saveBundleCache(
        provider,
        bundleInputDigest(provider),
        paths.map((path) => ({ path, contents })),
      );
    }
    rmSync(join(target, "node_modules"), { recursive: true });
    write("external-store/lock.yaml", JSON.stringify({ ...project, packages: {} }));
    await expect(setupDevelopment(target, ["--build-only", "--dependencies", provider])).rejects.toThrow(
      /dependency provider does not match its source pins/,
    );
    expect(existsSync(join(target, "node_modules"))).toBe(false);
  },
);

test("a portable bundle does not replace missing offline source dependencies", async () => {
  vi.stubEnv("WORKBENCH_OFFLINE", "1");
  vi.stubEnv("WORKBENCH_CHECK_INPUTS", undefined);
  vi.stubEnv("WORKBENCH_CI_MANAGED_INPUTS", undefined);
  vi.stubEnv("WORKBENCH_CHECK_SCOPED", undefined);
  const { root, write } = fixture();
  rmSync(join(root, "node_modules"), { recursive: true });
  write("bundle/main.cjs", "");
  await expect(setupDevelopment(root, ["--reuse-prepared"])).rejects.toThrow(/Source dependencies are not prepared/);
  expect(existsSync(join(root, "node_modules"))).toBe(false);
});

test("prepared native CI restores its frozen graph offline through the selected distribution", async () => {
  const { root } = fixture();
  const { root: distribution, write } = fixture();
  rmSync(join(root, "node_modules"), { recursive: true });
  write("bundle/main.cjs", "");
  write(
    "bin/workbench.mjs",
    `import { writeFileSync } from 'node:fs';
writeFileSync('restore.json', JSON.stringify({ args: process.argv.slice(2), offline: process.env.WORKBENCH_OFFLINE }));`,
  );
  const cache = join(root, "cache");
  mkdirSync(join(cache, "downloads/pnpm"), { recursive: true });
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  vi.stubEnv("WORKBENCH_OFFLINE", "1");
  await expect(setupDevelopment(root, ["--reuse-prepared"])).rejects.toThrow(
    /Prepared source dependencies do not match the declared pins/,
  );
  expect(JSON.parse(readFileSync(join(root, "restore.json"), "utf8"))).toEqual({
    args: [
      "package-manager-exec",
      "--",
      "install",
      "--frozen-lockfile",
      "--ignore-scripts",
      "--offline",
      "--store-dir",
      join(cache, "downloads/pnpm"),
    ],
    offline: "1",
  });
});

test("a relocated source snapshot resolves relative store metadata at its physical provider and never installs into it", async () => {
  const { root: provider, write, manifest } = fixture();
  write(
    "node_modules/.modules.yaml",
    JSON.stringify({
      packageManager: manifest.packageManager,
      virtualStoreDir: relative(join(provider, "node_modules"), join(provider, "external-store")),
    }),
  );
  const { root: target } = fixture();
  rmSync(join(target, "node_modules"), { recursive: true });
  symlinkSync(join(provider, "node_modules"), join(target, "node_modules"), "junction");
  expect(preparedDependenciesMatch(target)).toBe(true);
  await setupDevelopment(target, ["--reuse-prepared", "--verify-prepared"]);
  expect(existsSync(join(target, "bundle"))).toBe(false);
  write("external-store/lock.yaml", "{}");
  await expect(setupDevelopment(target, ["--verify-prepared"])).rejects.toThrow(/Prepare the locked dependencies/);
  await expect(setupDevelopment(target, ["--build-only"])).rejects.toThrow(/linked dependency provider/);
  expect(readFileSync(join(provider, "external-store/lock.yaml"), "utf8")).toBe("{}");
});
