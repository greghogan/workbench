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
    });
  }
}
await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Consumer integration failed; see retained reports");
  process.exitCode = 1;
});
