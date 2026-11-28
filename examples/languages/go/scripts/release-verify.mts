import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { verifyReleaseExecutable } from "../../../../scripts/verify-release-executable.mjs";

const root = resolve(process.argv[3] ?? process.cwd());
const artifacts = resolve(process.argv[2] ?? process.env.WORKBENCH_DIST_DIR ?? join(root, "dist"));
const executable = join(artifacts, process.platform === "win32" ? "count.exe" : "count");
await verifyReleaseExecutable(executable, (run) => {
  assert.equal(run(["a", "banana"]).trim(), "3", "Standalone release result");
});
console.log(`Verified release artifacts from ${root} outside the source checkout.`);
