import { join } from "node:path";
import { verifyCountRelease } from "../../../../scripts/standalone-count-release.mts";
const artifact = process.argv[2] ?? process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_DIST_DIR;
if (!artifact) throw new Error("Pass the Haskell release artifact directory.");
verifyCountRelease("haskell", join(artifact, "haskell"));
