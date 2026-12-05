// Generated from python-checks.mts; edit the TypeScript source.
import { runCheckEntry } from "../app/src/core/diagnostics/check-entry.mjs";
import { required } from "../app/src/core/runtime/values.mjs";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
const role = process.argv[2];
const managed = !!process.env.WORKBENCH_CHECK_INPUTS;
const scoped = process.env.WORKBENCH_CHECK_SCOPED === "1";
function run(args, capture = false, env = process.env) {
  const child = spawnSync("uv", args, {
    env,
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    encoding: "utf8"
  });
  if (child.error) throw new Error("Could not start uv", { cause: child.error });
  if (child.status !== 0)
    throw new Error(
      `uv ${args[0] ?? "command"} failed (status=${String(child.status)}, signal=${String(child.signal)})`
    );
  return child.stdout;
}
function prepareScopedDependencies() {
  const prepared = process.env.WORKBENCH_SCOPED_PYTHON_ENV;
  const receipt = prepared ? join(prepared, ".workbench-ready") : void 0;
  if (receipt && existsSync(receipt)) return;
  run(["sync", "--locked", "--no-install-project"]);
  if (receipt) writeFileSync(receipt, "");
}
await runCheckEntry("Python " + String(role), () => {
  if (role === "setup") {
    if (scoped) prepareScopedDependencies();
    else if (!managed) run(["sync", "--locked"]);
    else {
      const environment = resolve(process.env.UV_PROJECT_ENVIRONMENT ?? ".venv");
      if (!existsSync(join(environment, "pyvenv.cfg")))
        run(["venv", "--python", process.env.UV_PYTHON ?? "python3", environment]);
      const python = join(environment, "bin/python");
      const builds = resolve(process.env.WORKBENCH_BUILD_DIR ?? "build");
      mkdirSync(builds, { recursive: true });
      const requirements = join(builds, "managed-requirements.txt");
      writeFileSync(
        requirements,
        run(["export", "--locked", "--all-groups", "--no-emit-project", "--format", "requirements-txt"], true)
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
        requirements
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
        "."
      ]);
    }
  } else {
    const commands = {
      format: ["ruff", "format", "--check", "."],
      "format-write": ["ruff", "format", "."],
      lint: ["ruff", "check", "."],
      type: ["mypy", "src", "tests"],
      test: ["pytest", "--durations=10", "--durations-min=2"],
      coverage: [
        "pytest",
        "--cov",
        "--cov-report=term-missing",
        "--cov-report=json:" + join(process.env.WORKBENCH_COVERAGE_DIR ?? "coverage", "report.json")
      ]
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInB5dGhvbi1jaGVja3MubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHJ1bkNoZWNrRW50cnkgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2RpYWdub3N0aWNzL2NoZWNrLWVudHJ5Lm1qc1wiO1xuaW1wb3J0IHsgcmVxdWlyZWQgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgc3Bhd25TeW5jIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHsgZXhpc3RzU3luYywgbWtkaXJTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGRlbGltaXRlciwgam9pbiwgcmVzb2x2ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcblxuY29uc3Qgcm9sZSA9IHByb2Nlc3MuYXJndlsyXTtcbmNvbnN0IG1hbmFnZWQgPSAhIXByb2Nlc3MuZW52LldPUktCRU5DSF9DSEVDS19JTlBVVFM7XG5jb25zdCBzY29wZWQgPSBwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ0hFQ0tfU0NPUEVEID09PSBcIjFcIjtcbmZ1bmN0aW9uIHJ1bihhcmdzOiBzdHJpbmdbXSwgY2FwdHVyZSA9IGZhbHNlLCBlbnYgPSBwcm9jZXNzLmVudikge1xuICBjb25zdCBjaGlsZCA9IHNwYXduU3luYyhcInV2XCIsIGFyZ3MsIHtcbiAgICBlbnYsXG4gICAgc3RkaW86IGNhcHR1cmUgPyBbXCJpZ25vcmVcIiwgXCJwaXBlXCIsIFwiaW5oZXJpdFwiXSA6IFwiaW5oZXJpdFwiLFxuICAgIGVuY29kaW5nOiBcInV0ZjhcIixcbiAgfSk7XG4gIGlmIChjaGlsZC5lcnJvcikgdGhyb3cgbmV3IEVycm9yKFwiQ291bGQgbm90IHN0YXJ0IHV2XCIsIHsgY2F1c2U6IGNoaWxkLmVycm9yIH0pO1xuICBpZiAoY2hpbGQuc3RhdHVzICE9PSAwKVxuICAgIHRocm93IG5ldyBFcnJvcihcbiAgICAgIGB1diAke2FyZ3NbMF0gPz8gXCJjb21tYW5kXCJ9IGZhaWxlZCAoc3RhdHVzPSR7U3RyaW5nKGNoaWxkLnN0YXR1cyl9LCBzaWduYWw9JHtTdHJpbmcoY2hpbGQuc2lnbmFsKX0pYCxcbiAgICApO1xuICByZXR1cm4gY2hpbGQuc3Rkb3V0O1xufVxuLyoqIEVkaXRhYmxlIHNldHVwdG9vbHMgd3JpdGVzIGludG8gc3JjOyBhIGNhcHR1cmVkIHNvdXJjZSB2aWV3IHVzZXMgbG9ja2VkIGRlcGVuZGVuY2llcyBhbmQgUFlUSE9OUEFUSC4gKi9cbmZ1bmN0aW9uIHByZXBhcmVTY29wZWREZXBlbmRlbmNpZXMoKSB7XG4gIGNvbnN0IHByZXBhcmVkID0gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1NDT1BFRF9QWVRIT05fRU5WO1xuICBjb25zdCByZWNlaXB0ID0gcHJlcGFyZWQgPyBqb2luKHByZXBhcmVkLCBcIi53b3JrYmVuY2gtcmVhZHlcIikgOiB1bmRlZmluZWQ7XG4gIGlmIChyZWNlaXB0ICYmIGV4aXN0c1N5bmMocmVjZWlwdCkpIHJldHVybjtcbiAgcnVuKFtcInN5bmNcIiwgXCItLWxvY2tlZFwiLCBcIi0tbm8taW5zdGFsbC1wcm9qZWN0XCJdKTtcbiAgaWYgKHJlY2VpcHQpIHdyaXRlRmlsZVN5bmMocmVjZWlwdCwgXCJcIik7XG59XG5cbmF3YWl0IHJ1bkNoZWNrRW50cnkoXCJQeXRob24gXCIgKyBTdHJpbmcocm9sZSksICgpID0+IHtcbiAgaWYgKHJvbGUgPT09IFwic2V0dXBcIikge1xuICAgIGlmIChzY29wZWQpIHByZXBhcmVTY29wZWREZXBlbmRlbmNpZXMoKTtcbiAgICBlbHNlIGlmICghbWFuYWdlZCkgcnVuKFtcInN5bmNcIiwgXCItLWxvY2tlZFwiXSk7XG4gICAgZWxzZSB7XG4gICAgICAvLyB1diBleHBvcnRzIHRoZSBjb21taXR0ZWQgZ3JhcGggYW5kIG93bnMgd2hlZWwgc2VsZWN0aW9uLCBoYXNoIGNoZWNrcywgZXh0cmFjdGlvbiwgYW5kIGVkaXRhYmxlIGJ1aWxkcy5cbiAgICAgIC8vIEEgbG9ja2VkIHN5bmMgdXNlcyByZWdpc3RyeSBVUkxzIGV2ZW4gd2l0aCAtLWZpbmQtbGlua3M7IHRoZSBwaXAgaW50ZXJmYWNlIGNvbnN1bWVzIHRoZSBzYW1lIGhhc2hlcyBsb2NhbGx5LlxuICAgICAgY29uc3QgZW52aXJvbm1lbnQgPSByZXNvbHZlKHByb2Nlc3MuZW52LlVWX1BST0pFQ1RfRU5WSVJPTk1FTlQgPz8gXCIudmVudlwiKTtcbiAgICAgIGlmICghZXhpc3RzU3luYyhqb2luKGVudmlyb25tZW50LCBcInB5dmVudi5jZmdcIikpKVxuICAgICAgICBydW4oW1widmVudlwiLCBcIi0tcHl0aG9uXCIsIHByb2Nlc3MuZW52LlVWX1BZVEhPTiA/PyBcInB5dGhvbjNcIiwgZW52aXJvbm1lbnRdKTtcbiAgICAgIGNvbnN0IHB5dGhvbiA9IGpvaW4oZW52aXJvbm1lbnQsIFwiYmluL3B5dGhvblwiKTtcbiAgICAgIGNvbnN0IGJ1aWxkcyA9IHJlc29sdmUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX0JVSUxEX0RJUiA/PyBcImJ1aWxkXCIpO1xuICAgICAgbWtkaXJTeW5jKGJ1aWxkcywgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgICBjb25zdCByZXF1aXJlbWVudHMgPSBqb2luKGJ1aWxkcywgXCJtYW5hZ2VkLXJlcXVpcmVtZW50cy50eHRcIik7XG4gICAgICB3cml0ZUZpbGVTeW5jKFxuICAgICAgICByZXF1aXJlbWVudHMsXG4gICAgICAgIHJ1bihbXCJleHBvcnRcIiwgXCItLWxvY2tlZFwiLCBcIi0tYWxsLWdyb3Vwc1wiLCBcIi0tbm8tZW1pdC1wcm9qZWN0XCIsIFwiLS1mb3JtYXRcIiwgXCJyZXF1aXJlbWVudHMtdHh0XCJdLCB0cnVlKSxcbiAgICAgICk7XG4gICAgICBydW4oW1xuICAgICAgICBcInBpcFwiLFxuICAgICAgICBcInN5bmNcIixcbiAgICAgICAgXCItLXB5dGhvblwiLFxuICAgICAgICBweXRob24sXG4gICAgICAgIFwiLS1yZXF1aXJlLWhhc2hlc1wiLFxuICAgICAgICBcIi0tbm8taW5kZXhcIixcbiAgICAgICAgXCItLWZpbmQtbGlua3NcIixcbiAgICAgICAgcmVxdWlyZWQocHJvY2Vzcy5lbnYuVVZfRklORF9MSU5LUywgXCJNaXNzaW5nIG1hbmFnZWQgd2hlZWwgZGlyZWN0b3J5XCIpLFxuICAgICAgICByZXF1aXJlbWVudHMsXG4gICAgICBdKTtcbiAgICAgIHJ1bihbXG4gICAgICAgIFwicGlwXCIsXG4gICAgICAgIFwiaW5zdGFsbFwiLFxuICAgICAgICBcIi0tcHl0aG9uXCIsXG4gICAgICAgIHB5dGhvbixcbiAgICAgICAgXCItLW5vLWRlcHNcIixcbiAgICAgICAgXCItLW5vLWluZGV4XCIsXG4gICAgICAgIFwiLS1maW5kLWxpbmtzXCIsXG4gICAgICAgIHJlcXVpcmVkKHByb2Nlc3MuZW52LlVWX0ZJTkRfTElOS1MsIFwiTWlzc2luZyBtYW5hZ2VkIHdoZWVsIGRpcmVjdG9yeVwiKSxcbiAgICAgICAgXCItLWVkaXRhYmxlXCIsXG4gICAgICAgIFwiLlwiLFxuICAgICAgXSk7XG4gICAgfVxuICB9IGVsc2Uge1xuICAgIGNvbnN0IGNvbW1hbmRzOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmdbXT4gPSB7XG4gICAgICBmb3JtYXQ6IFtcInJ1ZmZcIiwgXCJmb3JtYXRcIiwgXCItLWNoZWNrXCIsIFwiLlwiXSxcbiAgICAgIFwiZm9ybWF0LXdyaXRlXCI6IFtcInJ1ZmZcIiwgXCJmb3JtYXRcIiwgXCIuXCJdLFxuICAgICAgbGludDogW1wicnVmZlwiLCBcImNoZWNrXCIsIFwiLlwiXSxcbiAgICAgIHR5cGU6IFtcIm15cHlcIiwgXCJzcmNcIiwgXCJ0ZXN0c1wiXSxcbiAgICAgIHRlc3Q6IFtcInB5dGVzdFwiLCBcIi0tZHVyYXRpb25zPTEwXCIsIFwiLS1kdXJhdGlvbnMtbWluPTJcIl0sXG4gICAgICBjb3ZlcmFnZTogW1xuICAgICAgICBcInB5dGVzdFwiLFxuICAgICAgICBcIi0tY292XCIsXG4gICAgICAgIFwiLS1jb3YtcmVwb3J0PXRlcm0tbWlzc2luZ1wiLFxuICAgICAgICBcIi0tY292LXJlcG9ydD1qc29uOlwiICsgam9pbihwcm9jZXNzLmVudi5XT1JLQkVOQ0hfQ09WRVJBR0VfRElSID8/IFwiY292ZXJhZ2VcIiwgXCJyZXBvcnQuanNvblwiKSxcbiAgICAgIF0sXG4gICAgfTtcbiAgICBjb25zdCBjb21tYW5kID0gY29tbWFuZHNbcm9sZSA/PyBcIlwiXTtcbiAgICBpZiAoIWNvbW1hbmQpIHRocm93IG5ldyBFcnJvcihgVW5rbm93biBQeXRob24gY2hlY2sgcm9sZTogJHtTdHJpbmcocm9sZSl9YCk7XG4gICAgaWYgKHNjb3BlZCkge1xuICAgICAgcHJlcGFyZVNjb3BlZERlcGVuZGVuY2llcygpO1xuICAgICAgY29uc3QgUFlUSE9OUEFUSCA9IFtyZXNvbHZlKFwic3JjXCIpLCBwcm9jZXNzLmVudi5QWVRIT05QQVRIXS5maWx0ZXIoQm9vbGVhbikuam9pbihkZWxpbWl0ZXIpO1xuICAgICAgcnVuKFtcInJ1blwiLCBcIi0tbm8tc3luY1wiLCAuLi5jb21tYW5kXSwgZmFsc2UsIHsgLi4ucHJvY2Vzcy5lbnYsIFBZVEhPTlBBVEggfSk7XG4gICAgfSBlbHNlIHJ1bihbXCJydW5cIiwgXCItLWxvY2tlZFwiLCAuLi5jb21tYW5kXSk7XG4gIH1cbn0pO1xuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxxQkFBcUI7QUFDOUIsU0FBUyxnQkFBZ0I7QUFDekIsU0FBUyxpQkFBaUI7QUFDMUIsU0FBUyxZQUFZLFdBQVcscUJBQXFCO0FBQ3JELFNBQVMsV0FBVyxNQUFNLGVBQWU7QUFFekMsTUFBTSxPQUFPLFFBQVEsS0FBSyxDQUFDO0FBQzNCLE1BQU0sVUFBVSxDQUFDLENBQUMsUUFBUSxJQUFJO0FBQzlCLE1BQU0sU0FBUyxRQUFRLElBQUksMkJBQTJCO0FBQ3RELFNBQVMsSUFBSSxNQUFnQixVQUFVLE9BQU8sTUFBTSxRQUFRLEtBQUs7QUFDL0QsUUFBTSxRQUFRLFVBQVUsTUFBTSxNQUFNO0FBQUEsSUFDbEM7QUFBQSxJQUNBLE9BQU8sVUFBVSxDQUFDLFVBQVUsUUFBUSxTQUFTLElBQUk7QUFBQSxJQUNqRCxVQUFVO0FBQUEsRUFDWixDQUFDO0FBQ0QsTUFBSSxNQUFNLE1BQU8sT0FBTSxJQUFJLE1BQU0sc0JBQXNCLEVBQUUsT0FBTyxNQUFNLE1BQU0sQ0FBQztBQUM3RSxNQUFJLE1BQU0sV0FBVztBQUNuQixVQUFNLElBQUk7QUFBQSxNQUNSLE1BQU0sS0FBSyxDQUFDLEtBQUssU0FBUyxtQkFBbUIsT0FBTyxNQUFNLE1BQU0sQ0FBQyxZQUFZLE9BQU8sTUFBTSxNQUFNLENBQUM7QUFBQSxJQUNuRztBQUNGLFNBQU8sTUFBTTtBQUNmO0FBRUEsU0FBUyw0QkFBNEI7QUFDbkMsUUFBTSxXQUFXLFFBQVEsSUFBSTtBQUM3QixRQUFNLFVBQVUsV0FBVyxLQUFLLFVBQVUsa0JBQWtCLElBQUk7QUFDaEUsTUFBSSxXQUFXLFdBQVcsT0FBTyxFQUFHO0FBQ3BDLE1BQUksQ0FBQyxRQUFRLFlBQVksc0JBQXNCLENBQUM7QUFDaEQsTUFBSSxRQUFTLGVBQWMsU0FBUyxFQUFFO0FBQ3hDO0FBRUEsTUFBTSxjQUFjLFlBQVksT0FBTyxJQUFJLEdBQUcsTUFBTTtBQUNsRCxNQUFJLFNBQVMsU0FBUztBQUNwQixRQUFJLE9BQVEsMkJBQTBCO0FBQUEsYUFDN0IsQ0FBQyxRQUFTLEtBQUksQ0FBQyxRQUFRLFVBQVUsQ0FBQztBQUFBLFNBQ3RDO0FBR0gsWUFBTSxjQUFjLFFBQVEsUUFBUSxJQUFJLDBCQUEwQixPQUFPO0FBQ3pFLFVBQUksQ0FBQyxXQUFXLEtBQUssYUFBYSxZQUFZLENBQUM7QUFDN0MsWUFBSSxDQUFDLFFBQVEsWUFBWSxRQUFRLElBQUksYUFBYSxXQUFXLFdBQVcsQ0FBQztBQUMzRSxZQUFNLFNBQVMsS0FBSyxhQUFhLFlBQVk7QUFDN0MsWUFBTSxTQUFTLFFBQVEsUUFBUSxJQUFJLHVCQUF1QixPQUFPO0FBQ2pFLGdCQUFVLFFBQVEsRUFBRSxXQUFXLEtBQUssQ0FBQztBQUNyQyxZQUFNLGVBQWUsS0FBSyxRQUFRLDBCQUEwQjtBQUM1RDtBQUFBLFFBQ0U7QUFBQSxRQUNBLElBQUksQ0FBQyxVQUFVLFlBQVksZ0JBQWdCLHFCQUFxQixZQUFZLGtCQUFrQixHQUFHLElBQUk7QUFBQSxNQUN2RztBQUNBLFVBQUk7QUFBQSxRQUNGO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsUUFDQSxTQUFTLFFBQVEsSUFBSSxlQUFlLGlDQUFpQztBQUFBLFFBQ3JFO0FBQUEsTUFDRixDQUFDO0FBQ0QsVUFBSTtBQUFBLFFBQ0Y7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBLFNBQVMsUUFBUSxJQUFJLGVBQWUsaUNBQWlDO0FBQUEsUUFDckU7QUFBQSxRQUNBO0FBQUEsTUFDRixDQUFDO0FBQUEsSUFDSDtBQUFBLEVBQ0YsT0FBTztBQUNMLFVBQU0sV0FBcUM7QUFBQSxNQUN6QyxRQUFRLENBQUMsUUFBUSxVQUFVLFdBQVcsR0FBRztBQUFBLE1BQ3pDLGdCQUFnQixDQUFDLFFBQVEsVUFBVSxHQUFHO0FBQUEsTUFDdEMsTUFBTSxDQUFDLFFBQVEsU0FBUyxHQUFHO0FBQUEsTUFDM0IsTUFBTSxDQUFDLFFBQVEsT0FBTyxPQUFPO0FBQUEsTUFDN0IsTUFBTSxDQUFDLFVBQVUsa0JBQWtCLG1CQUFtQjtBQUFBLE1BQ3RELFVBQVU7QUFBQSxRQUNSO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBLHVCQUF1QixLQUFLLFFBQVEsSUFBSSwwQkFBMEIsWUFBWSxhQUFhO0FBQUEsTUFDN0Y7QUFBQSxJQUNGO0FBQ0EsVUFBTSxVQUFVLFNBQVMsUUFBUSxFQUFFO0FBQ25DLFFBQUksQ0FBQyxRQUFTLE9BQU0sSUFBSSxNQUFNLDhCQUE4QixPQUFPLElBQUksQ0FBQyxFQUFFO0FBQzFFLFFBQUksUUFBUTtBQUNWLGdDQUEwQjtBQUMxQixZQUFNLGFBQWEsQ0FBQyxRQUFRLEtBQUssR0FBRyxRQUFRLElBQUksVUFBVSxFQUFFLE9BQU8sT0FBTyxFQUFFLEtBQUssU0FBUztBQUMxRixVQUFJLENBQUMsT0FBTyxhQUFhLEdBQUcsT0FBTyxHQUFHLE9BQU8sRUFBRSxHQUFHLFFBQVEsS0FBSyxXQUFXLENBQUM7QUFBQSxJQUM3RSxNQUFPLEtBQUksQ0FBQyxPQUFPLFlBQVksR0FBRyxPQUFPLENBQUM7QUFBQSxFQUM1QztBQUNGLENBQUM7IiwibmFtZXMiOltdLCJmaWxlIjoic2NyaXB0cy9weXRob24tY2hlY2tzLm1qcyJ9
