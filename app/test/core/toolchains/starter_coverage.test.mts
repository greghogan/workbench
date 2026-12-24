import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

/** Feed the genuine starter reporters controlled compiler output. Changing a tool's report shape must
 * not silently improve a consumer's measured line count. */
function withReport<T>(language: string, run: (root: string, script: string) => T) {
  const root = mkdtempSync(join(tmpdir(), "wb-coverage " + language + " "));
  try {
    return run(root, resolve("examples/languages", language, "scripts/coverage.mjs"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
test.skipIf(process.platform === "win32")(
  "Bisect refuses missing, repeated and negative observations including in a relocated starter",
  () => {
    withReport("ocaml", (root, script) => {
      for (const name of ["lib", "bin"]) mkdirSync(join(root, name));
      writeFileSync(join(root, "lib/a.ml"), "let a = 1\nlet b = 0\n");
      const reporter = join(root, "reporter");
      writeFileSync(reporter, '#!/bin/sh\nif [ "$1" = coveralls ];then cp evidence.json "$2"; fi\n', { mode: 0o755 });
      function run(...rows: unknown[]) {
        writeFileSync(join(root, "evidence.json"), JSON.stringify({ source_files: rows }));
        return spawnSync(process.execPath, [script, "_build", "true", reporter], {
          cwd: root,
          encoding: "utf8",
          env: { PATH: "/bin:/usr/bin" },
        });
      }
      const source = { name: "lib/a.ml", coverage: [1, null] };
      expect(run().stderr).toContain("Missing coverage source");
      expect(run(source, source).stderr).toContain("Unexpected coverage source");
      expect(run({ ...source, coverage: [-1] }).stderr).toContain("Invalid coverage count");
      expect(run({ ...source, coverage: [null, null] }).stderr).toContain("below");
      expect(run({ ...source, coverage: [0, 1] }).stderr).toContain("below");
      expect(run(source).status).toBe(0);
      expect(JSON.parse(readFileSync(join(root, "coverage/coverage-summary.json"), "utf8"))).toEqual({
        "lib/a.ml": { lines: { covered: 1, total: 1 } },
      });
    });
  },
);

test.skipIf(process.platform === "win32")(
  "HPC counts shipped lines with no hits and merges overlapping expression boxes across test processes",
  () => {
    withReport("haskell", (root, script) => {
      const build = join(root, "build"),
        scratch = join(root, "scratch"),
        mix = join(build, "vanilla/mix");
      for (const dir of ["src", "app", scratch, mix]) mkdirSync(resolve(root, dir), { recursive: true });
      writeFileSync(join(root, "src/A.hs"), "x=0\ny=1\n");
      writeFileSync(
        join(mix, "A.mix"),
        'Mix "src/A.hs" 0 1 [(1:1-1:2,ExpBox True),(1:3-1:4,ExpBox False),(2:1-2:2,ExpBox False)]',
      );
      const cli = join(root, "tests"),
        report = join(root, "hpc");
      writeFileSync(
        cli,
        '#!/bin/sh\nfor item in words empty usage extra;do touch "${WORKBENCH_HPC_PREFIX}$item.tix";done\ntouch ../build/spec.tix\n',
        { mode: 0o755 },
      );
      writeFileSync(
        report,
        '#!/bin/sh\ncase "$2" in *spec.tix) echo "0 1 A 1:1-1:2 ExpBox True";;*)echo "0 0 A 1:1-1:2 ExpBox True";;esac\necho "1 0 A 1:3-1:4 ExpBox False"\n',
        { mode: 0o755 },
      );
      const run = () =>
        spawnSync(process.execPath, [script, report, cli, build, scratch, "test"], {
          cwd: root,
          encoding: "utf8",
          env: { PATH: "/bin:/usr/bin" },
        });
      expect(run().status).toBe(0);
      expect(JSON.parse(readFileSync(join(root, "coverage/coverage-summary.json"), "utf8"))).toEqual({
        "src/A.hs": { lines: { covered: 1, total: 2 } },
      });
      writeFileSync(join(root, "src/B.hs"), "b=2\n");
      expect(run().stderr).toContain("Missing HPC instrumentation");
    });
  },
);
