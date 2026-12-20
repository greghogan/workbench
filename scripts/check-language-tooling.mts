import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { buildLua, runtimeBuildCommands } from "../app/src/core/artifacts/runtime-builds.ts";
import { prepareNativeImageInputs } from "../app/src/core/artifacts/native-image-inputs.ts";
import { settleCleanup } from "../app/src/core/diagnostics/diagnostic-errors.mjs";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { required } from "../app/src/core/runtime/invariants.ts";
import { processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { createCacheScratch } from "../app/src/core/runtime/owned-scratch.mjs";
import { cacheScratchRoot } from "../app/src/core/storage/storage.ts";
import { luaTools } from "../app/src/core/toolchains/lua-check.ts";
import { assetFor } from "../app/src/core/toolchains/native/native-assets.ts";
import { installNativeTools, nativeEnvironment } from "../app/src/core/toolchains/native/native-tools.ts";
import { download, extractArchive, type ToolAsset } from "../app/src/core/toolchains/tool-downloads.ts";
import { executeOwnedTool, findTool } from "../app/src/core/toolchains/tool-execution.ts";
import { standaloneTools } from "../app/src/core/toolchains/toolchains.ts";
import { luaToolingArchives } from "../app/test/fixtures/lua-tooling-inputs.mts";

const minimumJDK: ToolAsset = {
  url: "https://github.com/adoptium/temurin17-binaries/releases/download/jdk-17.0.20.1%2B1/OpenJDK17U-jdk_x64_linux_hotspot_17.0.20.1_1.tar.gz",
  sha256: "3808d1d15e3ec6bd5b84057fb5d84c33d8a1536a258146bcea2e603fc726e08e",
  format: "tar",
  strip: 1,
  bin: "bin",
};

if (process.platform !== "linux" || process.arch !== "x64")
  throw new Error("The Lua ABI and minimum-JDK fixtures use native Linux x64");

const root = process.cwd();
const kotlin = "examples/languages/kotlin";
const multiplatform = kotlin + "/gradle";
const lua = "examples/languages/lua";
const cancellation = processCancellation();
const { signal } = cancellation;
const scratch = createCacheScratch(cacheScratchRoot(), "language-tooling");
const unpack = async (name: string, asset: ToolAsset) => {
  const destination = join(scratch.directory, name);
  mkdirSync(destination);
  return extractArchive(await download(asset, { signal }), destination, asset, undefined, signal);
};
let failure: unknown;
try {
  for (const path of [kotlin, multiplatform, lua]) await installNativeTools(root, path);

  const minimum = await unpack("jdk", minimumJDK);
  const repository = join(scratch.directory, "maven");
  process.env.WORKBENCH_MAVEN_REPOSITORY = repository;
  await prepareNativeImageInputs(join(root, "app/test/fixtures/kotlin-maven"), root);
  const javaEnv = nativeEnvironment(join(root, kotlin), root);
  const gradleEnv = nativeEnvironment(join(root, multiplatform), root);

  const luaPath = join(root, lua);
  const luaEnv = nativeEnvironment(luaPath, root);
  const tools = luaTools(luaPath, luaEnv);
  const version = required(standaloneTools(luaPath).get("lua"), "Missing example Lua pin");
  const luaAsset = required(
    assetFor(root, { name: "lua", version, source: ".tool-versions" }, luaPath),
    "Missing Lua asset",
  );
  const source = await unpack("lua", luaAsset);
  const header = join(source, "src/luaconf.h");
  const declaration = readBoundedFile(header, 64 * 1024, "Lua ABI configuration").toString("utf8");
  const alternate = declaration.replace(/^#define[ \t]+LUA_32BITS[ \t]+0[ \t]*$/m, "#define LUA_32BITS 1");
  if (declaration === alternate)
    throw new Error("The pinned Lua source does not expose the expected 32-bit ABI setting");
  writeFileSync(header, alternate);
  const runtime = await buildLua(source, join(scratch.directory, "alternate"), runtimeBuildCommands(signal), luaEnv);

  const archives = join(scratch.directory, "rocks");
  mkdirSync(archives);
  for (const archive of luaToolingArchives)
    copyFileSync(await download(archive, { signal }), join(archives, basename(new URL(archive.url).pathname)));

  const maven = required(findTool("mvn", javaEnv, root), "Missing selected Maven");
  await executeOwnedTool(
    process.execPath,
    [
      join(root, "node_modules/vitest/vitest.mjs"),
      "run",
      "--configLoader",
      "native",
      "app/test/integration/tooling/kotlin_gradle.test.mts",
      "app/test/integration/tooling/kotlin_maven.test.mts",
      "app/test/integration/tooling/lua_prepared_tree.test.mts",
    ],
    {
      cwd: root,
      signal,
      owner: scratch.owner,
      env: {
        ...process.env,
        WORKBENCH_TEST_KOTLIN_MAVEN_TOOLS: JSON.stringify({
          repository,
          javaHome: javaEnv.JAVA_HOME,
          mavenHome: dirname(dirname(maven)),
          minimumJava: join(minimum, "bin/java"),
        }),
        WORKBENCH_TEST_KOTLIN_GRADLE_TOOLS: JSON.stringify({
          command: findTool("gradle", gradleEnv, root),
          javaHome: gradleEnv.JAVA_HOME,
          version: standaloneTools(join(root, multiplatform)).get("gradle"),
          home: join(scratch.directory, "gradle"),
        }),
        WORKBENCH_TEST_LUA_ARCHIVES: archives,
        WORKBENCH_TEST_LUA_TOOLS: JSON.stringify(tools),
        WORKBENCH_TEST_LUA_ALTERNATE_TOOLS: JSON.stringify({
          ...tools,
          interpreter: join(runtime, "bin/lua"),
          include: join(runtime, "include"),
          library: join(runtime, "lib/liblua.a"),
        }),
      },
    },
  );
} catch (error) {
  failure = error;
}
await settleCleanup([scratch.release, cancellation.close], failure);
