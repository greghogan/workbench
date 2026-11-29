import { captureOwnedChild } from "../runtime/owned-child.mjs";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { stringify } from "../configuration/runtime-parsers.mjs";
import { isRecord, record } from "../runtime/values.mjs";
import { pnpmPackages, pnpmIdentity } from "../toolchains/pnpm-lock.mjs";
import { packageManagerInstallation } from "./package-manager.js";

/** Ask the pinned manager to retain full publication history without editing project inputs. */
export async function retainPnpmMetadata(root: string, distribution: string, signal: AbortSignal): Promise<void> {
  const dependencies = Object.create(null) as Record<string, string>;
  const packages = pnpmPackages(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
  for (const [key, value] of Object.entries(packages)) {
    const resolution = isRecord(value) ? value.resolution : undefined;
    // Local directories, Git dependencies and direct tarball URLs have no registry publication to retain.
    if (
      isRecord(resolution) &&
      (resolution.type ||
        resolution.repo ||
        resolution.directory ||
        (resolution.tarball && /@(?:https?:|file:)/.test(key)))
    )
      continue;
    const { name, version } = pnpmIdentity(key);
    if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name) || !/^[A-Za-z0-9.+_-]+$/.test(version))
      throw new Error(`Unsupported locked npm package: ${key}`);
    dependencies[name] = version;
  }
  if (!Object.keys(dependencies).length) return;
  const query = mkdtempSync(join(tmpdir(), "workbench-npm-policy-metadata-"));
  try {
    // Resolve scopes against the same registry configuration as the owning package.
    let workspace = root;
    while (!existsSync(join(workspace, "pnpm-workspace.yaml")) && dirname(workspace) !== workspace)
      workspace = dirname(workspace);
    const settings = join(workspace, "pnpm-workspace.yaml");
    if (existsSync(settings)) copyFileSync(settings, join(query, "pnpm-workspace.yaml"));
    const sources = new Set([...(existsSync(settings) ? [workspace] : []), root]);
    const npmrc = [...sources]
      .map((directory) => join(directory, ".npmrc"))
      .filter((path) => existsSync(path))
      .map((path) => readFileSync(path, "utf8"));
    if (npmrc.length) writeFileSync(join(query, ".npmrc"), npmrc.join("\n"), { mode: 0o600 });
    const manifest = record(JSON.parse(readFileSync(join(root, "package.json"), "utf8")), "Invalid manifest");
    writeFileSync(
      join(query, "package.json"),
      JSON.stringify({ private: true, packageManager: manifest.packageManager, dependencies }),
    );
    // A disposable query importer exposes transitive names to outdated; project manifests and locks remain untouched.
    writeFileSync(
      join(query, "pnpm-lock.yaml"),
      stringify({
        lockfileVersion: "9.0",
        importers: {
          ".": {
            dependencies: Object.fromEntries(
              Object.entries(dependencies).map(([name, version]) => [name, { specifier: version, version }]),
            ),
          },
        },
        packages,
      }),
    );
    console.log(
      `Retaining pnpm policy metadata for ${String(Object.keys(dependencies).length)} locked package names...`,
    );
    const { executable, environment } = await packageManagerInstallation(root, distribution);
    const result = await captureOwnedChild(
      process.execPath,
      [executable, "outdated", "--long", "--json"],
      { cwd: query, signal, env: { ...process.env, ...environment } },
      16 * 1024 * 1024,
    );
    // outdated returns 1 when newer releases exist; malformed output or execution failures still reject preparation.
    if (result.error || (result.status !== 0 && result.status !== 1) || !result.stdout.trim())
      throw new Error(`Cannot retain pnpm policy metadata: ${String(result.error ?? result.stderr)}`);
    const report = record(JSON.parse(result.stdout), "Invalid pnpm metadata query result");
    if (isRecord(report.error) && typeof report.error.message === "string")
      throw new Error(`Cannot retain pnpm policy metadata: ${report.error.message}`);
  } finally {
    rmSync(query, { recursive: true, force: true });
  }
}
