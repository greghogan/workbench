import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { validateCabalPlan } from "../../../../app/src/core/toolchains/cabal-plan.mts";
import {
  cabalMetadataLimit,
  hackageArchiveLimit,
  hackageArchives,
  parseHackageLock,
  validateCabalProject,
} from "../../../../app/src/core/toolchains/hackage-lock.mts";

const [output, inputs, ghc, cabal] = process.argv.slice(2);
if (!output || !inputs || !ghc || !cabal || ![output, inputs, ghc, cabal].every(isAbsolute))
  throw new Error("The managed Haskell builder must supply absolute output, input, GHC, and Cabal paths");

const directory = process.cwd();
if (existsSync("cabal.project.local"))
  throw new Error("Cabal project overrides are active. Use the tracked project and freeze files through Workbench.");

function metadata(file: string) {
  const info = statSync(file);
  if (!info.isFile() || info.size > cabalMetadataLimit) throw new Error(`Invalid Cabal metadata: ${file}`);
  return readFileSync(file, "utf8");
}

const lock = parseHackageLock(metadata("hackage-lock.json"));
validateCabalProject(metadata("cabal.project.freeze"), metadata("cabal.project"), lock);
const scratch = mkdtempSync(join(tmpdir(), "workbench-haskell-release-"));
try {
  const repository = join(scratch, "repository");
  mkdirSync(repository);
  for (const archive of lock.packages.flatMap(hackageArchives)) {
    const source = join(inputs, "hackage", archive.file);
    const info = statSync(source, { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > hackageArchiveLimit)
      throw new Error(`Missing or invalid managed Hackage input: ${archive.file}`);
    const recipient = join(repository, archive.file);
    copyFileSync(source, recipient);
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(recipient)) hash.update(chunk as Buffer);
    if (hash.digest("hex") !== archive.sha256)
      throw new Error(`Managed Hackage input does not match the lock: ${archive.file}`);
  }

  const config = join(scratch, "cabal.config");
  writeFileSync(
    config,
    [
      "repository workbench-hackage",
      "  url: file+noindex:repository",
      `remote-repo-cache: ${join(scratch, "packages")}`,
      `store-dir: ${join(scratch, "store")}`,
      "write-ghc-environment-files: never",
      "",
    ].join("\n"),
  );
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(?:CABAL(?:_|$)|GHC(?:_|$))/i.test(name)),
  );
  const env = { ...inherited, CABAL_DIR: join(scratch, "cabal"), CABAL_CONFIG: config, GHC_ENVIRONMENT: "-" };
  const build = join(scratch, "build");
  const args = [
    `--project-dir=${directory}`,
    `--builddir=${build}`,
    `--with-compiler=${ghc}`,
    `--with-hc-pkg=${join(dirname(ghc), "ghc-pkg")}`,
    "--enable-tests",
  ];
  const run = (command: string[]) => execFileSync(cabal, command, { cwd: scratch, env, stdio: "inherit" });

  // Updating this repository indexes the verified files already present in the scratch directory.
  run(["update"]);
  run(["build", "all", "--dry-run", ...args]);
  const plan = join(build, "cache", "plan.json");
  validateCabalPlan(metadata(plan), directory, lock, "repository");

  run(["build", "exe:workbench-count", ...args]);
  const executable = validateCabalPlan(metadata(plan), directory, lock, "repository").find(
    ({ name }) => name === "workbench-count",
  )?.file;
  if (!executable) throw new Error("The Cabal release plan has no workbench-count executable");
  const file = realpathSync(executable);
  const location = relative(realpathSync(build), file);
  if (isAbsolute(location) || /^\.\.(?:\/|$)/.test(location))
    throw new Error("The Cabal release executable escapes the build directory");
  const bin = join(output, "bin");
  const licenses = join(output, "share", "licenses", "workbench-count");
  mkdirSync(bin, { recursive: true, mode: 0o755 });
  mkdirSync(licenses, { recursive: true, mode: 0o755 });
  copyFileSync(file, join(bin, "workbench-count"));
  chmodSync(join(bin, "workbench-count"), 0o755);
  for (const name of ["LICENSE", "SPLIT-LICENSE"]) {
    const target = join(licenses, name);
    copyFileSync(resolve(directory, name), target);
    chmodSync(target, 0o644);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
