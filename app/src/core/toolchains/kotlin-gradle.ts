import { withCacheLock } from "../storage/cache-lock.js";
import { isGradleProjectInput, kotlinGradleInputs } from "./jvm-build-system.js";
import { basename, dirname, join, isAbsolute } from "node:path";
import {
  accessSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { createCacheScratch } from "../runtime/owned-scratch.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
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
import { nativeEnvironment } from "./native/native-tools.js";
import { managedInputRepository } from "../execution/environments/managed-inputs.js";

const platforms = new Set(["jvm", "js", "wasm", "native", "androidJvm", "common"]);
const operations = ["compile", "test", "browser", "package"] as const;
type Operation = (typeof operations)[number];
const gradlePath = /^(?::[A-Za-z0-9_.-]+)+$/;

interface GradleTarget {
  name: string;
  platform: string;
  nativeTarget: string | null;
  tasks: ReadonlyMap<Operation, readonly string[]>;
}

/** Discovery never opens this report. Only a prepared Gradle invocation can supply authoritative target names. */
function decodeGradleTargets(value: unknown, gradleVersion: string) {
  const model = record(value, "Invalid Kotlin Gradle target inventory");
  if (model.schemaVersion !== 2 || model.gradle !== gradleVersion || typeof model.requiresRefresh !== "boolean")
    throw new Error("Kotlin Gradle target inventory differs from the prepared Gradle version");
  const targets = new Map<string, GradleTarget>();
  for (const entry of records(model.targets, "Kotlin Gradle inventory requires targets")) {
    const name = string(entry.name, "Kotlin Gradle target requires a name");
    const project = string(entry.project, "Kotlin Gradle target requires a project path");
    const qualified = project === ":" ? name : project + ":" + name;
    const platform = string(entry.platform, "Kotlin Gradle target requires a platform");
    const nativeTarget =
      entry.nativeTarget === null ? null : string(entry.nativeTarget, "Invalid Kotlin/Native target");
    if (
      !/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name) ||
      (project !== ":" && !gradlePath.test(project)) ||
      targets.has(qualified) ||
      !platforms.has(platform) ||
      (platform === "native" ? !nativeTarget || !/^[a-z0-9_]+$/.test(nativeTarget) : nativeTarget !== null)
    )
      throw new Error("Invalid or duplicate Kotlin Gradle target " + name);
    const tasks = new Map(
      operations.map((operation) => {
        const selected = strings(entry[operation], "Kotlin Gradle target requires a " + operation + " task list");
        if (
          new Set(selected).size !== selected.length ||
          selected.some(
            (task) =>
              !gradlePath.test(task) || task.slice(0, task.lastIndexOf(":")) !== (project === ":" ? "" : project),
          )
        )
          throw new Error("Invalid Kotlin Gradle task selection for " + name + " " + operation);
        return [operation, selected];
      }),
    );
    targets.set(qualified, { name: qualified, platform, nativeTarget, tasks });
  }
  if (!targets.size) throw new Error("The Gradle project declares no Kotlin targets");
  return { targets, requiresRefresh: model.requiresRefresh };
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

function inputIdentity(prepared: PreparedGradle, installation: ReturnType<typeof gradleInstallation>): string {
  const files = kotlinGradleInputs(prepared.root, [prepared.build, prepared.home]).map((name) => [
    name,
    hashFile(join(prepared.root, name), 16 * 1024 * 1024, "Gradle build input"),
  ]);
  return createHash("sha256")
    .update(
      JSON.stringify([
        process.platform,
        process.arch,
        prepared.version,
        prepared.home,
        hashFile(installation.launcher, 2 * 1024 * 1024, "Gradle launcher"),
        hashFile(installation.agent, 16 * 1024 * 1024, "Gradle instrumentation agent"),
        hashFile(installation.java, 16 * 1024 * 1024, "Gradle Java launcher"),
        hashFile(installation.inventoryScript, 64 * 1024, "Gradle inventory script"),
        files,
        prepared.native?.data,
      ]),
    )
    .digest("hex");
}

function gradleInstallation(prepared: PreparedGradle) {
  for (const path of [prepared.command, prepared.javaHome, prepared.home, prepared.root, prepared.build])
    if (!isAbsolute(path)) throw new Error("Kotlin Gradle requires absolute prepared paths");
  const library = join(dirname(dirname(realpathSync(prepared.command))), "lib");
  return {
    java: realpathSync(join(prepared.javaHome, "bin", process.platform === "win32" ? "java.exe" : "java")),
    agent: join(library, "agents", `gradle-instrumentation-agent-${prepared.version}.jar`),
    launcher: join(library, `gradle-gradle-cli-main-${prepared.version}.jar`),
    inventoryScript: join(prepared.distribution, "scripts", "kotlin-gradle-inventory.init.gradle"),
  };
}

function preparedInvocation(prepared: PreparedGradle, installation: ReturnType<typeof gradleInstallation>) {
  return {
    command: installation.java,
    // Java receives Unicode arguments directly on Windows without a batch-file round trip.
    args: [
      "-Xmx64m",
      "-Xms64m",
      "-javaagent:" + installation.agent,
      "-Dorg.gradle.appname=gradle",
      "-jar",
      installation.launcher,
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
      WORKBENCH_DISTRIBUTION_ROOT: prepared.distribution,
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
export async function prepareKotlinGradleInventory(
  prepared: PreparedGradle,
  installation = gradleInstallation(prepared),
) {
  const invocation = preparedInvocation(prepared, installation);
  const identity = inputIdentity(prepared, installation);
  const scratch = createCacheScratch(prepared.build, "kotlin-gradle-targets");
  let failure: unknown;
  let inventory: ReturnType<typeof decodeGradleTargets> | undefined;
  try {
    const file = join(scratch.directory, "targets.json");
    // The Gradle launcher can lose Unicode in the installed npm prefix on Windows.
    const init = join(scratch.directory, "kotlin-targets.gradle");
    copyFileSync(installation.inventoryScript, init);
    await withGradleProject(prepared, (cwd) =>
      executeOwnedTool(
        invocation.command,
        [...invocation.args, "--project-dir", cwd, "--init-script", init, ":workbenchKotlinTargets"],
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
    inventory = decodeGradleTargets(model, prepared.version);
    if (inputIdentity(prepared, installation) !== identity)
      throw new Error("Kotlin Gradle inputs changed while preparing targets");
    writeAtomic(
      join(prepared.build, "kotlin-gradle-targets.json"),
      JSON.stringify({ identity, model, ...(frozenGradleView(prepared) ? { frozen: true } : {}) }) + "\n",
    );
  } catch (error) {
    failure = error;
  }
  await settleCleanup([scratch.release], failure);
  return required(inventory, "Missing prepared Kotlin Gradle inventory");
}

function frozenGradleView(prepared: PreparedGradle): boolean {
  return (
    process.platform === "linux" &&
    process.env.WORKBENCH_CHECK_SCOPED === "1" &&
    process.env.WORKBENCH_CHECK_GRADLE_FROZEN === "1" &&
    process.env.WORKBENCH_CHECK_GRADLE_VIEW === join(prepared.build, "gradle-source-view")
  );
}

function readPreparedKotlinGradleInventory(
  prepared: PreparedGradle,
  installation: ReturnType<typeof gradleInstallation>,
) {
  const file = join(prepared.build, "kotlin-gradle-targets.json");
  const summary = record(
    JSON.parse(readBoundedFile(file, 1024 * 1024 + 256, "prepared Kotlin Gradle targets").toString("utf8")),
    "Invalid prepared Kotlin Gradle inventory",
  );
  const inventory = decodeGradleTargets(summary.model, prepared.version);
  // A frozen source and its private build output belong to this one check session.
  if (summary.frozen === true && frozenGradleView(prepared) && !inventory.requiresRefresh) return inventory;
  if (summary.identity !== inputIdentity(prepared, installation))
    throw new Error("The Kotlin Gradle target inventory is stale; prepare this root again");
  return inventory;
}

export function preparedKotlinGradleTargets(prepared: PreparedGradle): ReadonlyMap<string, GradleTarget> {
  return readPreparedKotlinGradleInventory(prepared, gradleInstallation(prepared)).targets;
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
  // Gradle needs a writable project directory even with its caches redirected.
  const stage = (destinationRoot: string) => {
    for (const entry of readdirSync(prepared.root)) {
      if (!isGradleProjectInput(entry)) continue;
      const source = join(prepared.root, entry);
      const destination = join(destinationRoot, entry);
      // Windows Gradle follows junctions and can misread the canonical Unicode path.
      if (windowsSnapshot)
        cpSync(source, destination, {
          recursive: true,
          verbatimSymlinks: true,
          filter: (path) => isGradleProjectInput(basename(path)),
        });
      else if (/^(settings|build)[.]gradle(?:[.]kts)?$/.test(entry)) copyFileSync(source, destination);
      else symlinkSync(source, destination);
    }
  };
  const shared =
    process.env.WORKBENCH_CHECK_SCOPED === "1" && process.platform === "linux"
      ? process.env.WORKBENCH_CHECK_GRADLE_VIEW
      : undefined;
  const use = async (destination?: string) => {
    if (destination && existsSync(destination)) {
      diagnostic(LogLevel.Debug, DiagnosticOperation.Command, DiagnosticOutcome.Reused, {
        command: "Gradle source view",
      });
      await run(destination);
      return;
    }
    const workspace = createCacheScratch(prepared.build, "gradle-project-source");
    let failure: unknown;
    try {
      const source = join(workspace.directory, "project");
      mkdirSync(source);
      stage(source);
      if (destination) renameSync(source, destination);
      await run(destination ?? source);
    } catch (error) {
      failure = error;
    }
    await settleCleanup([workspace.release], failure);
  };
  if (shared) {
    if (shared !== join(prepared.build, "gradle-source-view"))
      throw new Error("The Gradle source view must belong to the scoped build mount");
    await withCacheLock(shared, () => use(shared), undefined, prepared.signal);
  } else await use();
}

async function runGradleTasks(
  prepared: PreparedGradle,
  tasks: readonly string[],
  installation = gradleInstallation(prepared),
) {
  const invocation = preparedInvocation(prepared, installation);
  await withGradleProject(prepared, (cwd) =>
    executeOwnedTool(invocation.command, [...invocation.args, "--project-dir", cwd, ...tasks], {
      cwd,
      env: { ...invocation.env, PWD: cwd },
      signal: prepared.signal,
    }),
  );
}

export async function runPreparedKotlinGradleTarget(
  prepared: PreparedGradle,
  target: string | undefined,
  operation: Operation,
) {
  const installation = gradleInstallation(prepared);
  const inventory = readPreparedKotlinGradleInventory(prepared, installation);
  // Composite builds and projects outside the root can read build logic beyond our local input list.
  const { targets } = inventory.requiresRefresh
    ? await prepareKotlinGradleInventory(prepared, installation)
    : inventory;
  const selected = target
    ? target.split(",").map((name) => required(targets.get(name), "Unknown Kotlin Gradle target " + name))
    : [...targets.values()].filter(({ platform }) => platform !== "common");
  if (target)
    for (const entry of selected)
      if (!entry.tasks.get(operation)?.length)
        throw new Error("Kotlin Gradle has no enabled " + operation + " tasks for target " + entry.name);
  const tasks = [...new Set(selected.flatMap((entry) => entry.tasks.get(operation) ?? []))];
  if (!tasks.length)
    throw new Error("Kotlin Gradle has no enabled " + operation + " tasks" + (target ? " for target " + target : ""));
  await runGradleTasks(prepared, tasks, installation);
}

export async function executeKotlinGradleCheck(root: string, distribution: string, role: string, selection?: string) {
  const cancellation = processCancellation();
  let failure: unknown;
  try {
    const build = required(process.env.WORKBENCH_BUILD_DIR, "Run Kotlin Gradle through a configured Workbench check");
    const android = role === "android-prepare" || role === "android-check";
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
      const versions: unknown = JSON.parse(
        readBoundedFile(join(prepared.root, "sdk.json"), 4096, "Android SDK settings").toString("utf8"),
      );
      if (
        !Array.isArray(versions) ||
        versions.length !== 2 ||
        typeof versions[0] !== "string" ||
        !/^[1-9][0-9]{0,3}$/.test(versions[0]) ||
        typeof versions[1] !== "string" ||
        !/^\d+[.]\d+[.]\d+$/.test(versions[1])
      )
        throw new Error('Declare the Android platform and build-tools versions in sdk.json as ["36", "36.0.0"]');
      const [platform, buildTools] = versions as [string, string];
      if (
        !isAbsolute(sdk) ||
        !existsSync(join(sdk, "platforms", "android-" + platform, "android.jar")) ||
        !existsSync(join(sdk, "build-tools", buildTools))
      )
        throw new Error(`The selected Android SDK needs platform ${platform} and build-tools ${buildTools}`);
      prepared.androidSDK = sdk;
      if (role === "android-prepare") await prepareNativeImageInputs(prepared.root, distribution);
      else {
        await runGradleTasks(prepared, [":assembleDebug"]);
        await executeOwnedTool(process.execPath, [join(prepared.root, "check-emulator.mjs")], {
          cwd: prepared.root,
          env: preparedInvocation(prepared, gradleInstallation(prepared)).env,
          signal: cancellation.signal,
        });
      }
    } else {
      const acquire =
        (role === "setup" && Boolean(process.env.WORKBENCH_PREPARE_HOST_CACHE)) ||
        (role === "archive" && process.env.WORKBENCH_OFFLINE !== "1");
      const managed = managedInputRepository(root);
      if (!managed)
        prepared.native = await kotlinNativeToolchain(root, build, distribution, acquire, cancellation.signal);
      if (role === "setup" || role === "archive") {
        if (acquire && !managed) await prepareNativeImageInputs(root, distribution);
        await prepareKotlinGradleInventory(prepared);
        if (role === "archive") await runPreparedKotlinGradleTarget(prepared, selection, "package");
      } else if (role === "task" && selection && gradlePath.test(selection)) {
        await runGradleTasks(prepared, [selection]);
      } else if (role === "compile" || role === "test" || role === "browser" || role === "package") {
        if (!selection && role !== "compile" && role !== "package") throw new Error("Select a Kotlin Gradle target");
        await runPreparedKotlinGradleTarget(prepared, selection, role);
      } else throw new Error("Select a configured Kotlin Gradle operation");
    }
  } catch (error) {
    failure = error;
  }
  await settleCleanup([cancellation.close], failure);
}

export async function verifyKotlinGradleArchive(source: string, distribution: string, directory: string) {
  const cancellation = processCancellation();
  try {
    await executeOwnedTool(process.execPath, [join(source, "scripts/check-packages.mjs"), directory, distribution], {
      cwd: source,
      env: nativeEnvironment(source, distribution, { onlyTool: "java" }),
      signal: cancellation.signal,
    });
  } finally {
    cancellation.close();
  }
}
