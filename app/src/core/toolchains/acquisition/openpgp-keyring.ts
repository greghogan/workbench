import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settleCleanup } from "../../diagnostics/diagnostic-errors.mjs";
import { required } from "../../runtime/invariants.js";
import { captureOwnedChild, runOwnedChild, type OwnedChildOptions } from "../../runtime/owned-child.mjs";
import { createOwnedScratch } from "../../runtime/owned-scratch.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import type { InheritedWindowsJob } from "../../runtime/windows-process.mjs";
import { commandInvocation } from "../tool-execution.js";

/** A verifier owns an isolated keyring. Its callers select the signed document and apply its trust policy. */
export async function openVerificationKeyring(
  keys: string | Buffer,
  signal: AbortSignal,
  { name, inheritedJob }: { name: string; inheritedJob?: InheritedWindowsJob | undefined },
) {
  const home = createOwnedScratch(tmpdir(), `workbench-${name}`);
  const common = [
    "--batch",
    "--no-tty",
    "--no-options",
    "--homedir",
    ".",
    "--no-auto-key-retrieve",
    "--no-autostart",
    "--no-random-seed-file",
  ];
  const verification = [...common, "--no-default-keyring", "--keyring", "./keys.gpg"];
  const settings = {
    cwd: home.directory,
    env: process.env,
    signal,
    ...(inheritedJob ? { inheritWindowsJob: inheritedJob } : { owner: home.owner, stopDescendantsOnExit: true }),
  } as const;
  function invocation(args: string[]) {
    const [command, ...parameters] = commandInvocation("gpg", args, settings.env, settings.cwd);
    return { command: required(command, "OpenPGP verifier needs a command"), parameters };
  }
  try {
    writeFileSync(join(home.directory, "keys.asc"), keys, { flag: "wx", mode: 0o600 });
    const { command, parameters } = invocation([...common, "--dearmor", "--output", "keys.gpg", "keys.asc"]);
    const imported = await captureOwnedChild(
      command,
      parameters,
      {
        ...settings,
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      },
      64 * 1024,
    );
    const failure = processFailure("Prepare OpenPGP verification keyring", imported, imported);
    if (failure) throw failure;
    return {
      directory: home.directory,
      release: home.release,
      capture(args: string[], limit: number, options: Partial<Pick<OwnedChildOptions, "signal" | "input">> = {}) {
        const { command, parameters } = invocation([...verification, ...args]);
        return captureOwnedChild(command, parameters, { ...settings, ...options }, limit);
      },
      stream(args: string[], options: Pick<OwnedChildOptions, "signal" | "input" | "output">) {
        const { command, parameters } = invocation([...verification, ...args]);
        return runOwnedChild(command, parameters, { ...settings, ...options });
      },
    };
  } catch (failure) {
    await settleCleanup([home.release], failure);
    throw failure;
  }
}
