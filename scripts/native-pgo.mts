import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { basename, join, relative } from "node:path";
import { compilerCatalog, type CompilerFamily } from "../app/src/core/toolchains/compiler-catalog.mjs";
import type { EngineeringRun, EngineeringCommandOptions } from "../app/src/core/artifacts/engineering-run.mjs";
import { optimizationInputs, fileSHA256, publishOptimization } from "./optimization-artifact.mjs";

interface NativePGOContext {
  builds: string;
  compiler: CompilerFamily;
  language: "c" | "cpp";
  job: EngineeringRun;
  configure: (directory: string, options?: string[]) => Promise<void>;
  test: (directory: string, profiles?: string) => Promise<void>;
  verify: (directory: string) => Promise<string>;
  verifyBinaryDirectory: (directory: string) => Promise<void>;
  releaseBinary: (directory: string) => string;
  run: (command: string, args?: string[], options?: EngineeringCommandOptions & { stdio?: "pipe" }) => Promise<string>;
}
const files = (root: string): string[] =>
  readdirSync(root, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(join(root, entry.name)) : [join(root, entry.name)],
  );

/** Train and verify privately; publish the executable and its evidence only after all checks pass. */
export async function nativePGO(context: NativePGOContext): Promise<void> {
  if (context.compiler === "msvc")
    throw new Error("The example PGO workflow supports Clang and GCC; msvc PGO is not configured");
  const recipe = fileURLToPath(import.meta.url);
  const inputs = await optimizationInputs(context.job, process.cwd(), context.builds, recipe);
  const profiles = join(context.job.directory, "profiles");
  const training = join(context.job.directory, "generate");
  const optimized = join(context.job.directory, "use");
  mkdirSync(profiles);
  const flags = ["-DCMAKE_BUILD_TYPE=Release", `-DWORKBENCH_PGO_DIRECTORY=${profiles}`];
  await context.configure(training, [...flags, "-DWORKBENCH_PGO=generate"]);
  const name = basename(context.releaseBinary(training));
  await publishOptimization(context.job, join(context.builds, "pgo"), name, async (stage) => {
    await context.test(training, profiles);
    const raw = files(profiles).filter((path) => path.endsWith(context.compiler === "clang" ? ".profraw" : ".gcda"));
    assert.ok(raw.length, "Training produced no compiler profiles; PGO verification cannot continue");
    const merger =
      context.compiler === "clang"
        ? (await context.run("llvm-profdata", ["--version"], { stdio: "pipe" })).trim()
        : undefined;
    if (context.compiler === "clang")
      await context.run("llvm-profdata", ["merge", "-o", join(profiles, "merged.profdata"), ...raw]);
    await context.configure(optimized, [...flags, "-DWORKBENCH_PGO=use"]);
    const binary = await context.verify(optimized);
    copyFileSync(binary, join(stage, name));
    await context.verifyBinaryDirectory(stage);
    assert.deepEqual(
      await optimizationInputs(context.job, process.cwd(), context.builds, recipe),
      inputs,
      "PGO source inputs changed during training or verification",
    );
    return {
      language: context.language,
      compiler: context.compiler,
      compilerVersion: (
        await context.run(
          process.env[context.language === "c" ? "WORKBENCH_CC" : "WORKBENCH_CXX"] ??
            compilerCatalog[context.compiler].executables[context.language],
          ["--version"],
          { stdio: "pipe" },
        )
      ).trim(),
      merger,
      inputs,
      platform: `${process.platform}-${process.arch}`,
      training: "canonical application test suite",
      verification: "independent complete tests and relocated release execution",
      profiles: await Promise.all(
        files(profiles).map(async (path) => ({ path: relative(profiles, path), sha256: await fileSHA256(path) })),
      ),
    };
  });
}
