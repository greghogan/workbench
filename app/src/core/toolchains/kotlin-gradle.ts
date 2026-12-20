import { kotlinGradleInputs } from "./jvm-build-system.js";
import { dirname, join, isAbsolute } from "node:path";
import {
  accessSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  symlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { createCacheScratch } from "../runtime/owned-scratch.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { cpuBudget } from "../execution/checks/cpu-budget.mjs";
import { executeOwnedTool, findTool } from "./tool-execution.js";
import { hashFile, readBoundedFile } from "../runtime/file-reads.js";
import { record, records, string, strings } from "../runtime/values.mjs";
import { required } from "../runtime/invariants.js";
import { processCancellation } from "../runtime/owned-child.mjs";
import { prepareNativeImageInputs } from "../artifacts/native-image-inputs.js";
import { standaloneTools } from "./toolchains.js";
import { kotlinNativeToolchain } from "./kotlin-native.js";
import { managedInputRepository } from "../execution/environments/managed-inputs.js";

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
  native?: Awaited<ReturnType<typeof kotlinNativeToolchain>>;
  androidSDK?: string;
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
  const launcher = hashFile(gradleLauncher(prepared), 2 * 1024 * 1024, "Gradle launcher");
  const java = hashFile(
    realpathSync(join(prepared.javaHome, "bin", process.platform === "win32" ? "java.exe" : "java")),
    16 * 1024 * 1024,
    "Gradle Java launcher",
  );
  return createHash("sha256")
    .update(
      JSON.stringify([
        process.platform,
        process.arch,
        prepared.version,
        prepared.home,
        launcher,
        java,
        files,
        prepared.native?.data,
      ]),
    )
    .digest("hex");
}

function gradleLauncher(prepared: PreparedGradle): string {
  return join(
    dirname(dirname(realpathSync(prepared.command))),
    "lib",
    `gradle-gradle-cli-main-${prepared.version}.jar`,
  );
}

function preparedInvocation(prepared: PreparedGradle) {
  for (const path of [prepared.command, prepared.javaHome, prepared.home, prepared.root, prepared.build])
    if (!isAbsolute(path)) throw new Error("Kotlin Gradle requires absolute prepared paths");
  return {
    command: join(prepared.javaHome, "bin", process.platform === "win32" ? "java.exe" : "java"),
    // Java receives Unicode arguments directly on Windows without a batch-file round trip.
    args: [
      "-Xmx64m",
      "-Xms64m",
      "-javaagent:" +
        join(dirname(gradleLauncher(prepared)), `agents/gradle-instrumentation-agent-${prepared.version}.jar`),
      "-Dorg.gradle.appname=gradle",
      "-jar",
      gradleLauncher(prepared),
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
      ...(prepared.native ? ["-Pkotlin.native.home=" + prepared.native.compiler] : []),
    ],
    env: {
      ...process.env,
      JAVA_HOME: prepared.javaHome,
      ...(prepared.native
        ? { KONAN_DATA_DIR: prepared.native.data, WORKBENCH_KOTLIN_NATIVE: prepared.native.host }
        : {}),
      ...(prepared.androidSDK
        ? {
            ANDROID_HOME: prepared.androidSDK,
            ANDROID_SDK_ROOT: prepared.androidSDK,
            ANDROID_USER_HOME: join(prepared.build, "android-home"),
          }
        : {}),
    },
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
    // The Gradle launcher can lose Unicode in the installed npm prefix on Windows.
    const init = join(scratch.directory, "kotlin-targets.gradle");
    copyFileSync(join(prepared.distribution, "scripts", "kotlin-gradle-inventory.init.gradle"), init);
    await withGradleProject(prepared, (cwd) =>
      executeOwnedTool(
        invocation.command,
        [...invocation.args, "--project-dir", cwd, "--init-script", init, "workbenchKotlinTargets"],
        {
          cwd,
          signal: prepared.signal,
          owner: scratch.owner,
          env: { ...invocation.env, PWD: cwd, WORKBENCH_KOTLIN_TARGETS_OUTPUT: file },
        },
      ),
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

function writableProject(path: string): boolean {
  if (
    process.env.WORKBENCH_CHECK_SCOPED === "1" ||
    (process.platform === "linux" && process.env.WORKBENCH_OFFLINE === "1")
  )
    return false;
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch (error) {
    if (["EACCES", "EPERM", "EROFS"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
    throw error;
  }
}

async function withGradleProject(prepared: PreparedGradle, run: (cwd: string) => Promise<unknown>) {
  const windowsSnapshot = process.platform === "win32" && /[^\x20-\x7e]/u.test(prepared.root);
  if (!windowsSnapshot && writableProject(prepared.root)) {
    await run(prepared.root);
    return;
  }
  // Gradle requires a writable project directory even with its build and
  // project caches redirected. Keep the scoped source files read-only.
  const workspace = createCacheScratch(prepared.build, "gradle-project-source");
  let failure: unknown;
  try {
    const outputs = new Set([".git", ".gradle", ".kotlin", "build", "dist", "coverage"]);
    for (const entry of readdirSync(prepared.root)) {
      if (outputs.has(entry)) continue;
      const source = join(prepared.root, entry);
      const destination = join(workspace.directory, entry);
      // On Windows Gradle canonicalizes the project directory and follows junctions.
      // An owned copy keeps Unicode paths out of the failing canonicalization step.
      if (windowsSnapshot) cpSync(source, destination, { recursive: true, verbatimSymlinks: true });
      // Gradle uses the canonical paths of its project entry scripts.
      else if (/^(settings|build)\.gradle(?:\.kts)?$/.test(entry)) copyFileSync(source, destination);
      else symlinkSync(source, destination);
    }
    await run(workspace.directory);
  } catch (error) {
    failure = error;
  }
  await settleCleanup([workspace.release], failure);
}

async function runGradleTasks(prepared: PreparedGradle, tasks: readonly string[]) {
  const invocation = preparedInvocation(prepared);
  await withGradleProject(prepared, (cwd) =>
    executeOwnedTool(invocation.command, [...invocation.args, "--project-dir", cwd, ...tasks], {
      cwd,
      env: { ...invocation.env, PWD: cwd },
      signal: prepared.signal,
    }),
  );
}

export async function runPreparedKotlinGradleTarget(prepared: PreparedGradle, target: string, operation: Operation) {
  const tasks = preparedKotlinGradleTargets(prepared).get(target)?.tasks.get(operation);
  if (!tasks?.length) throw new Error("Kotlin Gradle has no enabled " + operation + " tasks for target " + target);
  await runGradleTasks(prepared, tasks);
}

export async function executeKotlinGradleCheck(root: string, distribution: string, role: string, selection?: string) {
  const cancellation = processCancellation();
  let failure: unknown;
  try {
    const build = required(process.env.WORKBENCH_BUILD_DIR, "Run Kotlin Gradle through a configured Workbench check");
    const android = role === "android-prepare" || role === "android-package";
    const prepared: PreparedGradle = {
      root: android ? join(root, "android-app") : root,
      distribution,
      build,
      signal: cancellation.signal,
      command: required(findTool("gradle"), "Install the selected Gradle with workbench tools install"),
      javaHome:
        process.env.JAVA_HOME ??
        dirname(dirname(realpathSync(required(findTool("java"), "Select a JDK for Kotlin Gradle")))),
      version: required(standaloneTools(root).get("gradle"), "Declare the exact Gradle version in .tool-versions"),
      home: join(build, "gradle-home"),
    };
    mkdirSync(prepared.home, { recursive: true });
    if (android) {
      const sdk = required(
        process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT,
        "Select an Android SDK with ANDROID_HOME",
      );
      if (
        !isAbsolute(sdk) ||
        !existsSync(join(sdk, "platforms/android-36/android.jar")) ||
        !existsSync(join(sdk, "build-tools/36.0.0"))
      )
        throw new Error("The selected Android SDK needs platform 36 and build-tools 36.0.0");
      prepared.androidSDK = sdk;
      if (role === "android-prepare") await prepareNativeImageInputs(prepared.root, distribution);
      else await runGradleTasks(prepared, [":assembleDebug"]);
    } else {
      const acquire = role === "setup" && Boolean(process.env.WORKBENCH_PREPARE_HOST_CACHE);
      const managed = managedInputRepository(root);
      if (!managed)
        prepared.native = await kotlinNativeToolchain(root, build, distribution, acquire, cancellation.signal);
      if (role === "setup") {
        if (acquire && !managed) await prepareNativeImageInputs(root, distribution);
        await prepareKotlinGradleInventory(prepared);
      } else if (role === "task" && selection && /^(?::[A-Za-z0-9_.-]+)+$/.test(selection)) {
        await runGradleTasks(prepared, [selection]);
      } else if (role === "compile" || role === "test" || role === "package") {
        await runPreparedKotlinGradleTarget(prepared, required(selection, "Select a Kotlin Gradle target"), role);
      } else throw new Error("Select a configured Kotlin Gradle operation");
    }
  } catch (error) {
    failure = error;
  }
  await settleCleanup([cancellation.close], failure);
}
