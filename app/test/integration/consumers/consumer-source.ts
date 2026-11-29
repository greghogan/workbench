import { join } from "node:path";
import { existsSync, cpSync } from "node:fs";
import type { ConsumerCommands } from "./consumer-integration-runner.js";
import type { ConsumerScenarios } from "./consumer-integration-scenarios.js";

/** Developer installation is checked from source without borrowing the checkout's generated helpers. */
export async function exerciseSourceCheckout(options: {
  source: string;
  temporary: string;
  environment: NodeJS.ProcessEnv;
  commands: ConsumerCommands;
  scenarios: ConsumerScenarios;
}): Promise<void> {
  await options.scenarios.run("source-only-development-checkout", async () => {
    const root = join(options.temporary, "development-source");
    cpSync(options.source, root, { recursive: true, verbatimSymlinks: true });
    const env = {
      ...options.environment,
      PNPM_CONFIG_STORE_DIR: join(options.environment.WORKBENCH_CACHE_HOME ?? options.temporary, "downloads/pnpm"),
      PNPM_CONFIG_VIRTUAL_STORE_DIR: join(options.temporary, "development-dependencies/pnpm"),
      WORKBENCH_STORAGE_PROJECT: root,
    };
    const cli = join(root, "bin/workbench.mjs");
    const run = (name: string, args: string[]) =>
      options.commands.run(`source-${name}`, [process.execPath, ...args], root, env);
    for (const file of [
      "bundle/launcher.cjs",
      "eslint.config.mjs",
      "scripts/build-bundle.mjs",
      "scripts/maintenance/main.mjs",
    ])
      if (existsSync(join(root, file))) throw new Error(`Source rehearsal started with a generated helper: ${file}`);
    await run("setup", ["scripts/setup-development.mjs", "--build-only"]);
    await run("bootstrap", [cli, "--help"]);
    await run("register", [cli, "project", "add", root]);
    await run("dependencies", ["scripts/setup-development.mjs"]);
    await run("validate-before", [cli, "validate"]);
    for (const file of ["eslint.config.mjs", "scripts/build-bundle.mjs", "scripts/maintenance/main.mjs"])
      if (!existsSync(join(root, file))) throw new Error(`Source setup did not generate ${file}`);
    await run("validate-after", [cli, "validate"]);
    await run("parity", [cli, "package-manager-exec", "--", "run", "bundle:check"]);
    await options.commands.run("source-unchanged", ["git", "diff", "--exit-code", "HEAD"], root, env);
  });
}
