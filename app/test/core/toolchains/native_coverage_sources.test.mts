import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { cmakeTargetOutputs, requestCMakeTargets } from "../../../../scripts/cmake-targets.mjs";
import { assertNativeCoverageScope, nativeCoverageSources } from "../../../../scripts/native-coverage.mjs";

test("coverage source selection resolves filesystem aliases and rejects fallback to test programs", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-coverage-sources-"));
  try {
    const real = join(root, "source space 文"),
      alias = join(root, "alias"),
      driver = join(root, "driver.c");
    mkdirSync(real);
    writeFileSync(join(real, "count.c"), "int count(void) { return 1; }\n");
    writeFileSync(driver, "int main(void) { return 0; }\n");
    symlinkSync(real, alias, process.platform === "win32" ? "junction" : "dir");
    const canonical = realpathSync.native(join(real, "count.c")),
      logical = join(alias, "count.c");
    expect(nativeCoverageSources([logical, canonical])).toEqual([canonical]);
    expect(() => {
      assertNativeCoverageScope([canonical], [logical]);
    }).not.toThrow();
    expect(() => {
      assertNativeCoverageScope([logical], [canonical]);
    }).not.toThrow();
    expect(() => {
      assertNativeCoverageScope([canonical, driver], [logical]);
    }).toThrow(/outside the requested/);
    expect(() => {
      assertNativeCoverageScope([], [logical]);
    }).toThrow(/mapped production sources/);
    expect(() => {
      assertNativeCoverageScope([canonical], []);
    }).toThrow(/mapped production sources/);
    expect(() => nativeCoverageSources([join(real, "missing.c")])).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("CMake resolves project target names to outputs across subdirectories and installation rules", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-cmake-targets-"));
  try {
    requestCMakeTargets(root);
    const reply = join(root, ".cmake/api/v1/reply");
    mkdirSync(reply, { recursive: true });
    const write = (name: string, value: unknown) => {
      writeFileSync(join(reply, name), JSON.stringify(value));
    };
    const names = ["notebook", "notebook_tests", "other_app", "dependency_tool"];
    write("index-1.json", { reply: { "codemodel-v2": { jsonFile: "model.json" } } });
    write("model.json", {
      configurations: [
        {
          projects: [{ targetIndexes: [0, 1, 2] }, { parentIndex: 0, targetIndexes: [3] }],
          targets: names.map((name) => ({ jsonFile: name + ".json" })),
        },
      ],
    });
    for (const [i, name] of names.entries())
      write(name + ".json", {
        name,
        type: "EXECUTABLE",
        nameOnDisk: "exe-" + name,
        artifacts: [{ path: "bin/exe-" + name }],
        ...(i === 0 ? { install: { destinations: [{ path: "bin" }] } } : {}),
      });
    const paths = names.map((name) => join(root, "bin", "exe-" + name));
    expect(cmakeTargetOutputs(root, "release")).toEqual(paths.slice(0, 1));
    expect(cmakeTargetOutputs(root, "coverage")).toEqual(paths.slice(0, 3));
    expect(cmakeTargetOutputs(root, "coverage", { coverage_targets: ["notebook_tests", "notebook"] })).toEqual([
      paths[1],
      paths[0],
    ]);
    expect(cmakeTargetOutputs(root, "release", { release_target: "other_app" })).toEqual([paths[2]]);
    expect(() => cmakeTargetOutputs(root, "release", { release_target: "missing" })).toThrow(/missing/);
    write("other_app.json", { name: "other_app", type: "EXECUTABLE", install: { destinations: [{ path: "bin" }] } });
    expect(() => cmakeTargetOutputs(root, "release")).toThrow(/notebook, other_app/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
