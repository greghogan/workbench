import { verifyCountRelease } from "../../../../scripts/standalone-count-release.mts";

const artifact = process.argv[2];
if (!artifact) throw new Error("Pass the Zig release artifact directory.");
verifyCountRelease("zig", artifact);
