import { verifyCountRelease, verifyCountCommand } from "../../../../scripts/standalone-count-release.mts";
import { pathToFileURL } from "node:url";
export function verifyCommand(executable: string, cwd: string) {
  verifyCountCommand(executable, cwd, process.env, "nim");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  verifyCountRelease("nim", process.argv[2] ?? process.env.WORKBENCH_DIST_DIR ?? "dist");
