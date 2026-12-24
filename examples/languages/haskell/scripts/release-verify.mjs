// Generated from release-verify.mts; edit the TypeScript source.

// examples/languages/haskell/scripts/release-verify.mts
import { join as join2 } from "node:path";

// scripts/standalone-count-release.mts
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
function usage(language) {
  if (language === "ocaml")
    return [
      [["--help"], 0, "Usage: workbench-count TEXT\n", ""],
      [[], 2, "", "Usage: workbench-count TEXT\n"],
    ];
  return [[[], 1, "", "usage: workbench-count TEXT\n"]];
}
function verifyCountCommand(executable, cwd, env, language) {
  const cases = [
    [["one two three"], 0, '{"words":3}\n', ""],
    [[language === "haskell" ? "" : " 	"], 0, '{"words":0}\n', ""],
    ...usage(language),
  ];
  for (const [args, status, stdout, stderr] of cases) {
    const result = spawnSync(executable, args, { cwd, env, encoding: "utf8", timeout: 3e4 });
    if (result.error) throw result.error;
    assert.equal(result.signal, null);
    assert.equal(result.status, status, result.stderr);
    assert.equal(result.stdout.replaceAll("\r\n", "\n"), stdout);
    assert.equal(result.stderr.replaceAll("\r\n", "\n"), stderr);
  }
}
function verifyCountRelease(language, artifact2) {
  const root = realpathSync(artifact2);
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isSymbolicLink()) continue;
    const path = join(entry.parentPath, entry.name);
    const link = readlinkSync(path);
    const target = relative(root, realpathSync(resolve(dirname(path), link)));
    if (isAbsolute(link) || isAbsolute(target) || target === ".." || target.startsWith(".." + sep))
      throw new Error("Release symlink escapes its runtime directory: ".concat(path));
  }
  const scratch = mkdtempSync(join(tmpdir(), "workbench " + language + " release "));
  try {
    const release = join(scratch, "relocated application"),
      cwd = join(scratch, "working directory"),
      home = join(scratch, "runtime home");
    for (const directory of [cwd, home]) mkdirSync(directory);
    cpSync(root, release, { recursive: true, verbatimSymlinks: true });
    const windows = process.platform === "win32";
    const system = windows ? process.env.SystemRoot : void 0;
    if (windows && !system) throw new Error("The Windows release verifier requires SystemRoot.");
    const env = {
      PATH: system ? join(system, "System32") : "/usr/bin:/bin",
      HOME: home,
      TMPDIR: scratch,
      TMP: scratch,
      TEMP: scratch,
      ...(system ? { SystemRoot: system, WINDIR: system, USERPROFILE: home } : {}),
    };
    const executable = join(
      release,
      language === "nim" ? "" : "bin",
      windows ? "workbench-count.exe" : "workbench-count",
    );
    verifyCountCommand(executable, cwd, env, language);
    console.log("Verified the relocated ".concat(language, " command from a separate working directory."));
  } finally {
    if (process.platform !== "win32") {
      for (const entry of readdirSync(scratch, { recursive: true, withFileTypes: true }))
        if (entry.isDirectory()) chmodSync(join(entry.parentPath, entry.name), 448);
    }
    rmSync(scratch, { recursive: true, force: true });
  }
}

// examples/languages/haskell/scripts/release-verify.mts
var artifact = process.argv[2];
if (!artifact) throw new Error("Pass the Haskell release artifact directory.");
verifyCountRelease("haskell", join2(artifact, "haskell"));
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInJlbGVhc2UtdmVyaWZ5Lm10cyIsIi4uLy4uLy4uLy4uL3NjcmlwdHMvc3RhbmRhbG9uZS1jb3VudC1yZWxlYXNlLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBqb2luIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgdmVyaWZ5Q291bnRSZWxlYXNlIH0gZnJvbSBcIi4uLy4uLy4uLy4uL3NjcmlwdHMvc3RhbmRhbG9uZS1jb3VudC1yZWxlYXNlLm10c1wiO1xuY29uc3QgYXJ0aWZhY3QgPSBwcm9jZXNzLmFyZ3ZbMl07XG5pZiAoIWFydGlmYWN0KSB0aHJvdyBuZXcgRXJyb3IoXCJQYXNzIHRoZSBIYXNrZWxsIHJlbGVhc2UgYXJ0aWZhY3QgZGlyZWN0b3J5LlwiKTtcbnZlcmlmeUNvdW50UmVsZWFzZShcImhhc2tlbGxcIiwgam9pbihhcnRpZmFjdCwgXCJoYXNrZWxsXCIpKTtcbiIsImltcG9ydCBhc3NlcnQgZnJvbSBcIm5vZGU6YXNzZXJ0L3N0cmljdFwiO1xuaW1wb3J0IHsgc3Bhd25TeW5jIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHsgY2htb2RTeW5jLCBjcFN5bmMsIG1rZGlyU3luYywgbWtkdGVtcFN5bmMsIHJlYWRkaXJTeW5jLCByZWFkbGlua1N5bmMsIHJlYWxwYXRoU3luYywgcm1TeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IHRtcGRpciB9IGZyb20gXCJub2RlOm9zXCI7XG5pbXBvcnQgeyBkaXJuYW1lLCBpc0Fic29sdXRlLCBqb2luLCByZWxhdGl2ZSwgcmVzb2x2ZSwgc2VwIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuXG50eXBlIExhbmd1YWdlID0gXCJuaW1cIiB8IFwib2NhbWxcIiB8IFwiaGFza2VsbFwiO1xudHlwZSBDYXNlID0gW3N0cmluZ1tdLCBudW1iZXIsIHN0cmluZywgc3RyaW5nXTtcblxuZnVuY3Rpb24gdXNhZ2UobGFuZ3VhZ2U6IExhbmd1YWdlKTogQ2FzZVtdIHtcbiAgaWYgKGxhbmd1YWdlID09PSBcIm9jYW1sXCIpXG4gICAgcmV0dXJuIFtcbiAgICAgIFtbXCItLWhlbHBcIl0sIDAsIFwiVXNhZ2U6IHdvcmtiZW5jaC1jb3VudCBURVhUXFxuXCIsIFwiXCJdLFxuICAgICAgW1tdLCAyLCBcIlwiLCBcIlVzYWdlOiB3b3JrYmVuY2gtY291bnQgVEVYVFxcblwiXSxcbiAgICBdO1xuICByZXR1cm4gW1tbXSwgMSwgXCJcIiwgXCJ1c2FnZTogd29ya2JlbmNoLWNvdW50IFRFWFRcXG5cIl1dO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gdmVyaWZ5Q291bnRDb21tYW5kKGV4ZWN1dGFibGU6IHN0cmluZywgY3dkOiBzdHJpbmcsIGVudjogTm9kZUpTLlByb2Nlc3NFbnYsIGxhbmd1YWdlOiBMYW5ndWFnZSkge1xuICBjb25zdCBjYXNlczogQ2FzZVtdID0gW1xuICAgIFtbXCJvbmUgdHdvIHRocmVlXCJdLCAwLCAne1wid29yZHNcIjozfVxcbicsIFwiXCJdLFxuICAgIFtbbGFuZ3VhZ2UgPT09IFwiaGFza2VsbFwiID8gXCJcIiA6IFwiIFxcdFwiXSwgMCwgJ3tcIndvcmRzXCI6MH1cXG4nLCBcIlwiXSxcbiAgICAuLi51c2FnZShsYW5ndWFnZSksXG4gIF07XG4gIGZvciAoY29uc3QgW2FyZ3MsIHN0YXR1cywgc3Rkb3V0LCBzdGRlcnJdIG9mIGNhc2VzKSB7XG4gICAgY29uc3QgcmVzdWx0ID0gc3Bhd25TeW5jKGV4ZWN1dGFibGUsIGFyZ3MsIHsgY3dkLCBlbnYsIGVuY29kaW5nOiBcInV0ZjhcIiwgdGltZW91dDogMzAwMDAgfSk7XG4gICAgaWYgKHJlc3VsdC5lcnJvcikgdGhyb3cgcmVzdWx0LmVycm9yO1xuICAgIGFzc2VydC5lcXVhbChyZXN1bHQuc2lnbmFsLCBudWxsKTtcbiAgICBhc3NlcnQuZXF1YWwocmVzdWx0LnN0YXR1cywgc3RhdHVzLCByZXN1bHQuc3RkZXJyKTtcbiAgICBhc3NlcnQuZXF1YWwocmVzdWx0LnN0ZG91dC5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpLCBzdGRvdXQpO1xuICAgIGFzc2VydC5lcXVhbChyZXN1bHQuc3RkZXJyLnJlcGxhY2VBbGwoXCJcXHJcXG5cIiwgXCJcXG5cIiksIHN0ZGVycik7XG4gIH1cbn1cblxuLy8gQSBjb3BpZWQgYXJjaGl2ZSBtdXN0IHdvcmsgd2l0aG91dCBpdHMgYnVpbGQgdHJlZSwgY29tcGlsZXIsIG9yIGEgZGV2ZWxvcGVyJ3MgaG9tZS5cbmV4cG9ydCBmdW5jdGlvbiB2ZXJpZnlDb3VudFJlbGVhc2UobGFuZ3VhZ2U6IExhbmd1YWdlLCBhcnRpZmFjdDogc3RyaW5nKSB7XG4gIGNvbnN0IHJvb3QgPSByZWFscGF0aFN5bmMoYXJ0aWZhY3QpO1xuICBmb3IgKGNvbnN0IGVudHJ5IG9mIHJlYWRkaXJTeW5jKHJvb3QsIHsgcmVjdXJzaXZlOiB0cnVlLCB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pKSB7XG4gICAgaWYgKCFlbnRyeS5pc1N5bWJvbGljTGluaygpKSBjb250aW51ZTtcbiAgICBjb25zdCBwYXRoID0gam9pbihlbnRyeS5wYXJlbnRQYXRoLCBlbnRyeS5uYW1lKTtcbiAgICBjb25zdCBsaW5rID0gcmVhZGxpbmtTeW5jKHBhdGgpO1xuICAgIGNvbnN0IHRhcmdldCA9IHJlbGF0aXZlKHJvb3QsIHJlYWxwYXRoU3luYyhyZXNvbHZlKGRpcm5hbWUocGF0aCksIGxpbmspKSk7XG4gICAgaWYgKGlzQWJzb2x1dGUobGluaykgfHwgaXNBYnNvbHV0ZSh0YXJnZXQpIHx8IHRhcmdldCA9PT0gXCIuLlwiIHx8IHRhcmdldC5zdGFydHNXaXRoKFwiLi5cIiArIHNlcCkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFJlbGVhc2Ugc3ltbGluayBlc2NhcGVzIGl0cyBydW50aW1lIGRpcmVjdG9yeTogJHtwYXRofWApO1xuICB9XG4gIGNvbnN0IHNjcmF0Y2ggPSBta2R0ZW1wU3luYyhqb2luKHRtcGRpcigpLCBcIndvcmtiZW5jaCBcIiArIGxhbmd1YWdlICsgXCIgcmVsZWFzZSBcIikpO1xuICB0cnkge1xuICAgIGNvbnN0IHJlbGVhc2UgPSBqb2luKHNjcmF0Y2gsIFwicmVsb2NhdGVkIGFwcGxpY2F0aW9uXCIpLFxuICAgICAgY3dkID0gam9pbihzY3JhdGNoLCBcIndvcmtpbmcgZGlyZWN0b3J5XCIpLFxuICAgICAgaG9tZSA9IGpvaW4oc2NyYXRjaCwgXCJydW50aW1lIGhvbWVcIik7XG4gICAgZm9yIChjb25zdCBkaXJlY3Rvcnkgb2YgW2N3ZCwgaG9tZV0pIG1rZGlyU3luYyhkaXJlY3RvcnkpO1xuICAgIGNwU3luYyhyb290LCByZWxlYXNlLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgdmVyYmF0aW1TeW1saW5rczogdHJ1ZSB9KTtcbiAgICBjb25zdCB3aW5kb3dzID0gcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiO1xuICAgIGNvbnN0IHN5c3RlbSA9IHdpbmRvd3MgPyBwcm9jZXNzLmVudi5TeXN0ZW1Sb290IDogdW5kZWZpbmVkO1xuICAgIGlmICh3aW5kb3dzICYmICFzeXN0ZW0pIHRocm93IG5ldyBFcnJvcihcIlRoZSBXaW5kb3dzIHJlbGVhc2UgdmVyaWZpZXIgcmVxdWlyZXMgU3lzdGVtUm9vdC5cIik7XG4gICAgY29uc3QgZW52ID0ge1xuICAgICAgUEFUSDogc3lzdGVtID8gam9pbihzeXN0ZW0sIFwiU3lzdGVtMzJcIikgOiBcIi91c3IvYmluOi9iaW5cIixcbiAgICAgIEhPTUU6IGhvbWUsXG4gICAgICBUTVBESVI6IHNjcmF0Y2gsXG4gICAgICBUTVA6IHNjcmF0Y2gsXG4gICAgICBURU1QOiBzY3JhdGNoLFxuICAgICAgLi4uKHN5c3RlbSA/IHsgU3lzdGVtUm9vdDogc3lzdGVtLCBXSU5ESVI6IHN5c3RlbSwgVVNFUlBST0ZJTEU6IGhvbWUgfSA6IHt9KSxcbiAgICB9O1xuICAgIGNvbnN0IGV4ZWN1dGFibGUgPSBqb2luKFxuICAgICAgcmVsZWFzZSxcbiAgICAgIGxhbmd1YWdlID09PSBcIm5pbVwiID8gXCJcIiA6IFwiYmluXCIsXG4gICAgICB3aW5kb3dzID8gXCJ3b3JrYmVuY2gtY291bnQuZXhlXCIgOiBcIndvcmtiZW5jaC1jb3VudFwiLFxuICAgICk7XG4gICAgdmVyaWZ5Q291bnRDb21tYW5kKGV4ZWN1dGFibGUsIGN3ZCwgZW52LCBsYW5ndWFnZSk7XG4gICAgY29uc29sZS5sb2coYFZlcmlmaWVkIHRoZSByZWxvY2F0ZWQgJHtsYW5ndWFnZX0gY29tbWFuZCBmcm9tIGEgc2VwYXJhdGUgd29ya2luZyBkaXJlY3RvcnkuYCk7XG4gIH0gZmluYWxseSB7XG4gICAgLy8gTml4IHN0b3JlIGNvcGllcyByZXRhaW4gcmVhZC1vbmx5IGRpcmVjdG9yaWVzLiBOZXZlciBjaG1vZCBhIGxpbmtlZCB0YXJnZXQuXG4gICAgaWYgKHByb2Nlc3MucGxhdGZvcm0gIT09IFwid2luMzJcIilcbiAgICAgIGZvciAoY29uc3QgZW50cnkgb2YgcmVhZGRpclN5bmMoc2NyYXRjaCwgeyByZWN1cnNpdmU6IHRydWUsIHdpdGhGaWxlVHlwZXM6IHRydWUgfSkpXG4gICAgICAgIGlmIChlbnRyeS5pc0RpcmVjdG9yeSgpKSBjaG1vZFN5bmMoam9pbihlbnRyeS5wYXJlbnRQYXRoLCBlbnRyeS5uYW1lKSwgMG83MDApO1xuICAgIHJtU3luYyhzY3JhdGNoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgZm9yY2U6IHRydWUgfSk7XG4gIH1cbn1cbiJdLCJtYXBwaW5ncyI6Ijs7O0FBQUEsU0FBUyxRQUFBQSxhQUFZOzs7QUNBckIsT0FBTyxZQUFZO0FBQ25CLFNBQVMsaUJBQWlCO0FBQzFCLFNBQVMsV0FBVyxRQUFRLFdBQVcsYUFBYSxhQUFhLGNBQWMsY0FBYyxjQUFjO0FBQzNHLFNBQVMsY0FBYztBQUN2QixTQUFTLFNBQVMsWUFBWSxNQUFNLFVBQVUsU0FBUyxXQUFXO0FBS2xFLFNBQVMsTUFBTSxVQUE0QjtBQUN6QyxNQUFJLGFBQWE7QUFDZixXQUFPO0FBQUEsTUFDTCxDQUFDLENBQUMsUUFBUSxHQUFHLEdBQUcsaUNBQWlDLEVBQUU7QUFBQSxNQUNuRCxDQUFDLENBQUMsR0FBRyxHQUFHLElBQUksK0JBQStCO0FBQUEsSUFDN0M7QUFDRixTQUFPLENBQUMsQ0FBQyxDQUFDLEdBQUcsR0FBRyxJQUFJLCtCQUErQixDQUFDO0FBQ3REO0FBRU8sU0FBUyxtQkFBbUIsWUFBb0IsS0FBYSxLQUF3QixVQUFvQjtBQUM5RyxRQUFNLFFBQWdCO0FBQUEsSUFDcEIsQ0FBQyxDQUFDLGVBQWUsR0FBRyxHQUFHLGlCQUFpQixFQUFFO0FBQUEsSUFDMUMsQ0FBQyxDQUFDLGFBQWEsWUFBWSxLQUFLLElBQUssR0FBRyxHQUFHLGlCQUFpQixFQUFFO0FBQUEsSUFDOUQsR0FBRyxNQUFNLFFBQVE7QUFBQSxFQUNuQjtBQUNBLGFBQVcsQ0FBQyxNQUFNLFFBQVEsUUFBUSxNQUFNLEtBQUssT0FBTztBQUNsRCxVQUFNLFNBQVMsVUFBVSxZQUFZLE1BQU0sRUFBRSxLQUFLLEtBQUssVUFBVSxRQUFRLFNBQVMsSUFBTSxDQUFDO0FBQ3pGLFFBQUksT0FBTyxNQUFPLE9BQU0sT0FBTztBQUMvQixXQUFPLE1BQU0sT0FBTyxRQUFRLElBQUk7QUFDaEMsV0FBTyxNQUFNLE9BQU8sUUFBUSxRQUFRLE9BQU8sTUFBTTtBQUNqRCxXQUFPLE1BQU0sT0FBTyxPQUFPLFdBQVcsUUFBUSxJQUFJLEdBQUcsTUFBTTtBQUMzRCxXQUFPLE1BQU0sT0FBTyxPQUFPLFdBQVcsUUFBUSxJQUFJLEdBQUcsTUFBTTtBQUFBLEVBQzdEO0FBQ0Y7QUFHTyxTQUFTLG1CQUFtQixVQUFvQkMsV0FBa0I7QUFDdkUsUUFBTSxPQUFPLGFBQWFBLFNBQVE7QUFDbEMsYUFBVyxTQUFTLFlBQVksTUFBTSxFQUFFLFdBQVcsTUFBTSxlQUFlLEtBQUssQ0FBQyxHQUFHO0FBQy9FLFFBQUksQ0FBQyxNQUFNLGVBQWUsRUFBRztBQUM3QixVQUFNLE9BQU8sS0FBSyxNQUFNLFlBQVksTUFBTSxJQUFJO0FBQzlDLFVBQU0sT0FBTyxhQUFhLElBQUk7QUFDOUIsVUFBTSxTQUFTLFNBQVMsTUFBTSxhQUFhLFFBQVEsUUFBUSxJQUFJLEdBQUcsSUFBSSxDQUFDLENBQUM7QUFDeEUsUUFBSSxXQUFXLElBQUksS0FBSyxXQUFXLE1BQU0sS0FBSyxXQUFXLFFBQVEsT0FBTyxXQUFXLE9BQU8sR0FBRztBQUMzRixZQUFNLElBQUksTUFBTSxrREFBa0QsWUFBTTtBQUFBLEVBQzVFO0FBQ0EsUUFBTSxVQUFVLFlBQVksS0FBSyxPQUFPLEdBQUcsZUFBZSxXQUFXLFdBQVcsQ0FBQztBQUNqRixNQUFJO0FBQ0YsVUFBTSxVQUFVLEtBQUssU0FBUyx1QkFBdUIsR0FDbkQsTUFBTSxLQUFLLFNBQVMsbUJBQW1CLEdBQ3ZDLE9BQU8sS0FBSyxTQUFTLGNBQWM7QUFDckMsZUFBVyxhQUFhLENBQUMsS0FBSyxJQUFJLEVBQUcsV0FBVSxTQUFTO0FBQ3hELFdBQU8sTUFBTSxTQUFTLEVBQUUsV0FBVyxNQUFNLGtCQUFrQixLQUFLLENBQUM7QUFDakUsVUFBTSxVQUFVLFFBQVEsYUFBYTtBQUNyQyxVQUFNLFNBQVMsVUFBVSxRQUFRLElBQUksYUFBYTtBQUNsRCxRQUFJLFdBQVcsQ0FBQyxPQUFRLE9BQU0sSUFBSSxNQUFNLG1EQUFtRDtBQUMzRixVQUFNLE1BQU07QUFBQSxNQUNWLE1BQU0sU0FBUyxLQUFLLFFBQVEsVUFBVSxJQUFJO0FBQUEsTUFDMUMsTUFBTTtBQUFBLE1BQ04sUUFBUTtBQUFBLE1BQ1IsS0FBSztBQUFBLE1BQ0wsTUFBTTtBQUFBLE1BQ04sR0FBSSxTQUFTLEVBQUUsWUFBWSxRQUFRLFFBQVEsUUFBUSxhQUFhLEtBQUssSUFBSSxDQUFDO0FBQUEsSUFDNUU7QUFDQSxVQUFNLGFBQWE7QUFBQSxNQUNqQjtBQUFBLE1BQ0EsYUFBYSxRQUFRLEtBQUs7QUFBQSxNQUMxQixVQUFVLHdCQUF3QjtBQUFBLElBQ3BDO0FBQ0EsdUJBQW1CLFlBQVksS0FBSyxLQUFLLFFBQVE7QUFDakQsWUFBUSxJQUFJLDBCQUEwQixpQkFBUSw4Q0FBNkM7QUFBQSxFQUM3RixVQUFFO0FBRUEsUUFBSSxRQUFRLGFBQWE7QUFDdkIsaUJBQVcsU0FBUyxZQUFZLFNBQVMsRUFBRSxXQUFXLE1BQU0sZUFBZSxLQUFLLENBQUM7QUFDL0UsWUFBSSxNQUFNLFlBQVksRUFBRyxXQUFVLEtBQUssTUFBTSxZQUFZLE1BQU0sSUFBSSxHQUFHLEdBQUs7QUFBQTtBQUNoRixXQUFPLFNBQVMsRUFBRSxXQUFXLE1BQU0sT0FBTyxLQUFLLENBQUM7QUFBQSxFQUNsRDtBQUNGOzs7QUQzRUEsSUFBTSxXQUFXLFFBQVEsS0FBSyxDQUFDO0FBQy9CLElBQUksQ0FBQyxTQUFVLE9BQU0sSUFBSSxNQUFNLDhDQUE4QztBQUM3RSxtQkFBbUIsV0FBV0MsTUFBSyxVQUFVLFNBQVMsQ0FBQzsiLCJuYW1lcyI6WyJqb2luIiwiYXJ0aWZhY3QiLCJqb2luIl0sImZpbGUiOiJleGFtcGxlcy9sYW5ndWFnZXMvaGFza2VsbC9zY3JpcHRzL3JlbGVhc2UtdmVyaWZ5Lm1qcyJ9
