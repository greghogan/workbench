import fileReads = require("../app/src/core/runtime/file-reads.ts");
import childProcess = require("node:child_process");
import bundleInputs = require("../app/src/core/distribution/bundle-inputs.mts");
import filePublication = require("../app/src/core/runtime/file-publication.mjs");
import ownedChild = require("../app/src/core/runtime/owned-child.mjs");
import fs = require("node:fs");
import path = require("node:path");
import bundleCache = require("../scripts/bundle-cache.mts");
import toolingArtifacts = require("../app/src/core/distribution/tooling-artifacts.mts");
import cacheLock = require("../app/src/core/storage/cache-lock.ts");
import launcherRuntime = require("../app/src/core/distribution/launcher-runtime.ts");
import startupRuntime = require("../app/src/core/distribution/startup-runtime.ts");

// Git can validate a clean checkout in one pass, which avoids thousands of individual
// reads on network filesystems. Edits and source archives always use the full digest.
function cleanRevision(root: string) {
  if (
    !fs.existsSync(path.join(root, ".git")) ||
    process.env.GIT_DIR ||
    process.env.GIT_INDEX_FILE ||
    process.env.GIT_WORK_TREE
  )
    return;
  const result = childProcess.spawnSync(
    "git",
    [
      "--no-optional-locks",
      "--literal-pathspecs",
      "-C",
      root,
      "status",
      "--porcelain=v2",
      "--branch",
      "--no-ahead-behind",
      "--no-renames",
      "-z",
      "--untracked-files=all",
      "--",
      ...bundleInputs.checkoutInputPaths,
    ],
    { encoding: "utf8", timeout: 5000, maxBuffer: 65536, windowsHide: true },
  );
  if (result.status !== 0 || result.stderr) return;
  const entries = result.stdout.split("\0").filter(Boolean);
  if (entries.some((line) => !line.startsWith("# "))) return;
  return /^# branch\.oid ([0-9a-f]{40}|[0-9a-f]{64})$/.exec(entries[0] ?? "")?.[1];
}

/** Reuse a prior input comparison only for the same clean revision. Always verify output bytes. */
function ready(root: string) {
  if (!toolingArtifacts.preparedRuntimeOutputs.every((file) => fs.existsSync(path.join(root, file)))) return false;
  const memo = path.join(root, "build/checkout-inputs");
  const revision = cleanRevision(root);
  let inputs: string | undefined;
  if (revision) {
    try {
      const [recorded, digest] = fileReads
        .readBoundedFile(memo, 160, "checkout inputs")
        .toString("utf8")
        .trim()
        .split(" ");
      if (revision === recorded && digest && /^[0-9a-f]{64}$/.test(digest)) inputs = digest;
    } catch {
      // Missing or damaged local state requires one complete comparison.
    }
  }
  const cached = inputs !== undefined;
  const current = bundleCache.readPreparedBundles(root, undefined, () => {
    inputs ??= bundleInputs.bundleInputDigest(root);
    return inputs;
  });
  if (!current) return false;
  if (!cached && revision && cleanRevision(root) === revision) {
    try {
      filePublication.writeAtomic(memo, revision + " " + current.value.inputs + "\n", 0o600);
    } catch {
      // Verified bundles are also usable from read-only checkouts.
    }
  }
  return true;
}

/** This entry must work on the launcher floor with neither bundles nor node_modules installed. */
async function ensureCheckout(root: string) {
  if (ready(root)) return;
  const lock = path.join(root, "build/checkout-setup");
  await ownedChild.withProcessCancellation((signal) =>
    cacheLock.withCacheLock(
      lock,
      async () => {
        // Another command may already have published this revision while we waited.
        if (ready(root)) return;
        const prepare = async (node: string) => {
          const env = startupRuntime.buildNodeEnvironment(node);
          for (const key of [
            "WORKBENCH_DISTRIBUTION_ROOT",
            "WORKBENCH_PROJECT_ROOT",
            "WORKBENCH_EXECUTING_SPEC",
            "WORKBENCH_LAUNCH_CHAIN",
          ])
            Reflect.deleteProperty(env, key);
          console.error("Preparing this Workbench checkout…");
          await launcherRuntime.launchProcess(
            node,
            ["scripts/setup-development.mjs", "--reuse-prepared", "--build-only"],
            {
              // Keep first-use progress out of redirected command results.
              stdio: ["inherit", 2, "inherit"],
              cwd: root,
              env,
            },
          );
        };
        if (launcherRuntime.ownsStartupRuntime()) await startupRuntime.withBuildNode(root, signal, prepare);
        else await prepare(process.execPath);
        if (!process.exitCode && !ready(root))
          throw new Error("Checkout setup did not produce current Workbench bundles");
      },
      undefined,
      signal,
      {
        waitForLiveOwner: true,
        onAbandoned: (digest) => {
          cacheLock.recoverAbandonedCacheLock(lock, digest);
        },
      },
    ),
  );
}

export = { ensureCheckout };
