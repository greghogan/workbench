import { createRequire } from "node:module";
import { parseArgs } from "node:util";
import { isCompilerFamily } from "../app/src/core/toolchains/compiler-catalog.mjs";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      artifacts: { type: "string" },
      output: { type: "string" },
      language: { type: "string", multiple: true },
      compiler: { type: "string", multiple: true },
      "hosting-only": { type: "boolean" },
      "installations-only": { type: "boolean" },
      "project-pin-only": { type: "boolean" },
      "profiles-only": { type: "boolean" },
      "scenario-set": { type: "string" },
      "standalone-language": { type: "string", multiple: true },
      "fixture-directory": { type: "string" },
      "fixture-phase": { type: "string" },
      "cold-cache": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help)
    console.log(
      "Usage: node scripts/check-consumers.mjs [--artifacts DIRECTORY] [--output NEW_DIRECTORY] [--language ID ...] [--compiler clang|gcc|msvc] [--cold-cache] [--hosting-only | --installations-only | --project-pin-only | --profiles-only]",
    );
  else {
    const runtime = createRequire(import.meta.url)(
      "../bundle/consumer.cjs",
    ) as typeof import("../app/test/integration/consumers/consumer.js");
    if (values.compiler?.some((value) => !isCompilerFamily(value)))
      throw new Error("Select integration compiler clang, gcc, or msvc");
    if (
      ["hosting-only", "installations-only", "project-pin-only", "profiles-only"].filter(
        (mode) => values[mode as keyof typeof values],
      ).length > 1
    )
      throw new Error("Select one consumer scenario group");
    const artifacts = values.artifacts ?? process.env.WORKBENCH_CI_CANDIDATE;
    const scenarios = values["scenario-set"];
    if (scenarios !== undefined && scenarios !== "language" && scenarios !== "shared")
      throw new Error("Select language or shared consumer scenarios");
    const standalone = values["standalone-language"];
    if (standalone && scenarios !== "shared") throw new Error("Standalone languages require shared consumer scenarios");
    const directory = values["fixture-directory"],
      phase = values["fixture-phase"];
    if (
      (directory !== undefined || phase !== undefined) &&
      (!directory ||
        (phase !== "prepare" && phase !== "check") ||
        scenarios !== "language" ||
        !values["profiles-only"] ||
        !artifacts)
    )
      throw new Error("Fixture phases require an installed candidate and language-only profiles");
    await runtime.runConsumerIntegration({
      ...(artifacts === undefined ? {} : { artifacts }),
      ...(values.output === undefined ? {} : { output: values.output }),
      ...(values.language === undefined ? {} : { languages: values.language }),
      ...(values.compiler === undefined ? {} : { compilers: values.compiler.filter(isCompilerFamily) }),
      hostingOnly: values["hosting-only"] === true,
      installationsOnly: values["installations-only"] === true,
      projectPinOnly: values["project-pin-only"] === true,
      profilesOnly: values["profiles-only"] === true,
      coldCache: values["cold-cache"] === true,
      ...(scenarios === undefined ? {} : { scenarios }),
      ...(standalone ? { standalone } : {}),
      ...(directory && (phase === "prepare" || phase === "check") ? { fixture: { directory, phase } } : {}),
    });
  }
}
await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Consumer integration failed; see retained reports");
  process.exitCode = 1;
});
