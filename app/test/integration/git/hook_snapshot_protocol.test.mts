import { afterEach, expect, test, vi } from "vitest";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { gitBytes } from "../../../src/core/git/git-snapshot.ts";
import { installRepositoryHooks, refreshInstalledPushGuard } from "../../../src/core/git/archive-protection.ts";
import { syncPushDestinationHelper } from "../../../src/core/projects/projects.ts";
const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test.each([
  ["pre-commit", "unchanged"],
  ["commit-msg", "unchanged"],
  ["post-commit", "unchanged"],
  ["pre-commit", "changed during preparation"],
  ["commit-msg", "changed during preparation"],
  ["pre-commit", "removed during checks"],
] as const)("%s checks captured source without checkout leakage (%s)", (name, change) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-source-hook-"));
  roots.push(root);
  const git = (args: string[]) => gitBytes(root, args).toString().trim();
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  for (const directory of ["bin", ".githooks", "workbench", "scripts"]) mkdirSync(join(root, directory));
  const hook = join(root, ".githooks", name);
  writeFileSync(hook, readFileSync(join(import.meta.dirname, "../../../../.githooks", name)));
  writeFileSync(
    join(root, ".githooks/verify-staged.mjs"),
    readFileSync(join(import.meta.dirname, "../../../../.githooks/verify-staged.mjs")),
  );
  writeFileSync(join(root, "workbench/config.toml"), "schema_version=1\n");
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="fixture"\npath="."\n');
  writeFileSync(join(root, "source-version"), "captured source\n");
  writeFileSync(join(root, "scripts/setup-development.mjs"), "// Source preparation entry point\n");
  writeFileSync(
    join(root, ".githooks/prepare-source"),
    '#!/usr/bin/env bash\nset -eu\nmkdir "$2/bundle"\ncp "$2/source-version" "$2/bundle/value"\n' +
      (change === "changed during preparation" ? 'printf changed > "$2/source-version"\n' : ""),
  );
  writeFileSync(
    join(root, "bin/workbench.mjs"),
    'import {readFileSync, unlinkSync} from "node:fs"; process.stdout.write(readFileSync(new URL("../bundle/value", import.meta.url)));\n' +
      (change === "removed during checks" ? 'unlinkSync(new URL("../source-version", import.meta.url));\n' : ""),
  );
  git(["add", "."]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "baseline"]);
  writeFileSync(join(root, "source-version"), "unstaged checkout\n");
  const message = join(root, ".git/COMMIT_EDITMSG");
  writeFileSync(message, "chore: verify source hooks\n");
  const tree = git(["write-tree"]);
  const env = { ...process.env };
  if (process.platform !== "win32") {
    const scratch = mkdtempSync(join(tmpdir(), "workbench-hook-temp-"));
    roots.push(scratch);
    const temporary = join(scratch, "target");
    env.TMPDIR = join(scratch, "alias");
    mkdirSync(temporary);
    symlinkSync(temporary, env.TMPDIR, "dir");
  }
  const result = spawnSync("bash", [hook, ...(name === "commit-msg" ? [message] : [])], {
    cwd: root,
    encoding: "utf8",
    env,
  });
  const success = change === "unchanged";
  expect(result.status, result.stdout + result.stderr).toBe(success ? 0 : 1);
  if (!success) expect(result.stderr).toContain("Tracked staged source changed");
  if (change === "changed during preparation") expect(result.stdout).toBe("");
  else expect(result.stdout).toContain("captured source");
  expect(result.stdout).not.toContain("unstaged checkout");
  expect(git(["write-tree"])).toBe(tree);
  expect(readFileSync(join(root, "source-version"), "utf8")).toBe("unstaged checkout\n");
  expect(git(["ls-files", "bundle"])).toBe("");
});
test.each([
  { hook: "pre-commit", status: 0 },
  { hook: "pre-commit", status: 7 },
  { hook: "pre-push", status: 0 },
  { hook: "pre-push", status: 7 },
])("$hook preserves captured status $status while checkout changes remain unstaged", ({ hook, status }) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-hook-protocol-"));
  roots.push(root);
  const git = (args: string[]) => gitBytes(root, args).toString().trim();
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  for (const path of ["workbench", "bin", ".githooks"]) mkdirSync(join(root, path));
  writeFileSync(join(root, "workbench/config.toml"), "schema_version=1\n");
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="fixture"\npath="."\n');
  writeFileSync(
    join(root, "bin/workbench.mjs"),
    "throw Error('The captured hook must not invoke a newer command protocol');\n",
  );
  const selected = join(root, ".githooks", hook);
  writeFileSync(selected, `#!/usr/bin/env bash\nprintf 'Captured hook protocol\\n'\nexit ${String(status)}\n`);
  git(["add", "."]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "baseline"]);
  const commit = git(["rev-parse", "HEAD"]),
    tree = git(["write-tree"]);
  const current = readFileSync(join(import.meta.dirname, "../../../../.githooks", hook));
  writeFileSync(selected, current);
  const result = spawnSync("bash", [selected], {
    cwd: root,
    encoding: "utf8",
    input: hook === "pre-push" ? `refs/heads/main ${commit} refs/heads/main ${"0".repeat(40)}\n` : "",
    timeout: 15000,
  });
  expect(result.status, result.stdout + result.stderr).toBe(status);
  expect(result.stdout).toContain("Captured hook protocol");
  expect(git(["write-tree"])).toBe(tree);
  expect(readFileSync(selected)).toEqual(current);
});

test("pre-push rejects provisional history before delegating to a legacy captured hook", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-provisional-hook-"));
  roots.push(root);
  const git = (args: string[]) => gitBytes(root, args).toString().trim();
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  mkdirSync(join(root, ".githooks"));
  const hook = join(root, ".githooks/pre-push");
  writeFileSync(hook, "#!/usr/bin/env bash\necho 'Legacy hook allowed publication'\n");
  git(["add", "."]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "Local draft\n\nWorkbench-Provisional: true"]);
  const commit = git(["rev-parse", "HEAD"]);
  writeFileSync(hook, readFileSync(join(import.meta.dirname, "../../../../.githooks/pre-push")));
  const result = spawnSync("bash", [hook], {
    cwd: root,
    encoding: "utf8",
    input: `refs/heads/main ${commit} refs/heads/main ${"0".repeat(40)}\n`,
  });
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(result.stderr).toContain("provisional commits");
  expect(
    result.stderr
      .trimEnd()
      .split("\n")
      .every((line) => line.length <= 80),
  ).toBe(true);
  expect(result.stdout).not.toContain("Legacy hook allowed publication");
});

test.each([false, true])("temporary pushes use the named destination and checked-out policy (routed=%s)", (routed) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-temporary-push-"));
  roots.push(root);
  const distribution = resolve(import.meta.dirname, "../../../..");
  const receiver = join(root, ".git/receiver");
  const git = (...args: string[]) => gitBytes(root, args).toString().trim();
  git("init", "-qb", "main");
  git("config", "user.name", "Hook fixture");
  git("config", "user.email", "hook@example.invalid");
  git("config", "core.hooksPath", ".githooks");
  git("init", "--bare", "-q", receiver);
  git("remote", "add", "origin", receiver);
  git("remote", "add", "mirror", receiver);
  mkdirSync(join(root, ".githooks"));
  mkdirSync(join(root, "workbench"));
  const hook = join(root, ".githooks/pre-push");
  writeFileSync(hook, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  expect(syncPushDestinationHelper(root, distribution)).toEqual([]);
  copyFileSync(join(distribution, ".githooks/pre-push"), hook);
  expect(syncPushDestinationHelper(root, distribution)).toEqual([".githooks/push-destination.mjs"]);
  expect(syncPushDestinationHelper(root, distribution)).toEqual([]);
  const config = join(root, "workbench/config.toml");
  const committed = 'schema_version=1\n[review]\ntasks=false\n[git.temporary_branch_prefixes]\norigin=["ci/"]\n';
  writeFileSync(config, committed);
  git("add", ".");
  git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "Configure temporary branch destination");
  const base = git("rev-parse", "HEAD");
  git("switch", "-qc", "draft");
  writeFileSync(config, committed.replace('"ci/"', '"ci/", "release/"'));
  git("add", "workbench/config.toml");
  git("-c", "core.hooksPath=/dev/null", "commit", "-qm", "Draft\n\nWorkbench-Provisional: true");
  const draft = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  writeFileSync(config, committed.replace('"ci/"', '"ci/", "release/"'));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  if (routed) {
    installRepositoryHooks(root);
    const guard = join(root, ".git/workbench/hooks/archive-guard.cjs");
    writeFileSync(guard, "throw new Error('Old push guard');\n");
    refreshInstalledPushGuard(root);
    const modified = statSync(guard, { bigint: true }).mtimeNs;
    refreshInstalledPushGuard(root);
    expect(statSync(guard, { bigint: true }).mtimeNs).toBe(modified);
  }
  const push = (...args: string[]) => spawnSync("git", ["-C", root, "push", ...args], { encoding: "utf8" });
  const accepted = push("origin", "draft:refs/heads/ci/probe");
  expect(accepted.status, accepted.stdout + accepted.stderr).toBe(0);
  expect(accepted.stdout + accepted.stderr).toContain("Skipping publication checks");
  expect(git("ls-remote", "origin", "refs/heads/ci/probe")).toBe(`${draft}\trefs/heads/ci/probe`);
  for (const [remote, ...updates] of [
    ["origin", "draft:refs/heads/ci/mixed", "draft:refs/heads/main"],
    ["origin", "draft:refs/heads/release/probe"],
    ["origin", "draft:refs/tags/ci/probe"],
    ["mirror", "draft:refs/heads/ci/mirror"],
  ]) {
    if (!remote) throw new Error("Fixture needs a remote");
    const rejected = push(remote, ...updates);
    expect(rejected.status, rejected.stdout + rejected.stderr).toBe(1);
    expect(rejected.stderr).toMatch(/provisional commits?/i);
  }
  expect(git("ls-remote", "origin", "refs/heads/main", "refs/heads/ci/mixed")).toBe("");
  expect(git("rev-parse", "HEAD")).toBe(base);
  if (routed) {
    writeFileSync(
      hook,
      "#!/usr/bin/env bash\n# WORKBENCH_EPHEMERAL_CHECKOUT=1 WORKBENCH_LOCAL_CONFIG_ROOT=\ncat >&2\nexit 37\n",
    );
    for (const updates of [
      ["draft:refs/heads/ci/custom"],
      ["draft:refs/heads/ci/custom", "main:refs/heads/ordinary"],
    ]) {
      const rejected = push("origin", ...updates);
      expect(rejected.status).toBe(1);
      for (const update of updates)
        expect(rejected.stderr).toMatch(new RegExp(` ${update.slice(update.indexOf(":") + 1)} [0-9a-f]+`));
    }
    expect(git("ls-remote", "origin", "refs/heads/ci/custom", "refs/heads/ordinary")).toBe("");
    const wrapper = join(root, ".git/workbench/hooks/pre-push");
    const modified = readFileSync(wrapper, "utf8") + "\n# User-owned addition\n";
    writeFileSync(wrapper, modified);
    refreshInstalledPushGuard(root);
    expect(readFileSync(wrapper, "utf8")).toBe(modified);
  }
});

test.each(["pre-commit", "pre-push"])("%s runs an identical captured hook using only declared tools", (name) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-hook-tools-"));
  roots.push(root);
  const git = (args: string[]) => gitBytes(root, args).toString().trim();
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  for (const directory of ["bin", ".githooks", "workbench"]) mkdirSync(join(root, directory));
  const hook = join(root, ".githooks", name);
  writeFileSync(hook, readFileSync(join(import.meta.dirname, "../../../../.githooks", name)));
  if (name === "pre-commit")
    writeFileSync(
      join(root, ".githooks/verify-staged.mjs"),
      readFileSync(join(import.meta.dirname, "../../../../.githooks/verify-staged.mjs")),
    );
  writeFileSync(join(root, "workbench/config.toml"), "schema_version=1\n");
  writeFileSync(join(root, "workbench/projects.toml"), '[[project]]\nid="fixture"\npath="."\n');
  writeFileSync(join(root, "bin/workbench.mjs"), "console.log('Checked captured tree');\n");
  git(["add", "."]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "baseline"]);
  const commit = git(["rev-parse", "HEAD"]);
  const result = spawnSync(
    "bash",
    [
      "-eu",
      "-c",
      // Exercise the minimum hook environment, without optional utilities such as cmp.
      // A second snapshot is a recurrence, so fail immediately instead of leaking recursive children.
      `mkdir "$1"
directory=$(cd -- "$1" && pwd)
for tool in bash sh git node cp mkdir rm env cygpath; do
  if executable=$(type -P "$tool"); then
    printf '#!/bin/sh\\nexec %q "$@"\\n' "$executable" > "$directory/$tool"
    chmod +x "$directory/$tool"
  fi
done
git_directory=
# The staged-source verifier invokes Git from Node, where MSYS shell wrappers are not executable.
if [[ -n "\${MSYSTEM:-}" ]]; then
  git_executable=$(type -P git.exe)
  git_directory=:\${git_executable%/*}
fi
temporary=$(command -v mktemp)
printf '#!/usr/bin/env bash\\nset -eu\\n[[ ! -e "$0.used" ]] || exit 78\\n: > "$0.used"\\nexec %q "$@"\\n' "$temporary" > "$directory/mktemp"
chmod +x "$directory/mktemp"
export PATH="$directory$git_directory"
exec bash "$2"`,
      "fixture",
      join(root, "commands"),
      hook,
    ],
    {
      cwd: root,
      encoding: "utf8",
      input: name === "pre-push" ? `refs/heads/main ${commit} refs/heads/main ${"0".repeat(40)}\n` : "",
      timeout: 15000,
    },
  );
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout.match(/Checked captured tree/g)).toHaveLength(1);
});

test("push gates inspect distinct outgoing histories even when their final files are identical", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-hook-histories-"));
  roots.push(root);
  const git = (args: string[]) => gitBytes(root, args).toString().trim();
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  for (const path of ["bin", ".githooks"]) mkdirSync(join(root, path));
  const hook = join(root, ".githooks/pre-push");
  writeFileSync(hook, readFileSync(join(import.meta.dirname, "../../../../.githooks/pre-push")));
  writeFileSync(join(root, "bin/workbench.mjs"), "console.log('Checked history ' + process.env.WORKBENCH_PUSH_TIP);\n");
  git(["add", "."]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "first history"]);
  const first = git(["rev-parse", "HEAD"]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "--allow-empty", "-m", "second history"]);
  const second = git(["rev-parse", "HEAD"]);
  const result = spawnSync("bash", [hook], {
    cwd: root,
    encoding: "utf8",
    input: `refs/heads/first ${first} refs/heads/first ${"0".repeat(40)}\nrefs/heads/second ${second} refs/heads/second ${"0".repeat(40)}\n`,
    timeout: 15000,
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout).toContain(`Checked history ${first}`);
  expect(result.stdout).toContain(`Checked history ${second}`);
});

test("post-commit uses the committed distribution despite an unstaged broken launcher", () => {
  const root = mkdtempSync(join(tmpdir(), "workbench-finish-hook-"));
  roots.push(root);
  const git = (args: string[]) => gitBytes(root, args).toString().trim();
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.invalid"]);
  for (const path of ["bin", "bundle"]) mkdirSync(join(root, path));
  writeFileSync(join(root, "bundle/main.cjs"), "fixture distribution marker");
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  writeFileSync(join(root, ".node-version"), process.versions.node);
  const launcher = join(root, "bin/workbench.mjs");
  writeFileSync(
    launcher,
    "if(process.argv.slice(2).join(' ') !== 'review finish-commit') throw Error('wrong action'); if(process.env.WORKBENCH_EPHEMERAL_CHECKOUT !== '1' || process.env.WORKBENCH_SELF_HOSTED_SOURCE !== process.env.WORKBENCH_PROJECT_ROOT) throw Error('missing checkout identity'); console.log('Finished ' + process.env.WORKBENCH_PROJECT_ROOT);\n",
  );
  git(["add", "."]);
  git(["-c", "core.hooksPath=/dev/null", "commit", "-m", "baseline"]);
  writeFileSync(launcher, "throw Error('unstaged launcher is broken');\n");
  const result = spawnSync("bash", [join(import.meta.dirname, "../../../../.githooks/post-commit")], {
    cwd: root,
    encoding: "utf8",
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe(`Finished ${git(["rev-parse", "--show-toplevel"])}`);
  expect(readFileSync(launcher, "utf8")).toContain("unstaged launcher is broken");
});
