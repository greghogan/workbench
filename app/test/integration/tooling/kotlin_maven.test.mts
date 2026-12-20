import { spawnSync } from "node:child_process";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { javaCoverageSummary } from "../../../../scripts/java-coverage.mjs";

const configured = process.env.WORKBENCH_TEST_KOTLIN_MAVEN_TOOLS;

test.runIf(process.platform === "linux" && !!configured)(
  "tests and packages mixed Kotlin and Java offline for the declared minimum JDK",
  () => {
    if (!configured) throw new Error("Missing pinned Maven qualification inputs");
    const tools = JSON.parse(configured) as {
      repository: string;
      javaHome: string;
      mavenHome: string;
      minimumJava: string;
    };
    const distribution = resolve(import.meta.dirname, "../../../..");
    const root = mkdtempSync(join(tmpdir(), "workbench-kotlin-maven-"));
    const project = join(root, "project");
    const release = join(root, "release");
    const invoke = join(root, "maven.mjs");
    const wrapper = pathToFileURL(join(distribution, "scripts/java-check.mjs")).href;
    const env = {
      ...process.env,
      HOME: root,
      JAVA_HOME: tools.javaHome,
      PATH: [join(tools.javaHome, "bin"), join(tools.mavenHome, "bin"), process.env.PATH].join(delimiter),
      WORKBENCH_CACHE_HOME: join(root, "cache"),
      WORKBENCH_STATE_HOME: join(root, "state"),
      WORKBENCH_BUILD_DIR: join(root, "build"),
      WORKBENCH_DIST_DIR: release,
      WORKBENCH_CHECK_SCOPED: "1",
      WORKBENCH_OFFLINE: "1",
      WORKBENCH_MAVEN_REPOSITORY: tools.repository,
    };
    const offline = (role: string) =>
      spawnSync(
        "bwrap",
        [
          "--unshare-net",
          "--die-with-parent",
          "--ro-bind",
          "/",
          "/",
          "--dev-bind",
          "/dev",
          "/dev",
          "--proc",
          "/proc",
          "--bind",
          root,
          root,
          "--chdir",
          project,
          process.execPath,
          invoke,
          role,
        ],
        { env, encoding: "utf8", timeout: 90_000, maxBuffer: 2 * 1024 * 1024 },
      );
    try {
      cpSync(join(distribution, "app/test/fixtures/kotlin-maven"), project, { recursive: true });
      mkdirSync(release);
      writeFileSync(
        invoke,
        `
import { runJavaCheckCommand } from ${JSON.stringify(wrapper)};
await runJavaCheckCommand({
  distribution: ${JSON.stringify(distribution)}, role: process.argv[2], artifact: "count.jar",
});
`,
      );
      const minimum = spawnSync(tools.minimumJava, ["-version"], { encoding: "utf8", env, timeout: 20_000 });
      expect(minimum.status, minimum.stderr).toBe(0);
      expect(minimum.stderr).toContain("17.0.20.1+1");

      for (const role of ["coverage", "release"]) {
        const result = offline(role);
        expect(result.status, result.error?.message ?? result.stdout + result.stderr).toBe(0);
      }
      const coverage = JSON.parse(readFileSync(join(project, "coverage/coverage-summary.json"), "utf8")) as Record<
        string,
        { lines: { total: number; covered: number } }
      >;
      const javaSource = "src/main/java/org/example/workbench/WordRules.java";
      const kotlinSource = "src/main/kotlin/org/example/workbench/Count.kt";
      const unusedSource = "src/main/kotlin/org/example/workbench/Unused.kt";
      expect(Object.keys(coverage)).toEqual([javaSource, kotlinSource]);
      const jar = join(release, "count", "count.jar");
      for (const java of [tools.minimumJava, join(tools.javaHome, "bin/java")]) {
        const result = spawnSync(java, ["-jar", jar, "97", "banana"], {
          cwd: root,
          encoding: "utf8",
          env,
          timeout: 20_000,
        });
        expect(result.status, result.error?.message ?? result.stderr).toBe(0);
        expect(result.stdout.trim()).toBe("2");
      }

      appendFileSync(join(project, kotlinSource), "\nfun unusedInCount(): Int = 42\n");
      writeFileSync(join(project, unusedSource), "package org.example.workbench\nfun unusedWordCount(): Int = 1\n");
      const incomplete = offline("coverage");
      expect(incomplete.status).toBe(1);
      expect(incomplete.stdout + incomplete.stderr).toMatch(/lines covered ratio/);
      const report = readFileSync(join(project, "coverage/jacoco.xml"), "utf8");
      const lines = javaCoverageSummary(report, [javaSource, kotlinSource, unusedSource]);
      const counted = lines[kotlinSource]?.lines;
      expect(counted?.covered).toBeGreaterThan(0);
      expect(counted?.total).toBeGreaterThan(counted?.covered ?? 0);
      expect(lines[unusedSource]?.lines).toEqual({ covered: 0, total: 1 });

      writeFileSync(
        join(project, "src/main/kotlin/org/example/workbench/TooNew.kt"),
        "package org.example.workbench\nfun postJava17() = java.util.SequencedCollection::class\n",
      );
      const invalid = offline("type");
      expect(invalid.status, invalid.error?.message ?? invalid.stderr).toBe(1);
      expect(invalid.stdout + invalid.stderr).toMatch(/unresolved reference.*SequencedCollection/i);

      const checksums = join(project, ".mvn/checksums/checksums.sha256");
      writeFileSync(
        checksums,
        readFileSync(checksums, "utf8").replace(/^.*annotations\/13\.0\/annotations-13\.0\.jar\r?\n/m, ""),
      );
      const missing = offline("test");
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain("Missing reviewed checksum for late Maven artifact");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  },
  150_000,
);
