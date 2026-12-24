import { join } from "node:path";
import { verifyCountRelease } from "../../../../scripts/standalone-count-release.mts";
verifyCountRelease(
  "ocaml",
  join(process.argv[2] ?? process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_DIST_DIR ?? "dist", "ocaml"),
);
