import { existsSync, readdirSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { gitBytes } from "../git/git-snapshot.js";
import { mapFileIO } from "./file-reads.js";

// High-confidence credential formats only. Diagnostics never include the matching value.
const credentials = [
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{36}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{82}\b/,
  /\bnpm_[A-Za-z0-9]{36}\b/,
  /\bsk_live_[A-Za-z0-9]{24,}\b/,
  /\bxox[baprs]-[0-9]{10,}-[A-Za-z0-9-]{10,}\b/,
];
const generated = new Set([
  ".git",
  ".workbench",
  "node_modules",
  "vendor",
  ".bundle",
  ".venv",
  ".pnpm-store",
  "target",
  "build",
  "dist",
  "coverage",
]);

/** Only retain paths needed to reach tracked files inside otherwise skipped directories. */
function trackedGeneratedPaths(root: string): Set<string> {
  const paths = new Set<string>();
  const { WORKBENCH_PROJECT_ROOT: project, WORKBENCH_LOCAL_CONFIG_ROOT: owner } = process.env;
  const tree = process.env.WORKBENCH_REVIEW_TREE ?? process.env.WORKBENCH_PUSH_TIP;
  const snapshot =
    process.env.WORKBENCH_EPHEMERAL_CHECKOUT === "1" && project && owner && tree ? realpathSync(project) : undefined;
  let base = root;
  let listing: Buffer;
  if (snapshot && owner && tree && (root === snapshot || root.startsWith(snapshot + sep))) {
    // Git hooks materialize the selected tree without a Git directory of its own.
    base = snapshot;
    listing = gitBytes(owner, ["ls-tree", "-r", "-z", "--name-only", "--end-of-options", tree]);
  } else {
    let directory = root;
    while (!existsSync(join(directory, ".git"))) {
      const parent = dirname(directory);
      if (parent === directory) return paths;
      directory = parent;
    }
    listing = gitBytes(root, ["ls-files", "--cached", "-z", "--", "."]);
  }
  for (const name of listing.toString().split("\0")) {
    const directories = name.split("/").slice(0, -1);
    if (!directories.some((part) => generated.has(part))) continue;
    for (let path = join(base, name); path !== base && !paths.has(path); path = dirname(path)) paths.add(path);
  }
  return paths;
}

export async function checkSecrets(root: string): Promise<void> {
  root = realpathSync(root);
  const files: string[] = [];
  const tracked = trackedGeneratedPaths(root);
  function walk(directory: string, trackedOnly: boolean): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      const requireTracked = trackedOnly || (entry.isDirectory() && generated.has(entry.name));
      if (requireTracked && !tracked.has(path)) continue;
      if (entry.isDirectory()) {
        walk(path, requireTracked);
      } else if (entry.isFile()) files.push(path);
    }
  }
  walk(root, false);
  const matches = await mapFileIO(
    files,
    async (path) => {
      const content = await readFile(path);
      if (content.includes(0)) return [];
      const text = content.toString("utf8");
      if (!credentials.some((pattern) => pattern.test(text))) return [];
      return text
        .split(/\r?\n/)
        .flatMap((line, index) =>
          credentials.some((pattern) => pattern.test(line)) ? [`${relative(root, path)}:${String(index + 1)}`] : [],
        );
    },
    8,
  );
  const found = matches.flat();
  if (found.length) throw new Error(`possible credentials at ${found.join(", ")}; remove them before commit`);
  console.log("No recognized private keys or service credentials in project source files.");
}
