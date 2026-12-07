import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { settleCleanup } from "../../diagnostics/diagnostic-errors.mjs";
import {
  captureOwnedChild,
  runOwnedChild,
  type ChildOutcome,
  type OwnedChildOptions,
} from "../../runtime/owned-child.mjs";
import { createOwnedScratch } from "../../runtime/owned-scratch.mjs";
import { processFailure } from "../../runtime/process-outcome.mjs";
import type { InheritedWindowsJob } from "../../runtime/windows-process.mjs";

/** A verifier owns an isolated keyring. Its callers select the signed document and apply its trust policy. */
export async function openVerificationKeyring(
  keys: string | Buffer,
  signal: AbortSignal,
  {
    name,
    inheritedJob,
    detachedSignature,
  }: { name: string; inheritedJob?: InheritedWindowsJob | undefined; detachedSignature?: Buffer },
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
  let retained = false;
  function release() {
    if (!retained) home.release();
  }
  async function observe<T extends ChildOutcome>(child: Promise<T>): Promise<T> {
    const outcome = await child;
    if (outcome.descendantsActive) {
      retained = true;
      home.owner.markUncertain();
      throw new Error(`Signature verifier drainage is unproven; preserving authentication state: ${home.directory}`, {
        cause: outcome.error,
      });
    }
    return outcome;
  }
  try {
    writeFileSync(join(home.directory, "keys.asc"), keys, { flag: "wx", mode: 0o600 });
    if (detachedSignature)
      writeFileSync(join(home.directory, "artifact.sig"), detachedSignature, { flag: "wx", mode: 0o600 });
    const imported = await observe(
      captureOwnedChild(
        "gpg",
        [...common, "--dearmor", "--output", "keys.gpg", "keys.asc"],
        {
          ...settings,
          signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        },
        64 * 1024,
      ),
    );
    const failure = processFailure("GnuPG key preparation", imported, imported);
    if (failure) throw failure;
    return {
      directory: home.directory,
      release,
      remove(file: string) {
        if (!retained) rmSync(join(home.directory, file), { force: true });
      },
      capture(args: string[], limit: number, options: Partial<Pick<OwnedChildOptions, "signal" | "input">> = {}) {
        return observe(captureOwnedChild("gpg", [...verification, ...args], { ...settings, ...options }, limit));
      },
      stream(args: string[], options: Pick<OwnedChildOptions, "signal" | "input" | "output">) {
        return observe(runOwnedChild("gpg", [...verification, ...args], { ...settings, ...options }));
      },
    };
  } catch (failure) {
    await settleCleanup([release], failure);
    throw failure;
  }
}
