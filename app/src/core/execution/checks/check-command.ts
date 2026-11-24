import { spawnSync } from "node:child_process";
import { relative } from "node:path";
import { withBuildLock, withBuildUse } from "../../artifacts/builds.js";
import { withCacheLock, withCacheLockSync } from "../../storage/cache-lock.js";
import { withCacheSizeChanges } from "../../storage/cache-size.js";
import { CheckCancellation } from "./check-cancellation.js";
import { prepareCheckCommand, type CheckCommandRequest } from "./check-preparation.js";
import { type CompilerSelection } from "../../toolchains/compilers.js";
import { withConfigurationSnapshot } from "../../configuration/configuration-snapshot.js";
import { inSelectedShell, type CheckEnvironment } from "../environments/environments.js";
import { required } from "../../runtime/invariants.js";
import type { ProcessLock } from "../../storage/process-lock.js";
import { withToolCacheUse, withToolCacheUseAsync } from "../../toolchains/tool-cache-lock.js";
import { selectedToolRequirements } from "../../toolchains/tool-references.js";
import { checkWaitReason } from "./check-coordination.js";
import { writeDiagnosticText } from "../../diagnostics/diagnostics.mjs";

function commandContext(request: CheckCommandRequest) {
  const { directory, repositoryRoot, selected, compilerSelection } = request;
  const native = selected === "native" && request.inspectTools !== false;
  const tools =
    native && repositoryRoot
      ? selectedToolRequirements(
          repositoryRoot,
          relative(repositoryRoot, directory).replaceAll("\\", "/") || ".",
          compilerSelection,
        )
      : undefined;
  // Tool selection precedes the lease. Preparation and cache writes must be inside it.
  function prepare() {
    const command = prepareCheckCommand(request);
    const lock =
      command.profileDependencies && !inSelectedShell(directory, selected ?? "native")
        ? command.profileDependencies
        : undefined;
    const run = <T>(execute: () => T) =>
      withCacheSizeChanges([command.builds?.directory, command.builds?.dependencies], () => {
        command.prepare();
        return execute();
      });
    return { command, lock, run };
  }
  return { prepare, native, tools };
}

export function runCommand(
  directory: string,
  name: string,
  command: string[],
  selected: CheckEnvironment = "native",
  repositoryRoot?: string,
  dockerImage?: string,
  inspectTools = true,
  lockBuild = false,
  compilerSelection: CompilerSelection & { verbose?: boolean } = {},
  execution: { output?: "stderr"; toolProbesOnly?: boolean } = {},
): void {
  withConfigurationSnapshot(() => {
    const context = commandContext({
      directory,
      name,
      command,
      selected,
      repositoryRoot,
      dockerImage,
      inspectTools,
      lockBuild,
      compilerSelection,
      toolProbesOnly: execution.toolProbesOnly ?? false,
    });
    const execute = () => {
      const { command: prepared, run, lock } = context.prepare();
      const invoke = () => {
        run(() => {
          executePreparedCommand(prepared, execution.output);
        });
      };
      const use = () => {
        if (lock) withCacheLockSync(lock, invoke, 0);
        else invoke();
      };
      if (prepared.builds && lockBuild) withBuildLock(prepared.builds, use);
      else use();
    };
    if (context.native) withToolCacheUse(execute, context.tools);
    else execute();
  });
}

/** Development commands keep the event loop responsive while active work owns its cache locks. */
export async function runCommandAsync(
  cancellation: CheckCancellation,
  directory: string,
  name: string,
  command: string[],
  selected: CheckEnvironment = "native",
  repositoryRoot?: string,
  compilerSelection: CompilerSelection = {},
  forwardExitStatus?: (status: number) => void,
): Promise<void> {
  return withConfigurationSnapshot(async () => {
    const context = commandContext({ directory, name, command, selected, repositoryRoot, compilerSelection });
    const execute = async () => {
      cancellation.checkpoint();
      const { command: prepared, run, lock } = context.prepare();
      const invoke = (owner?: ProcessLock) => {
        cancellation.checkpoint();
        return run(async () => {
          await cancellation.execute(prepared.invocation, directory, prepared.env, true, owner, forwardExitStatus);
          cancellation.checkpoint();
        });
      };
      const use = (owner?: ProcessLock) => (lock ? withCacheLock(lock, () => invoke(owner), 0) : invoke(owner));
      if (prepared.builds) {
        const checkout = prepared.builds.identity.checkout;
        await withBuildUse(
          prepared.builds,
          use,
          forwardExitStatus
            ? undefined
            : {
                signal: cancellation.signal,
                notice: (lock) => {
                  writeDiagnosticText(checkWaitReason(checkout, lock));
                },
              },
        );
      } else await use();
    };
    if (context.native) await withToolCacheUseAsync(execute, context.tools);
    else await execute();
  });
}

function executePreparedCommand(prepared: ReturnType<typeof prepareCheckCommand>, output?: "stderr"): void {
  const { invocation, env, name, directory } = prepared;
  const result = spawnSync(required(invocation[0], "expected invocation[0]"), invocation.slice(1), {
    cwd: directory,
    env,
    stdio: output === "stderr" ? ["inherit", 2, "inherit"] : "inherit",
  });
  if (result.error || result.status !== 0)
    throw new Error(`${name} failed with ${String(result.error ?? result.status)}`);
}
