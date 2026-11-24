/** Exercise the installed launcher independently of the shell running the probe. */
export function bootstrapEnvironment(preload: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_OPTIONS: `--require ${JSON.stringify(preload)}` };
  for (const name of [
    "GUIX_ENVIRONMENT",
    "IN_NIX_SHELL",
    "WORKBENCH_SHELL_ENVIRONMENT",
    "WORKBENCH_PREPARED",
    "WORKBENCH_DEVCONTAINER",
    "WORKBENCH_COMPATIBILITY_RUNTIME",
    "WORKBENCH_EXECUTING_SPEC",
    "WORKBENCH_PROJECT_ROOT",
  ])
    Reflect.deleteProperty(env, name);
  return env;
}
