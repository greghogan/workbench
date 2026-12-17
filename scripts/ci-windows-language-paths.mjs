import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const [language, variant = "", distributionArgument, summaryFile, sdk] = process.argv.slice(2);
assert.ok(distributionArgument, "Pass the checkout root from the CI runner");
const distribution = resolve(distributionArgument);
const example = `examples/languages/${language}`;
const workbench = join(distribution, "bin/workbench.mjs");
const root = mkdtempSync(join(realpathSync.native(tmpdir()), "wbpaths-"));
const results = [];
let phase;
function run(command, args, { cwd = root, env = {} } = {}) {
  const result = spawnSync(command, args, {
    cwd, env: { ...process.env, ...env }, encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"], timeout: 240_000, maxBuffer: 12 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const output = [result.stderr, result.stdout].filter(Boolean).join("\n").trim();
    throw new Error(`${command} ${args[0] ?? ""}: ${result.error ?? result.status}\n${output.slice(-3700)}`);
  }
  return result.stdout.trim();
}
function write(dir, file, contents) {
  const path = join(dir, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, contents);
}
function tracked(source) {
  const files = run("git.exe", ["ls-files", "-z", "--", example], { cwd: distribution }).split("\0");
  assert.ok(files.some(Boolean), `No tracked inputs under ${example}`);
  for (const file of files.filter(Boolean)) {
    const target = join(source, file.slice(example.length + 1));
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(distribution, file), target);
  }
}
function deep(parent) {
  let path = parent;
  while (path.length < 290) path = join(path, "path-length-component-0123456789".slice(0, Math.max(1, Math.min(32, 289 - path.length))));
  return path;
}
function checkValue(output, wanted) {
  assert.equal(output.split(/\r?\n/).at(-1), wanted, output);
}
function runProbe({ source, storage, physicalSource, physicalStorage, scratch }) {
  const env = { WORKBENCH_BUILD_DIR: storage, WORKBENCH_DEPENDENCIES_DIR: storage };
  const local = (command, args, extra = {}) => run(command, args, { cwd: source, env: { ...env, ...extra } });
  const portable = (binary, args, wanted) => {
    // Isolate artifact correctness from the length of the executable path passed to CreateProcess.
    const output = join(scratch, "probe.exe");
    copyFileSync(binary, output);
    checkValue(run(output, args), wanted);
  };
  switch (language) {
    case "c":
    case "cpp": {
      const build = join(storage, "out");
      const flags = {
        ...env, WORKBENCH_VCPKG_SCRATCH: join(scratch, "vcpkg"),
        VCPKG_DEFAULT_BINARY_CACHE: join(root, "vcpkg-binary"), VCPKG_DISABLE_METRICS: "1",
        VCPKG_FORCE_SYSTEM_BINARIES: "1",
      };
      mkdirSync(flags.VCPKG_DEFAULT_BINARY_CACHE, { recursive: true });
      run("cmake.exe", [
        "-S", source, "-B", build, "-G", "Ninja", "-DCMAKE_BUILD_TYPE=Debug",
        `-DWORKBENCH_COMPILER_FAMILY=${variant}`, "-DWORKBENCH_PORTABLE_ONLY=ON",
        `-DCMAKE_TOOLCHAIN_FILE=${join(toolchain, "workbench-vcpkg.cmake")}`,
      ], { env: flags });
      phase = "build";
      run("cmake.exe", ["--build", build, "--target", "count", "--parallel", "2"], { env: flags });
      phase = "run";
      portable(join(physicalStorage, "out/count.exe"), ["a", "banana"], "3");
      return () => {
        portable(join(physicalStorage, "out/count.exe"), ["a", "banana"], "3");
        phase = "rebuild after removal";
        appendFileSync(join(physicalSource, `src/main.${language}`), "\n");
        run("cmake.exe", ["--build", join(physicalStorage, "out"), "--target", "count", "--parallel", "2"], {
          env: flags,
        });
        portable(join(physicalStorage, "out/count.exe"), ["a", "banana"], "3");
      };
    }
    case "python": {
      const variables = { UV_PROJECT_ENVIRONMENT: join(storage, "venv"), UV_CACHE_DIR: join(root, "uv"),
        UV_PYTHON_DOWNLOADS: "never" };
      local("uv.exe", ["sync", "--locked"], variables);
      phase = "run";
      const python = "from workbench_python_reference.arithmetic import add; print(add(20, 22))";
      checkValue(local("uv.exe", ["run", "--no-sync", "python", "-c", python], variables), "42");
      assert.match(local("uv.exe", ["run", "--no-sync", "pytest", "--version"], variables), /^pytest /);
      return () => {
        if (physicalSource.length > 258) {
          checkValue(run(join(physicalStorage, "venv/Scripts/python.exe"), ["-c", python]), "42");
          return;
        }
        const options = { cwd: physicalSource, env: {
          ...variables, UV_PROJECT_ENVIRONMENT: join(physicalStorage, "venv"),
        } };
        checkValue(run("uv.exe", ["run", "--no-sync", "python", "-c", python], options), "42");
        assert.match(run("uv.exe", ["run", "--no-sync", "pytest", "--version"], options), /^pytest /);
      };
    }
    case "javascript": {
      const variables = { PNPM_CONFIG_STORE_DIR: join(root, "pnpm"),
        PNPM_CONFIG_VIRTUAL_STORE_DIR: join(storage, "virtual") };
      const pnpm = (args) => local("sh.exe", ["-eu", "-c", 'exec pnpm "$@"', "wb-probe", ...args], variables);
      pnpm(["install", "--frozen-lockfile", "--prefer-offline", "--store-dir", variables.PNPM_CONFIG_STORE_DIR,
        "--virtual-store-dir", variables.PNPM_CONFIG_VIRTUAL_STORE_DIR]);
      phase = "run";
      pnpm(["run", "build"]);
      local(process.execPath, ["node_modules/@typescript/native/bin/tsc", "--project", "jsconfig.json", "--noEmit"]);
      const native = readdirSync(join(physicalStorage, "virtual")).find((name) =>
        name.startsWith("@rolldown+binding-win32-x64-msvc@"));
      assert.ok(native, "the locked Rolldown Windows addon was absent from the virtual store");
      const packagePath = join("virtual", native, "node_modules/@rolldown/binding-win32-x64-msvc");
      const addon = readdirSync(join(physicalStorage, packagePath)).find((file) => file.endsWith(".node"));
      assert.ok(addon, "expected the Rolldown native binding");
      const entry = join(packagePath, addon);
      run(process.execPath, ["-e", "require(process.argv[1])", join(storage, entry)]);
      return () => {
        run(process.execPath, [
          join(physicalSource, "node_modules/@typescript/native/bin/tsc"),
          "--project", join(physicalSource, "jsconfig.json"), "--noEmit",
        ]);
        run(process.execPath, ["-e", "require(process.argv[1])", join(physicalStorage, entry)]);
      };
    }
    case "rust": {
      assert.ok(sdk, "MSVC SDK directory is required for the native Rust fixture");
      const compilerPath = join(sdk, "bin/Hostx64/x64");
      for (const executable of ["cl.exe", "lib.exe"]) assert.ok(existsSync(join(compilerPath, executable)), executable);
      const variables = {
        CARGO_TARGET_DIR: storage, PROBE_MSVC_BIN: compilerPath,
        CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_LINKER: join(compilerPath, "link.exe"),
      };
      write(source, "probe.c", "int probe(void) { return 42; }\n");
      write(source, "build.rs", `
use std::{env, path::PathBuf, process::Command};
fn main() {
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let object = out.join("probe.obj");
    let tools = PathBuf::from(env::var_os("PROBE_MSVC_BIN").unwrap());
    assert!(Command::new(tools.join("cl.exe")).arg("/nologo").arg("/c").arg("probe.c")
        .arg(format!("/Fo{}", object.display())).status().unwrap().success());
    assert!(Command::new(tools.join("lib.exe")).arg("/nologo").arg(format!("/OUT:{}", out.join("probe.lib").display()))
        .arg(object).status().unwrap().success());
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=probe");
    println!("cargo:rerun-if-changed=probe.c");
}
`);
      const main = "src/main.rs";
      write(source, main, readFileSync(join(source, main), "utf8").replace(
        "fn main() {", 'unsafe extern "C" { fn probe() -> i32; }\nfn main() {\n    assert_eq!(unsafe { probe() }, 42);',
      ));
      local("cargo.exe", ["build", "--locked", "--bin", "rust-reference"], variables);
      phase = "run";
      portable(join(physicalStorage, "debug/rust-reference.exe"), ["20", "22"], "42");
      return () => {
        portable(join(physicalStorage, "debug/rust-reference.exe"), ["20", "22"], "42");
        phase = "rebuild after removal";
        appendFileSync(join(physicalSource, "probe.c"), "\n");
        run("cargo.exe", ["build", "--locked", "--offline", "--bin", "rust-reference"], {
          cwd: physicalSource, env: { ...variables, CARGO_TARGET_DIR: physicalStorage },
        });
      };
    }
    case "java": {
      local(process.execPath, [join(source, "scripts/check.mjs"), "build", distribution], {
        WORKBENCH_MAVEN_REPOSITORY: join(storage, "m2"),
      });
      const verify = (base) => checkValue(run("java.exe", ["-jar", join(base, "java/target/count.jar"), "97", "banana"]), "3");
      phase = "run";
      verify(storage);
      return () => verify(physicalStorage);
    }
    case "php": {
      const variables = { COMPOSER_VENDOR_DIR: join(storage, "vendor"), COMPOSER_CACHE_DIR: join(root, "composer") };
      local(process.execPath, [workbench, "php-package-manager-exec", "--",
        "install", "--prefer-dist", "--no-interaction", "--no-progress"], variables);
      phase = "run";
      const verify = (base) => checkValue(run("php.exe", ["-r",
        "require $argv[1]; echo WorkbenchReference\\Arithmetic::countByte('banana', 97), PHP_EOL;",
        join(base, "vendor/autoload.php")]), "3");
      verify(storage);
      return () => verify(physicalStorage);
    }
    case "go": {
      const variables = { GOCACHE: join(storage, "cache"), GOMODCACHE: join(storage, "modules"),
        GOTOOLCHAIN: "local", CGO_ENABLED: "1" };
      write(source, "probe_cgo.go", [
        "package reference", "/" + "* static int probe(void) { return 42; } *" + "/", 'import "C"',
        "func nativeProbe() int { return int(C.probe()) }", "",
      ].join("\n"));
      write(source, "probe_cgo_test.go", [
        "package reference", 'import "testing"',
        'func TestNativeProbe(t *testing.T) { if nativeProbe() != 42 { t.Fatal("native probe failed") } }', "",
      ].join("\n"));
      local("go.exe", ["mod", "download"], variables);
      phase = "build and test";
      local("go.exe", ["test", "-run", "^TestNativeProbe$", "."], variables);
      local("go.exe", ["build", "-o", join(storage, "count.exe"), "./cmd/count"], variables);
      phase = "run";
      portable(join(physicalStorage, "count.exe"), ["a", "banana"], "3");
      return () => portable(join(physicalStorage, "count.exe"), ["a", "banana"], "3");
    }
    default: throw new Error(`Unknown probe ${language}`);
  }
}

function trial(name, long, alias, otherVolume) {
  const base = join(root, name);
  const physicalSource = long === "source" ? deep(join(base, "checkout")) : join(base, "src");
  const physicalStorage = long === "storage" ? deep(join(otherVolume ?? base, "storage")) : join(base, "store");
  const scratch = join(base, "short");
  const link = join(base, "j");
  for (const path of [physicalSource, physicalStorage, scratch]) mkdirSync(path, { recursive: true });
  tracked(physicalSource);
  if (alias) {
    const target = long === "source" ? physicalSource : physicalStorage;
    symlinkSync(target, link, "junction");
    assert.equal(realpathSync.native(link), realpathSync.native(target));
  }
  const source = alias && long === "source" ? link : physicalSource;
  const storage = alias && long === "storage" ? link : physicalStorage;
  const row = { name, source: physicalSource.length, storage: physicalStorage.length,
    observed: "passed", afterRemoval: alias ? "pending" : "n/a" };
  try {
    phase = "acquisition or configure";
    const verify = runProbe({ source, storage, physicalSource, physicalStorage, scratch });
    if (alias) {
      phase = "run after removal";
      rmSync(link);
      assert.ok(!lstatSync(link, { throwIfNoEntry: false }), "junction still present");
      assert.ok(existsSync(physicalSource) && existsSync(physicalStorage));
      try {
        verify();
        row.afterRemoval = "passed";
      } catch (error) {
        row.afterRemoval = `${phase}: ${String(error).split("\n")[0]}`;
        console.log(`DETAIL ${name} after removal\n${String(error)}`);
      }
    }
  } catch (error) {
    row.observed = `${phase}: ${String(error).split("\n")[0]}`;
    if (alias) row.afterRemoval = "not reached";
    console.log(`DETAIL ${name}\n${String(error)}`);
  } finally {
    // A tool may recreate the path as an ordinary directory while trying to reuse its old configuration.
    if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) rmSync(link);
    console.log(`PATH_RESULT ${JSON.stringify(row)}`);
    results.push(row);
  }
}

let toolchain;
try {
  if (language === "c" || language === "cpp") {
    toolchain = join(process.env.WORKBENCH_BUILD_DIR, "path-probe-config");
    run(process.execPath, [workbench, "vcpkg-prepare", join(distribution, example),
      toolchain, "--compiler", variant], { cwd: join(distribution, example) });
  }
  const working = deep(join(root, "cwd"));
  mkdirSync(working, { recursive: true });
  const control = spawnSync(process.execPath, ["-e", "console.log('started')"], {
    cwd: working, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8",
  });
  console.log(`CWD_RESULT length=${working.length} status=${control.status} error=${control.error?.code ?? ""}`);
  trial("baseline", undefined, false);
  assert.equal(results[0].observed, "passed", "The short-path control must work before interpreting long-path trials");
  trial("checkout-direct", "source", false);
  trial("checkout-junction", "source", true);
  trial("storage-direct", "storage", false);
  trial("storage-junction", "storage", true);
  if (language === "java" && summaryFile) {
    const runnerTemp = resolve(dirname(summaryFile), "..");
    if (statSync(runnerTemp).dev !== statSync(root).dev) {
      const otherVolume = mkdtempSync(join(runnerTemp, "wbjava-"));
      try {
        trial("storage-other-volume", "storage", false, otherVolume);
      } finally {
        rmSync(otherVolume, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
      }
    }
  }
} finally {
  if (summaryFile) {
    const cell = (value) => String(value).replaceAll("|", "&#124;").replaceAll("\n", " ");
    appendFileSync(summaryFile, [
      `## ${language}${variant ? ` (${variant})` : ""}`, "",
      "| Trial | Checkout chars | Storage chars | Result | After junction removal |",
      "| --- | ---: | ---: | --- | --- |",
      ...results.map((row) => `| ${[row.name, row.source, row.storage, row.observed, row.afterRemoval].map(cell).join(" | ")} |`),
      "",
    ].join("\n"));
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 });
}
