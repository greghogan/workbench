import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import {
  prepareKotlinGradleInventory,
  preparedKotlinGradleTargets,
  runPreparedKotlinGradleTarget,
} from "../../../src/core/toolchains/kotlin-gradle.js";

/** Exercise the real Gradle process and task selection without fetching external plugins. */
const configured = process.env.WORKBENCH_TEST_KOTLIN_GRADLE_TOOLS;
test.runIf(!!configured)(
  "Kotlin Gradle check and packaging selections share the prepared targets and reject stale inputs",
  async () => {
    if (!configured) throw new Error("Missing verified Gradle distribution and JDK");
    const tools = JSON.parse(configured) as { command: string; javaHome: string; version: string; home: string };
    const root = mkdtempSync(join(tmpdir(), "workbench-kotlin-gradle-"));
    const build = join(root, "workbench-build");
    const distribution = resolve(import.meta.dirname, "../../../..");
    const signal = AbortSignal.timeout(90_000);
    const prepared = { ...tools, root, build, distribution, signal };
    try {
      mkdirSync(build);
      mkdirSync(join(root, "gradle"));
      writeFileSync(
        join(root, "gradle/verification-metadata.xml"),
        `<verification-metadata xmlns="https://schema.gradle.org/dependency-verification">
  <configuration><verify-metadata>true</verify-metadata><verify-signatures>false</verify-signatures></configuration>
  <components/>
</verification-metadata>`,
      );
      writeFileSync(join(root, "settings.gradle"), "rootProject.name = 'workbench-target-test'\ninclude 'shared'\n");
      const shared = join(root, "shared");
      mkdirSync(shared);
      const script = join(shared, "build.gradle");
      writeFileSync(
        script,
        `
class Target {
    String name
    String platformType
    List compilations
    List testRuns
    String artifactsTaskName
}
class KotlinExtension { List targets }
class Compilation { Object compileTaskProvider }
class TestRun { Object executionTask }

def compile = tasks.register('compileBackend') { doLast { file('compiled').text = 'jvm' } }
def tests = tasks.register('backendTest') { doLast { file('checked').text = 'jvm' } }
tasks.register('backendJar') { doLast { file('packaged').text = 'jvm' } }
def backend = new Target(name: 'backend', platformType: 'jvm',
    compilations: [new Compilation(compileTaskProvider: compile)],
    testRuns: [new TestRun(executionTask: tests)], artifactsTaskName: 'backendJar')
def web = new Target(name: 'web', platformType: 'js', compilations: [], testRuns: [], artifactsTaskName: 'notRegistered')
extensions.add('kotlin', new KotlinExtension(targets: [backend, web]))
`,
      );
      await prepareKotlinGradleInventory(prepared);
      const targets = preparedKotlinGradleTargets(prepared);
      expect([...targets.keys()]).toEqual([":shared:backend", ":shared:web"]);
      expect(targets.get(":shared:backend")?.tasks.get("compile")).toEqual([":shared:compileBackend"]);
      await runPreparedKotlinGradleTarget(prepared, ":shared:backend", "test");
      await runPreparedKotlinGradleTarget(prepared, ":shared:backend", "package");
      expect(existsSync(join(shared, "checked"))).toBe(true);
      expect(existsSync(join(shared, "packaged"))).toBe(true);
      await expect(runPreparedKotlinGradleTarget(prepared, ":shared:web", "package")).rejects.toThrow(
        /no enabled package/,
      );
      writeFileSync(script, "// Gradle target configuration changed\n");
      expect(() => preparedKotlinGradleTargets(prepared)).toThrow(/inventory is stale/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
  120_000,
);
