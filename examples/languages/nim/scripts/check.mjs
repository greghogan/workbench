import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { verifyCommand } from "./release-verify.mjs";

const { env } = process;
const role = process.argv[2];
const cliSource = "src/workbench_count_cli.nim";
const executableSuffix = process.platform === "win32" ? ".exe" : "";
const cliName = "workbench-count" + executableSuffix;

function run(command, args) {
  const { error, status, signal, stdout, stderr } = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (error) throw error;
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  if (status !== 0) throw new Error(`${command} exited with ${signal ?? status}`);
  return stdout + stderr;
}

function files(directory) {
  return readdirSync(directory, { withFileTypes: true })
    .flatMap((entry) => {
      const path = join(directory, entry.name);
      return entry.isDirectory() ? files(path) : entry.isFile() ? [path] : [];
    })
    .sort();
}

function format(scratch) {
  const executable = env.WORKBENCH_NIMPRETTY ?? "nimpretty";
  const sourceFiles = [...files("src"), ...files("tests"), "workbench_count.nimble"].filter((path) =>
    /\.(?:nim|nimble)$/.test(path),
  );
  const changed = [];
  const output = join(scratch, "formatted.nim");
  for (const source of sourceFiles) {
    rmSync(output, { force: true });
    run(executable, ["--indent:2", "--maxLineLen:100", `--out:${output}`, source]);
    const original = readFileSync(source, "utf8").replaceAll("\r\n", "\n");
    const formatted = readFileSync(output, "utf8").replaceAll("\r\n", "\n");
    if (formatted === original) continue;
    changed.push(source);
    if (role === "format-write") writeFileSync(source, formatted);
  }
  if (changed.length && role === "format") throw new Error(`nimpretty would change ${changed.join(", ")}`);
}

function preparedPaths() {
  const packages = JSON.parse(env.WORKBENCH_NIM_PACKAGE_PATHS ?? "null");
  if (
    !Array.isArray(packages) ||
    !packages.length ||
    !packages.every((path) => typeof path === "string" && isAbsolute(path))
  )
    throw new Error("Prepare the locked Nimble sources with Workbench before compiling");
  return packages;
}

function compile(source, scratch, output, release = false) {
  const compiler = env.WORKBENCH_CC;
  const family = { clang: "clang", gcc: "gcc", msvc: "vcc" }[env.WORKBENCH_COMPILER];
  if (!compiler || !isAbsolute(compiler) || !family)
    throw new Error("Select a Workbench C compiler or use the configured managed package build");
  const executable = env.WORKBENCH_NIM ?? "nim";
  const cStandard = env.WORKBENCH_C_STANDARD ?? "17";
  const standardFlag = family === "vcc" ? `/std:c${cStandard}` : `-std=c${cStandard}`;
  const diagnostics = run(executable, [
    "c",
    "--skipUserCfg:on",
    "--skipParentCfg:on",
    "--noNimblePath",
    "--colors:off",
    "--hints:off",
    "--styleCheck:error",
    "--hintAsError:XDeclaredButNotUsed:on",
    "--hintAsError:DuplicateModuleImport:on",
    "--path:src",
    ...preparedPaths().map((path) => `--path:${path}`),
    `--cc:${family}`,
    `--${family}.exe:${compiler}`,
    `--${family}.linkerexe:${compiler}`,
    `--passC:${standardFlag}`,
    `--nimcache:${scratch}`,
    ...(env.WORKBENCH_CPU_BUDGET ? [`--parallelBuild:${env.WORKBENCH_CPU_BUDGET}`] : []),
    `--out:${output}`,
    ...(release ? ["-d:release"] : []),
    source,
  ]);
  if (/\bWarning: /m.test(diagnostics)) throw new Error(`Nim reported warnings compiling ${source}`);
}

function check(scratch) {
  const cli = join(scratch, cliName);
  switch (role) {
    case "format":
    case "format-write":
      format(scratch);
      return;

    case "lint":
      compile(cliSource, join(scratch, "cli"), cli);
      return;

    case "build": {
      compile(cliSource, join(scratch, "cli"), cli);
      const output = join(builds, "debug");
      mkdirSync(output, { recursive: true });
      copyFileSync(cli, join(output, cliName));
      return;
    }

    case "test": {
      const unit = join(scratch, "unit" + executableSuffix);
      compile("tests/count_test.nim", join(scratch, "tests"), unit);
      run(unit, []);
      compile(cliSource, join(scratch, "cli"), cli);
      verifyCommand(cli, scratch);
      return;
    }

    case "release": {
      compile(cliSource, join(scratch, "cli"), cli, true);
      const output = resolve(env.WORKBENCH_RELEASE_OUTPUT ?? env.WORKBENCH_DIST_DIR ?? "dist");
      mkdirSync(output, { recursive: true });
      copyFileSync(cli, join(output, cliName));
      copyFileSync("LICENSE", join(output, "LICENSE"));
      const jsony = preparedPaths().find((path) => existsSync(join(path, "jsony.nim")));
      if (!jsony) throw new Error("Missing verified jsony sources for release");
      copyFileSync(join(jsony, "..", "LICENSE"), join(output, "jsony-LICENSE"));
      return;
    }

    default:
      throw new Error(`Unknown Nim check role ${role}`);
  }
}

const builds = resolve(env.WORKBENCH_BUILD_DIR ?? "build");
mkdirSync(builds, { recursive: true });
const scratch = mkdtempSync(join(builds, "nim-"));
try {
  check(scratch);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
