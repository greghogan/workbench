import { join } from "node:path";
import { verifyCountRelease } from "../../../../scripts/standalone-count-release.mts";
const artifact = process.argv[2];
if (!artifact) throw new Error("Pass the Haskell release artifact directory.");
verifyCountRelease("haskell", join(artifact, "haskell"));
