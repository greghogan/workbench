import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { compare } from "semver";
import { withEngineeringRun } from "../../../src/core/artifacts/engineering-run.mjs";
import { mavenChecksums } from "../../../src/core/toolchains/maven/maven-artifacts.js";
import { required } from "../../../src/core/runtime/invariants.js";
import {
  copyJavaStarter,
  verifyJavaWorkspaceConsumerDistribution,
} from "../../../../scripts/maintenance/maven-consumer.mjs";
export { verifyJavaWorkspaceConsumerDistribution };

/** Exercise a real direct/transitive runtime closure using artifacts already pinned by the starter. */
export async function verifyJavaConsumerDistribution(distribution: string): Promise<void> {
  await withEngineeringRun(tmpdir(), "java-consumer", async (run) => {
    const project = join(run.directory, "project");
    copyJavaStarter(distribution, project);
    const pom = join(project, "pom.xml"),
      source = join(project, "src/main/java/org/example/workbench/Count.java");
    const originalPom = readFileSync(pom, "utf8"),
      originalSource = readFileSync(source, "utf8");
    const checksums = mavenChecksums(readFileSync(join(project, ".mvn/checksums/checksums.sha256"), "utf8"));
    const version = (artifact: string) =>
      required(
        [...checksums.keys()]
          .flatMap((path) => {
            const match = new RegExp(`^org/apache/commons/${artifact}/([^/]+)/${artifact}-\\1\\.jar$`).exec(path);
            return match?.[1] ? [match[1]] : [];
          })
          .sort(compare)
          .at(-1),
        `Pinned ${artifact} runtime fixture`,
      );
    const textVersion = version("commons-text"),
      langVersion = version("commons-lang3");
    const dependency = (artifact: string, selected: string) =>
      `<dependency><groupId>org.apache.commons</groupId><artifactId>${artifact}</artifactId><version>${selected}</version></dependency>`;
    assert.ok(originalPom.includes("</properties>") && originalPom.includes("<dependencies>"));
    assert.equal(originalSource.split("args[1].getBytes").length, 2);
    // Select a reviewed transitive version; do not introduce a second set of fixture dependency pins.
    writeFileSync(
      pom,
      originalPom
        .replace("<dependencies>", `<dependencies>${dependency("commons-text", textVersion)}`)
        .replace(
          "</properties>",
          `</properties><dependencyManagement><dependencies>${dependency("commons-lang3", langVersion)}</dependencies></dependencyManagement>`,
        ),
    );
    writeFileSync(
      source,
      originalSource.replace(
        "args[1].getBytes",
        "org.apache.commons.text.StringEscapeUtils.escapeJson(args[1]).getBytes",
      ),
    );
    const output = join(run.directory, "dist");
    const env = { ...process.env, WORKBENCH_BUILD_DIR: join(run.directory, "build"), WORKBENCH_RELEASE_OUTPUT: output };
    const release = () =>
      run.run(process.execPath, [join(project, "scripts/check.mjs"), "release", distribution], { cwd: project, env });
    const verify = () =>
      run.run(process.execPath, [join(project, "scripts/release-verify.mjs"), output, project, distribution], {
        cwd: run.directory,
        env,
      });
    await release();
    await verify();
    const library = join(
      output,
      `count/lib/org/apache/commons/commons-lang3/${langVersion}/commons-lang3-${langVersion}.jar`,
    );
    assert.ok(existsSync(library), "The application must include its transitive dependency");
    const held = readFileSync(library);
    rmSync(library);
    const broken = await run.command("java", ["-jar", join(output, "count/count.jar"), "97", "banana"], {
      cwd: run.directory,
      env,
    });
    assert.notEqual(broken.status, 0, "Consumer execution must detect a missing transitive dependency");
    assert.match(broken.stderr, /NoClassDefFoundError/);
    writeFileSync(library, held);
    writeFileSync(pom, originalPom);
    writeFileSync(source, originalSource);
    await release();
    assert.equal(
      existsSync(join(output, "count/lib")),
      false,
      "Removed dependencies must leave the application distribution",
    );
    await verify();
    writeFileSync(join(project, ".mvn/runtime.json"), '{"kind":"library"}\n');
    await release();
    assert.equal(
      existsSync(join(output, "count/run")),
      false,
      "Thin libraries must not advertise an application launcher",
    );
    await verify();
    console.log(
      "Verified Java direct/transitive runtime closure, independent consumer execution, missing-library failure, and dependency removal.",
    );
  });
  await verifyJavaWorkspaceConsumerDistribution(distribution);
}
