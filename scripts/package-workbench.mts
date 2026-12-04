import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { candidateRevision, hostTarget, readCandidate } from "./ci-candidate.mts";
import { bundleCacheFile, readPreparedBundles } from "./bundle-cache.mts";
import { required } from "../app/src/core/runtime/values.mjs";
import { launchdNativeHelper } from "../app/src/core/distribution/launchd-paths.mts";
import { launchdHelperBytes } from "./launchd-helper.mts";
import { windowsNativeHelper, windowsServiceHelperBytes } from "./windows-service-helper.mts";
import { constants, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [option, archive, ...extra] = process.argv.slice(2);
const prepared = option === "--prepared-bundles" && !archive && !extra.length;
if (!prepared && option !== undefined && (!["--archive", "--launcher"].includes(option) || !archive || extra.length))
  throw new Error("Use package-workbench.mjs [--prepared-bundles | --archive OUTPUT | --launcher OUTPUT]");

async function deliverArchive(source: string, output: string, expected?: string): Promise<void> {
  if (!output.endsWith(".tar.gz") && !output.endsWith(".tgz")) {
    const { writeWorkbenchArchive } = await import("./workbench-release-archive.mjs");
    const digest = expected ?? createHash("sha256").update(readFileSync(source)).digest("hex");
    await writeWorkbenchArchive(source, digest, output);
  } else if (expected) {
    const payload = readFileSync(source);
    if (createHash("sha256").update(payload).digest("hex") !== expected)
      throw new Error("CI candidate archive changed during packaging");
    writeFileSync(output, payload, { flag: "wx" });
  } else copyFileSync(source, output, constants.COPYFILE_EXCL);
}

async function packageWorkbench(archive?: string): Promise<void> {
  const root = process.cwd();
  const candidate = process.env.WORKBENCH_CI_CANDIDATE;
  if (archive && candidate) {
    const repository = required(process.env.WORKBENCH_CI_REPOSITORY, "Missing candidate repository");
    const proof = readCandidate(candidate, repository, candidateRevision(root), hostTarget());
    const source = join(candidate, "workbench-artifacts", "workbench.tar.gz");
    await deliverArchive(source, archive, proof.sha256);
    return;
  }
  if (!prepared) await buildBundles(root);
  const verified = required(readPreparedBundles(root), "Shared bundles differ from this checkout");
  const runtime = createRequire(import.meta.url)(
    "../bundle/package.cjs",
  ) as typeof import("../app/src/core/artifacts/package.js");
  if (option === "--launcher" && archive) {
    const launcher = required(
      verified.files.find(({ path }) => path === "bundle/launcher.cjs"),
      "Launcher bundle is missing",
    );
    await runtime.prepareWorkbenchLauncherArchive(root, archive, launcher.bytes);
    return;
  }
  const generated: { path: string; contents: Uint8Array; executable?: true }[] = [
    ...verified.files.map(({ path, bytes }) => ({ path, contents: bytes })),
    { path: bundleCacheFile, contents: Buffer.from(JSON.stringify(verified.value) + "\n") },
  ];
  const launchd = process.platform === "darwin" ? launchdHelperBytes(root) : undefined;
  if (launchd) generated.push({ path: launchdNativeHelper, contents: launchd, executable: true });
  const windows = process.platform === "win32" ? windowsServiceHelperBytes(root) : undefined;
  if (windows) generated.push({ path: windowsNativeHelper, contents: windows });
  if (!archive) await runtime.prepareWorkbenchPackage(root, { generated });
  else {
    const scratch = mkdtempSync(join(tmpdir(), "workbench-release-artifact-"));
    try {
      const packaged = await runtime.prepareWorkbenchPackage(root, { output: join(scratch, "package"), generated });
      await deliverArchive(packaged.archive, archive);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }
}
async function buildBundles(root: string) {
  const [{ compileBundles, publishBundles }, { collectToolingArtifacts }, { verifyRuntimeDependencies }] =
    await Promise.all([
      import("./bundle-build.mjs"),
      import("./build-tooling.mts"),
      import("./runtime-dependencies.mjs"),
    ]);
  const bundles = await compileBundles(root);
  verifyRuntimeDependencies({ root, artifacts: collectToolingArtifacts(root), ...bundles });
  return publishBundles(root, bundles);
}

await packageWorkbench(archive);
