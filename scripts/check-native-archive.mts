import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { publisherSigningFixture } from "../app/test/fixtures/publisher-signing.mts";
import { fixtureExecutableEnvironment, fixtureToolTable } from "../app/test/fixtures/project-pin-data.mts";
import { readAcquiredCIImage } from "../app/src/core/execution/ci/support/ci-image-contract.mjs";
import { record, string } from "../app/src/core/runtime/values.mjs";

const distribution = resolve(import.meta.dirname, "..");
const linux = process.platform === "linux";
const operatingSystem = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
const target = `${operatingSystem}-${process.arch}`;
const { positionals, values } = parseArgs({ allowPositionals: true, options: { destination: { type: "string" } } });
if (positionals.length > 1) throw new Error("Select at most one native archive bootstrap image");
if (!["linux-x64", "linux-arm64", "macos-arm64", "windows-x64"].includes(target))
  throw new Error(`No native archive qualification for ${target}`);

const temporary = realpathSync(mkdtempSync(join(tmpdir(), "workbench-archive-check-")));
const builder = join(temporary, "builder");
const formats: { compression: string; suffix: string; method?: number }[] = linux
  ? [{ compression: "gzip", suffix: "tar.gz" }]
  : [
      { compression: "deflate", suffix: "zip", method: 8 },
      { compression: "none", suffix: "uncompressed.zip", method: 0 },
    ];
const example = join(distribution, "examples/languages/go/.go-version");
const version = readFileSync(example, "utf8").trim();
const cli = join(distribution, "bin/workbench.mjs");

function run(project: string, args: string[], offline = false, signingHome?: string, expectFailure = false): string {
  const storage = `${project}-cache`;
  return execFileSync(process.execPath, [cli, "--plain", ...args], {
    cwd: project,
    env: {
      ...process.env,
      WORKBENCH_PROJECT_ROOT: project,
      WORKBENCH_DISTRIBUTION_ROOT: distribution,
      ...fixtureExecutableEnvironment,
      WORKBENCH_LOCAL_CONFIG_ROOT: project,
      WORKBENCH_STORAGE_ROOT: storage,
      WORKBENCH_STORAGE_EXTERNAL: "true",
      WORKBENCH_CACHE_HOME: storage,
      WORKBENCH_CONFIG_HOME: `${project}-config`,
      WORKBENCH_STATE_HOME: `${project}-state`,
      WORKBENCH_DATA_HOME: `${project}-data`,
      WORKBENCH_OFFLINE: offline ? "1" : "0",
      ...(signingHome ? { GNUPGHOME: signingHome } : {}),
    },
    encoding: "utf8",
    stdio: ["ignore", "pipe", expectFailure ? "pipe" : "inherit"],
    timeout: 180_000,
  });
}

let signing: ReturnType<typeof publisherSigningFixture> | undefined;
try {
  let bootstrap = positionals[0];
  if (linux) {
    if (!bootstrap) {
      const inspect = (args: string[]) =>
        execFileSync(process.execPath, [cli, ...args], { cwd: distribution, encoding: "utf8" });
      const configured = record(
        JSON.parse(inspect(["config", "get", "ci.images", "--scope", "project"])),
        "Invalid CI image configuration",
      );
      const profile = string(
        configured.native,
        "Select a native toolchain image in ci.images.native for archive qualification",
      );
      const evidence = join(temporary, "bootstrap.json");
      inspect([
        "ci-image-acquire",
        profile,
        "--output",
        evidence,
        ...(values.destination ? ["--destination", values.destination] : []),
      ]);
      bootstrap = readAcquiredCIImage(JSON.parse(readFileSync(evidence, "utf8"))).image;
    }
    try {
      execFileSync(
        "docker",
        [
          "run",
          "--rm",
          "--pull=never",
          "--network=none",
          "--entrypoint",
          "/bin/sh",
          bootstrap,
          "-ec",
          "command -v node >/dev/null && command -v git >/dev/null",
        ],
        { stdio: "inherit" },
      );
    } catch (cause) {
      throw new Error(`Native archive bootstrap ${bootstrap} must be available locally with Node.js and Git`, {
        cause,
      });
    }
  }
  mkdirSync(join(builder, "workbench"), { recursive: true });
  copyFileSync(example, join(builder, ".go-version"));
  writeFileSync(join(builder, "go.mod"), "module workbench.example/archive\n\ngo 1.24\n");
  writeFileSync(
    join(builder, "workbench/config.toml"),
    "schema_version=1\n[markdown]\nwrap_width=120\n[compatibility]\nrequired=false\n" + fixtureToolTable,
  );
  writeFileSync(join(builder, "workbench/CHARTER.md"), "# Charter\n\nNative archive qualification.\n");
  writeFileSync(
    join(builder, "workbench/projects.toml"),
    '[[project]]\nid="archive-check"\npath="."\n\n[[language_root]]\npath="."\nlanguage="go"\n',
  );
  writeFileSync(
    join(builder, "workbench/profiles.toml"),
    `schema_version = 1

[targets.host]
platform = "${target}"

[recipes.tools]
owner = "archive-check"
native_profile = "prepared-go"
${linux ? `bootstrap_image = ${JSON.stringify(bootstrap)}\n` : ""}
[profiles.portable-go]
builder = "native"
projects = ["archive-check"]
variants = [{ target = "host", kind = "toolchain", recipe = "tools", formats = ["archive"], compressions = ${JSON.stringify(formats.map(({ compression }) => compression))} }]

[[development.profiles]]
name = "prepared-go"
builder = "native"
workspace = "host"
container_config = "container.json"
[development.profiles.offline]
kind = "toolchain"
inputs = [".go-version"]
`,
  );
  writeFileSync(join(builder, "container.json"), "{}\n");
  const publisher = publisherSigningFixture(builder);
  signing = publisher;
  const receivers = formats.map(({ compression }) => {
    const receiver = join(temporary, `receiver-${compression}`);
    cpSync(builder, receiver, { recursive: true });
    return receiver;
  });
  for (const project of [builder, ...receivers]) {
    execFileSync("git", ["init", "-q"], { cwd: project });
    execFileSync("git", ["config", "core.autocrlf", "false"], { cwd: project });
    execFileSync("git", ["config", "core.longpaths", "true"], { cwd: project });
    execFileSync("git", ["add", "."], { cwd: project });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Archive Test",
        "-c",
        "user.email=archive@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "commit",
        "-qm",
        "Archive qualification inputs",
      ],
      { cwd: project },
    );
    run(project, ["project", "add", project]);
  }
  for (const [index, { compression, suffix, method }] of formats.entries()) {
    const receiver = receivers[index];
    assert(receiver);
    const transfers = join(temporary, `transfers-${compression}`);
    const selection = ["--kind", "toolchain", "--format", "archive", "--compression", compression];
    console.log(`Build and sign the ${compression} Go toolchain archive.`);
    run(builder, ["artifact", "build", "portable-go", ...selection]);
    run(builder, ["artifact", "export", "portable-go", transfers, ...selection, "--sign"], false, publisher.home);
    const [generation] = readdirSync(transfers);
    assert(generation, "Missing exported native archive");
    const archive = join(transfers, generation, `artifact.${suffix}`);
    if (method !== undefined) {
      const observed = execFileSync(
        process.platform === "win32" ? "python" : "python3",
        [
          "-c",
          "import sys,zipfile; print(zipfile.ZipFile(sys.argv[1]).getinfo('workbench-installation.json').compress_type)",
          archive,
        ],
        { encoding: "utf8", timeout: 15_000 },
      );
      assert.equal(Number(observed.trim()), method);
    }
    const imported = JSON.parse(
      run(receiver, ["artifact", "import", "portable-go", archive, ...selection, "--json"], true),
    ) as { generation: string };
    assert.match(imported.generation, /^[a-f0-9]{64}$/);
    const shell = ["shell", "--artifact", "portable-go", "--kind", "toolchain"];
    if (index > 0) shell.push("--generation", imported.generation);
    const output = run(receiver, [...shell, "--", "go", "env", "-json", "GOVERSION", "GOROOT"], true);
    const result = JSON.parse(output.slice(output.indexOf("{"))) as { GOVERSION: string; GOROOT: string };
    assert.equal(result.GOVERSION, `go${version}`);
    const installed = relative(realpathSync.native(`${receiver}-cache`), realpathSync.native(result.GOROOT));
    assert(
      installed && !isAbsolute(installed) && !installed.startsWith(".."),
      "Go was installed in the receiving cache",
    );
    // A fresh shell should reuse the installed tool without replacing its workspace.
    const binary = join(result.GOROOT, "bin", process.platform === "win32" ? "go.exe" : "go");
    const before = statSync(binary, { bigint: true });
    // Failure inside the shell must release the active generation and leave
    // the installed tool usable by the very next invocation.
    assert.throws(
      () => run(receiver, [...shell, "--", "go", "run", "missing-archive-input.go"], true, undefined, true),
      /missing-archive-input\.go/,
    );
    const again = run(receiver, [...shell, "--", "go", "version"], true);
    assert(again.includes(`go${version} `), "Reopened the offline toolchain");
    const after = statSync(binary, { bigint: true });
    assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs]);
    const pin = join(receiver, ".go-version");
    writeFileSync(pin, "1.23.1\n");
    try {
      assert.throws(
        () => run(receiver, [...shell, "--", "go", "version"], true, undefined, true),
        /Build or import the selected archive|does not match the current profile inputs/,
      );
    } finally {
      copyFileSync(example, pin);
    }
    console.log(`Verified signed ${target} ${compression} archive and offline Go activation in a fresh cache.`);
  }
} finally {
  try {
    signing?.finish();
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
