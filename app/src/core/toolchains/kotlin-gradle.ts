import { kotlinGradleInputs } from "./jvm-build-system.js";
import { join, isAbsolute } from "node:path";
import { realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { createCacheScratch } from "../runtime/owned-scratch.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { executeOwnedTool } from "./tool-execution.js";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { record, records, string, strings } from "../runtime/values.mjs";

const platforms = new Set(["jvm", "js", "wasm", "native", "androidJvm", "common"]);
const operations = ["compile", "test", "package"] as const;
type Operation = (typeof operations)[number];

interface GradleTarget {
  name: string;
  platform: string;
  nativeTarget: string | null;
  tasks: ReadonlyMap<Operation, readonly string[]>;
}

/** Discovery never opens this report. Only a prepared Gradle invocation can supply authoritative target names. */
function decodeGradleTargets(value: unknown, gradleVersion: string): ReadonlyMap<string, GradleTarget> {
  const model = record(value, "Invalid Kotlin Gradle target inventory");
  if (model.schemaVersion !== 1 || model.gradle !== gradleVersion)
    throw new Error("Kotlin Gradle target inventory differs from the prepared Gradle version");
  const targets = new Map<string, GradleTarget>();
  for (const entry of records(model.targets, "Kotlin Gradle inventory requires targets")) {
    const name = string(entry.name, "Kotlin Gradle target requires a name");
    const platform = string(entry.platform, "Kotlin Gradle target requires a platform");
    const nativeTarget =
      entry.nativeTarget === null ? null : string(entry.nativeTarget, "Invalid Kotlin/Native target");
    if (
      !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name) ||
      targets.has(name) ||
      !platforms.has(platform) ||
      (platform === "native" ? !nativeTarget || !/^[a-z0-9_]+$/.test(nativeTarget) : nativeTarget !== null)
    )
      throw new Error("Invalid or duplicate Kotlin Gradle target " + name);
    const tasks = new Map(
      operations.map((operation) => {
        const selected = strings(entry[operation], "Kotlin Gradle target requires a " + operation + " task list");
        if (
          new Set(selected).size !== selected.length ||
          selected.some((task) => !/^(?::[A-Za-z0-9_.-]+)+$/.test(task))
        )
          throw new Error("Invalid Kotlin Gradle task selection for " + name + " " + operation);
        return [operation, selected];
      }),
    );
    targets.set(name, { name, platform, nativeTarget, tasks });
  }
  if (!targets.size) throw new Error("The Gradle project declares no Kotlin targets");
  return targets;
}

interface PreparedGradle {
  command: string;
  javaHome: string;
  version: string;
  home: string;
  root: string;
  build: string;
  distribution: string;
  signal: AbortSignal;
}

function inputIdentity(prepared: PreparedGradle): string {
  const files = kotlinGradleInputs.flatMap((name) => {
    const file = join(prepared.root, name);
    try {
      return [
        [
          name,
          createHash("sha256")
            .update(readBoundedFile(file, 16 * 1024 * 1024, "Gradle build input"))
            .digest("hex"),
        ],
      ];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  });
  const launcher = hashFile(realpathSync(prepared.command), 1024 * 1024, "Gradle launcher");
  const java = hashFile(
    realpathSync(join(prepared.javaHome, "bin", process.platform === "win32" ? "java.exe" : "java")),
    16 * 1024 * 1024,
    "Gradle Java launcher",
  );
  return createHash("sha256")
    .update(JSON.stringify([process.platform, process.arch, prepared.version, prepared.home, launcher, java, files]))
    .digest("hex");
}

function preparedInvocation(prepared: PreparedGradle) {
  for (const path of [prepared.command, prepared.javaHome, prepared.home, prepared.root, prepared.build])
    if (!isAbsolute(path)) throw new Error("Kotlin Gradle requires absolute prepared paths");
  return {
    args: [
      "--offline",
      "--dependency-verification=strict",
      "--no-daemon",
      "--console=plain",
      "--no-configuration-cache",
      "--gradle-user-home",
      prepared.home,
      "--project-cache-dir",
      join(prepared.build, "gradle-project"),
      "--max-workers=" + String(cpuBudget()),
      "-Porg.gradle.java.installations.auto-download=false",
      "-Porg.gradle.java.installations.auto-detect=false",
      "-Porg.gradle.java.installations.fromEnv=JAVA_HOME",
    ],
    env: { ...process.env, JAVA_HOME: prepared.javaHome },
  };
}

/** Run once after dependency acquisition. Check and package roles then project the same verified model. */
export async function prepareKotlinGradleInventory(prepared: PreparedGradle): Promise<void> {
  const invocation = preparedInvocation(prepared);
  const identity = inputIdentity(prepared);
  const scratch = createCacheScratch(prepared.build, "kotlin-gradle-targets");
  let failure: unknown;
  try {
    const file = join(scratch.directory, "targets.json");
    await executeOwnedTool(
      prepared.command,
      [
        ...invocation.args,
        "--init-script",
        join(prepared.distribution, "scripts", "kotlin-gradle-inventory.init.gradle"),
        "workbenchKotlinTargets",
      ],
      {
        cwd: prepared.root,
        signal: prepared.signal,
        owner: scratch.owner,
        env: { ...invocation.env, WORKBENCH_KOTLIN_TARGETS_OUTPUT: file },
      },
    );
    const model: unknown = JSON.parse(
      readBoundedFile(file, 1024 * 1024, "Kotlin Gradle target inventory").toString("utf8"),
    );
    decodeGradleTargets(model, prepared.version);
    if (inputIdentity(prepared) !== identity) throw new Error("Kotlin Gradle inputs changed while preparing targets");
    writeAtomic(join(prepared.build, "kotlin-gradle-targets.json"), JSON.stringify({ identity, model }) + "\n");
  } catch (error) {
    failure = error;
  }
  await settleCleanup([scratch.release], failure);
}

export function preparedKotlinGradleTargets(prepared: PreparedGradle): ReadonlyMap<string, GradleTarget> {
  const file = join(prepared.build, "kotlin-gradle-targets.json");
  const summary = record(
    JSON.parse(readBoundedFile(file, 1024 * 1024 + 256, "prepared Kotlin Gradle targets").toString("utf8")),
    "Invalid prepared Kotlin Gradle inventory",
  );
  if (summary.identity !== inputIdentity(prepared))
    throw new Error("The Kotlin Gradle target inventory is stale; prepare this root again");
  return decodeGradleTargets(summary.model, prepared.version);
}

export async function runPreparedKotlinGradleTarget(prepared: PreparedGradle, target: string, operation: Operation) {
  const tasks = preparedKotlinGradleTargets(prepared).get(target)?.tasks.get(operation);
  if (!tasks?.length) throw new Error("Kotlin Gradle has no enabled " + operation + " tasks for target " + target);
  const invocation = preparedInvocation(prepared);
  await executeOwnedTool(prepared.command, [...invocation.args, ...tasks], {
    cwd: prepared.root,
    env: invocation.env,
    signal: prepared.signal,
  });
}
