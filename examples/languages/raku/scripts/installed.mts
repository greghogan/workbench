import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const launcher = process.argv[2];
if (!launcher) throw new Error("Expected the Workbench launcher");

const work = mkdtempSync(join(tmpdir(), "raku-installed-"));
try {
  const repository = join(work, "repository");
  execFileSync(process.execPath, [resolve(launcher), "raku-check-exec", "--", "install", repository], {
    stdio: "inherit",
  });
  const command = join(repository, "bin", process.platform === "win32" ? "workbench-count.exe" : "workbench-count");
  const libraries = [`inst#${repository}`, process.env.RAKULIB].filter(Boolean).join(",");
  // Invoke the installed launcher with both repositories from outside the source tree.
  const output = execFileSync(command, ["[1,2,3]"], {
    cwd: work,
    env: { ...process.env, RAKULIB: libraries },
    encoding: "utf8",
  });
  if (output.trim() !== "3") throw new Error(`Unexpected installed command output: ${output.trim()}`);
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 3 });
}
