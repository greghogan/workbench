import {
  nativeHostLanguages,
  nativeHostRequirements,
} from "../app/src/core/toolchains/native/native-host-requirements.mts";
import { strings } from "../app/src/core/runtime/values.mjs";
import { acquireCommand } from "../app/src/core/toolchains/acquisition/network-command.mts";
import { runCIEntry } from "./ci-errors.mts";
import { captureOwnedChild, processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { mapWork } from "../app/src/core/execution/checks/work-admission.mts";
import { existsSync } from "node:fs";
import { join } from "node:path";
await runCIEntry("Host SDK prerequisites", async () => {
  const cancellation = processCancellation();
  try {
    const roots = strings(JSON.parse(process.env.CHECK_ROOTS ?? "[]"), "Invalid check roots");
    const requirements = nativeHostRequirements(nativeHostLanguages(roots, process.env.RUNTIME));
    // Git Bash also supplies link.exe; Rust must select the declared MSVC linker explicitly.
    if (requirements.msvcLinker) {
      const sdk = process.env.VCToolsInstallDir;
      const linker = sdk && join(sdk, "bin", "Hostx64", "x64", "link.exe");
      if (!linker || !existsSync(linker)) throw new Error("Windows Rust checks require the MSVC SDK environment");
      if (process.env.GITHUB_ENV) {
        const { appendFileSync } = await import("node:fs");
        appendFileSync(process.env.GITHUB_ENV, `CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER=${linker}\n`);
      }
    }
    const packages =
      process.platform === "linux" && roots.length > 0 && !existsSync("/usr/bin/bwrap")
        ? [...requirements.packages, "bubblewrap"]
        : requirements.packages;
    if (!packages.length) return;
    async function run(cmd: string, args: string[]) {
      await acquireCommand("Acquire host SDK prerequisite packages", cmd, args, { signal: cancellation.signal });
    }
    if (process.platform === "linux") {
      await run("sudo", ["apt-get", "update"]);
      await run("sudo", ["apt-get", "install", "--no-install-recommends", "-y", ...packages]);
    } else if (process.platform === "darwin") {
      await run("brew", ["install", ...requirements.packages]);
      const { appendFileSync } = await import("node:fs");
      if (process.env.GITHUB_ENV) {
        const paths = await mapWork(
          requirements.pkgConfigPackages,
          { capacity: 4, signal: cancellation.signal },
          async (pkg) => {
            const query = await captureOwnedChild(
              "brew",
              ["--prefix", pkg],
              { cwd: process.cwd(), env: process.env, signal: cancellation.signal },
              65536,
            );
            const failure = processFailure(`Locate the installed ${pkg} SDK`, query, query);
            if (failure) throw failure;
            if (!query.stdout.trim()) throw new Error(`Cannot locate the installed ${pkg} SDK`);
            return join(query.stdout.trim(), "lib/pkgconfig");
          },
        );
        appendFileSync(
          process.env.GITHUB_ENV,
          `PKG_CONFIG_PATH=${paths.join(":")}:${process.env.PKG_CONFIG_PATH ?? ""}\n`,
        );
      }
    } else if (process.platform === "win32") {
      const msys = "C:/msys64";
      await run(join(msys, "usr/bin/bash.exe"), [
        "-lc",
        `pacman -S --needed --noconfirm ${requirements.packages.join(" ")}`,
      ]);
      if (process.env.GITHUB_PATH) {
        const { appendFileSync } = await import("node:fs");
        const runtime = requirements.msysRuntime;
        if (!runtime) throw new Error("Missing MSYS2 compiler runtime for Windows prerequisites");
        appendFileSync(process.env.GITHUB_PATH, `${msys}/${runtime}/bin\n${msys}/usr/bin\n`);
      }
    }
  } finally {
    cancellation.close();
  }
});
