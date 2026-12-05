import { runCheckEntry } from "../app/src/core/diagnostics/check-entry.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";

const role = process.argv[2];
const managed = !!process.env.WORKBENCH_CHECK_INPUTS;
const scoped = process.env.WORKBENCH_CHECK_SCOPED === "1";
function run(args: string[], capture = false, env = process.env) {
  const child = spawnSync("uv", args, {
    env,
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8",
  });
  if (child.error) throw new Error("Could not start uv", { cause: child.error });
  if (child.status !== 0)
    throw new Error(
      `uv ${args[0] ?? "command"} failed (status=${String(child.status)}, signal=${String(child.signal)})`,
    );
  return child.stdout;
}
/** Editable setuptools writes into src; a captured source view uses locked dependencies and PYTHONPATH. */
function prepareScopedDependencies() {
  const prepared = process.env.WORKBENCH_SCOPED_PYTHON_ENV;
  const receipt = prepared ? join(prepared, ".workbench-ready") : undefined;
  if (receipt && existsSync(receipt)) return;
  run(["sync", "--locked", "--no-install-project"]);
  if (receipt) writeFileSync(receipt, "");
}

await runCheckEntry("Python " + String(role), () => {
  if (role === "setup") {
    if (scoped) prepareScopedDependencies();
    else if (!managed) run(["sync", "--locked"]);
    else {
      // uv exports the committed graph and owns wheel selection, hash checks, extraction, and editable builds.
      // A locked sync uses registry URLs even with --find-links; the pip interface consumes the same hashes locally.
      const environment = resolve(process.env.UV_PROJECT_ENVIRONMENT ?? ".venv");
      if (!existsSync(join(environment, "pyvenv.cfg")))
        run(["venv", "--python", process.env.UV_PYTHON ?? "python3", environment]);
      const python = join(environment, "bin/python");
      const builds = resolve(process.env.WORKBENCH_BUILD_DIR ?? "build");
      mkdirSync(builds, { recursive: true });
      const requirements = join(builds, "managed-requirements.txt");
      writeFileSync(
        requirements,
        run(["export", "--locked", "--all-groups", "--no-emit-project", "--format", "requirements-txt"], true),
      );
      run([
        "pip",
        "sync",
        "--python",
        python,
        "--require-hashes",
        "--no-index",
        "--find-links",
        required(process.env.UV_FIND_LINKS, "Missing managed wheel directory"),
        requirements,
      ]);
      run([
        "pip",
        "install",
        "--python",
        python,
        "--no-deps",
        "--no-index",
        "--find-links",
        required(process.env.UV_FIND_LINKS, "Missing managed wheel directory"),
        "--editable",
        ".",
      ]);
    }
  } else {
    const commands: Record<string, string[]> = {
      format: ["ruff", "format", "--check", "."],
      "format-write": ["ruff", "format", "."],
      lint: ["ruff", "check", "."],
      type: ["mypy", "src", "tests"],
      test: ["pytest", "--durations=10", "--durations-min=2"],
      coverage: [
        "pytest",
        "--cov",
        "--cov-report=term-missing",
        "--cov-report=json:" + join(process.env.WORKBENCH_COVERAGE_DIR ?? "coverage", "report.json"),
      ],
    };
    const command = commands[role ?? ""];
    if (!command) throw new Error(`Unknown Python check role: ${String(role)}`);
    if (scoped) {
      prepareScopedDependencies();
      const PYTHONPATH = [resolve("src"), process.env.PYTHONPATH].filter(Boolean).join(delimiter);
      run(["run", "--no-sync", ...command], false, { ...process.env, PYTHONPATH });
    } else run(["run", "--locked", ...command]);
  }
});
