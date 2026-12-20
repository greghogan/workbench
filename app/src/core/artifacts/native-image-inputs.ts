import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { required } from "../runtime/invariants.js";
import { isAbsolute, join } from "node:path";
import { mavenCheckInputs } from "../execution/environments/managed/managed-check-inputs.mjs";
import { processCancellation, runOwnedChild } from "../runtime/owned-child.mjs";
import { processFailure } from "../runtime/process-outcome.mjs";
import { ciProcessOwner } from "../execution/ci/support/ci-lifecycle.mjs";
import { download } from "../toolchains/tool-downloads.js";
import { prepareMavenRepository } from "../execution/environments/managed-input-environment.js";
import { managedInputRepository } from "../execution/environments/managed-inputs.js";
import { artifactLimits } from "../toolchains/acquisition/artifact-streams.js";
import { readBoundedFileAsync } from "../runtime/file-reads.js";

import { retainPnpmMetadata } from "./pnpm-metadata.js";
import { cpanLockFile } from "../toolchains/cpan-lock.mjs";
import { rakuLockFile } from "../toolchains/raku-lock.mjs";
import { luaArchiveInputs, luaLockFile, readLuaArchives } from "../toolchains/lua-lock.mjs";
import { lockedArchives } from "../toolchains/locked-archives.js";
import { acquireRakuInputs } from "../toolchains/raku-manager.js";
import { acquirePerlInputs } from "../toolchains/perl-manager.js";

/** Acquire test and analysis inputs through their locks without running the project checks. */
export async function prepareNativeImageInputs(directory: string, distribution: string): Promise<void> {
  const cancellation = processCancellation();
  const run = async (command: string, args: string[]) => {
    const owner = ciProcessOwner();
    const outcome = await runOwnedChild(command, args, {
      cwd: directory,
      env: process.env,
      signal: cancellation.signal,
      ...(owner ? { owner } : {}),
    });
    const failure = processFailure(command, outcome);
    if (failure) throw failure;
  };
  try {
    if (existsSync(join(directory, "pnpm-lock.yaml")))
      await retainPnpmMetadata(directory, distribution, cancellation.signal);
    if (existsSync(join(directory, "Cargo.lock"))) await run("cargo", ["fetch", "--locked"]);
    if (existsSync(join(directory, rakuLockFile)))
      await acquireRakuInputs(directory, distribution, cancellation.signal);
    if (existsSync(join(directory, cpanLockFile)))
      await acquirePerlInputs(directory, distribution, cancellation.signal);
    if (existsSync(join(directory, luaLockFile)))
      await lockedArchives(
        directory,
        distribution,
        readLuaArchives(directory).flatMap(luaArchiveInputs),
        cancellation.signal,
      );
    if (existsSync(join(directory, "go.mod"))) {
      const sums = join(directory, "go.sum");
      // The pruned build graph can omit test dependencies needed by offline go mod tidy.
      const modules = existsSync(sums)
        ? (await readBoundedFileAsync(sums, artifactLimits.file, "Go module checksums"))
            .toString("utf8")
            .split(/\r?\n/)
            .flatMap((line) => {
              const [name, version] = line.split(" ");
              return name && version && !version.endsWith("/go.mod") ? [`${name}@${version}`] : [];
            })
        : [];
      if (!modules.length) await run("go", ["mod", "download"]);
      for (let offset = 0; offset < modules.length; offset += 100)
        await run("go", ["mod", "download", ...modules.slice(offset, offset + 100)]);
    }
    if (existsSync(join(directory, ".mvn/checksums/checksums.sha256"))) {
      const sources = mavenCheckInputs(directory);
      const repository = process.env.WORKBENCH_MAVEN_REPOSITORY;
      if (!repository || !isAbsolute(repository))
        throw new Error("Acquire Maven inputs through a configured Workbench shell");
      const files = new Map<string, string>();
      for (const source of sources) {
        cancellation.signal.throwIfAborted();
        const sha256 = Buffer.from(source.hash.slice("sha256-".length), "base64").toString("hex");
        const target = join(repository, source.destination.slice("maven/".length));
        let cached: Buffer | undefined;
        try {
          cached = await readBoundedFileAsync(target, artifactLimits.file, "Maven cache input");
        } catch (error) {
          if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
        }
        if (cached) {
          if (createHash("sha256").update(cached).digest("hex") !== sha256)
            throw new Error(`Maven cache checksum mismatch: ${target}`);
          files.set(source.url, target);
        } else files.set(source.url, await download({ url: source.url, sha256 }, { signal: cancellation.signal }));
      }
      cancellation.signal.throwIfAborted();
      prepareMavenRepository(sources, (source) => required(files.get(source.url), "Missing acquired Maven input"));
    }
    // PHP coverage uses the pinned extension in the native Linux lane.
    if (
      process.platform === "linux" &&
      existsSync(join(directory, ".xdebug-version")) &&
      !managedInputRepository(directory)
    )
      await run(process.execPath, [
        join(distribution, "bin/workbench.mjs"),
        "php-coverage-exec",
        "--",
        "-r",
        'if (!extension_loaded("xdebug")) { exit(1); }',
      ]);
  } finally {
    cancellation.close();
  }
}
