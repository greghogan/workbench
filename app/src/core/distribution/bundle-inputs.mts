import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { publicationTarget } from "../runtime/file-publication.mjs";
import { toolingAdditionalSources } from "./tooling-artifacts.mts";
import { bundleBuildReceipt } from "./bundle-layout.mts";
import { parseBundleReceipt } from "./bundle-receipt.mts";
import { readBoundedFile } from "../runtime/file-reads.ts";

const roots = [
  "app/src",
  "app/test/integration/consumers",
  "app/test/fixtures/publisher-signing.mts",
  ".githooks/verify-staged.mjs",
  "examples/languages/haskell/scripts/cabal-plan.mts",
  "examples/languages/haskell/scripts/hackage-lock.mts",
  "examples/languages/nim/scripts/nimble-inputs.mts",
  "scripts",
  "bin",
];
const configuration = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  ".npmrc",
  "tsconfig.json",
  ".node-version",
  ".prettierrc.json",
  "workbench/config.toml",
];

/** Canonical sources and build inputs identify disposable bundles; emitted helpers do not. */
export function bundleInputDigest(root: string): string {
  return sourceDigest(root, roots);
}

export function toolingInputDigest(root: string): string {
  return sourceDigest(root, [
    ...roots,
    "app/test/integration/browser",
    "app/test/fixtures",
    ...toolingAdditionalSources,
  ]);
}

function sourceDigest(root: string, sources: readonly string[]): string {
  const files = new Set(configuration);
  const visit = (path: string) => {
    if (publicationTarget(path)) return;
    if (!existsSync(join(root, path))) return;
    const metadata = lstatSync(join(root, path));
    if (metadata.isFile() || metadata.isSymbolicLink()) {
      const source = path.replace(/\.mjs$/, ".mts").replace(/\.cjs$/, ".cts");
      if (source !== path && existsSync(join(root, source))) return;
    }
    if (metadata.isSymbolicLink()) throw new Error(`${path}: symbolic-link bundle inputs cannot be cached`);
    if (metadata.isDirectory()) {
      for (const entry of readdirSync(join(root, path)))
        if (!["node_modules", "build", "dist", ".git", "__pycache__"].includes(entry)) visit(`${path}/${entry}`);
    } else if (metadata.isFile()) files.add(path);
  };
  for (const path of sources) visit(path);
  const hash = createHash("sha256").update("workbench-portable-bundles-v2\0");
  for (const path of [...files].sort()) {
    hash.update(path + "\0");
    if (existsSync(join(root, path))) {
      if (configuration.includes(path) && lstatSync(join(root, path)).isSymbolicLink())
        throw new Error(`${path}: symbolic-link bundle inputs cannot be cached`);
      const bytes = readFileSync(join(root, path));
      hash.update(String(bytes.length) + "\0").update(bytes);
    } else hash.update("absent\0");
  }
  return hash.digest("hex");
}

/** Source checkouts alone have editable inputs. Installed archives have their own integrity checks. */
export function requireCurrentDevelopmentBundle(root: string) {
  if (!existsSync(join(root, "scripts/setup-development.mts")) || !existsSync(join(root, "app/src/cli/launcher.ts")))
    return;
  try {
    const bytes = readBoundedFile(join(root, bundleBuildReceipt), 65536, "bundle build receipt");
    const receipt = parseBundleReceipt(JSON.parse(bytes.toString("utf8")));
    if (receipt?.inputs === bundleInputDigest(root)) return;
  } catch (error) {
    throw new Error("Cannot verify local bundles. Run node scripts/setup-development.mjs before continuing.", {
      cause: error,
    });
  }
  throw new Error("Local bundles are stale. Run node scripts/setup-development.mjs before continuing.");
}
