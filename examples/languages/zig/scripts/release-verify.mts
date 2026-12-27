import { verifyCountRelease } from "../../../../scripts/standalone-count-release.mts";

verifyCountRelease(
  "zig",
  process.argv[2] ?? process.env.WORKBENCH_RELEASE_OUTPUT ?? process.env.WORKBENCH_DIST_DIR ?? "dist",
);
