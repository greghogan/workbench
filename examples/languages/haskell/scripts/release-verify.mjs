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
var artifact = process.argv[2] ?? process.env.WORKBENCH_RELEASE_ARTIFACT ?? process.env.WORKBENCH_DIST_DIR;
if (!artifact) throw new Error("Pass the Haskell release artifact directory.");
verifyCountRelease("haskell", join2(artifact, "haskell"));
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInJlbGVhc2UtdmVyaWZ5Lm10cyIsIi4uLy4uLy4uLy4uL3NjcmlwdHMvc3RhbmRhbG9uZS1jb3VudC1yZWxlYXNlLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBqb2luIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgdmVyaWZ5Q291bnRSZWxlYXNlIH0gZnJvbSBcIi4uLy4uLy4uLy4uL3NjcmlwdHMvc3RhbmRhbG9uZS1jb3VudC1yZWxlYXNlLm10c1wiO1xuY29uc3QgYXJ0aWZhY3QgPSBwcm9jZXNzLmFyZ3ZbMl0gPz8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JFTEVBU0VfQVJUSUZBQ1QgPz8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RfRElSO1xuaWYgKCFhcnRpZmFjdCkgdGhyb3cgbmV3IEVycm9yKFwiUGFzcyB0aGUgSGFza2VsbCByZWxlYXNlIGFydGlmYWN0IGRpcmVjdG9yeS5cIik7XG52ZXJpZnlDb3VudFJlbGVhc2UoXCJoYXNrZWxsXCIsIGpvaW4oYXJ0aWZhY3QsIFwiaGFza2VsbFwiKSk7XG4iLCJpbXBvcnQgYXNzZXJ0IGZyb20gXCJub2RlOmFzc2VydC9zdHJpY3RcIjtcbmltcG9ydCB7IHNwYXduU3luYyB9IGZyb20gXCJub2RlOmNoaWxkX3Byb2Nlc3NcIjtcbmltcG9ydCB7IGNobW9kU3luYywgY3BTeW5jLCBta2RpclN5bmMsIG1rZHRlbXBTeW5jLCByZWFkZGlyU3luYywgcmVhZGxpbmtTeW5jLCByZWFscGF0aFN5bmMsIHJtU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tIFwibm9kZTpvc1wiO1xuaW1wb3J0IHsgZGlybmFtZSwgaXNBYnNvbHV0ZSwgam9pbiwgcmVsYXRpdmUsIHJlc29sdmUsIHNlcCB9IGZyb20gXCJub2RlOnBhdGhcIjtcblxudHlwZSBMYW5ndWFnZSA9IFwibmltXCIgfCBcIm9jYW1sXCIgfCBcImhhc2tlbGxcIjtcbnR5cGUgQ2FzZSA9IFtzdHJpbmdbXSwgbnVtYmVyLCBzdHJpbmcsIHN0cmluZ107XG5cbmZ1bmN0aW9uIHVzYWdlKGxhbmd1YWdlOiBMYW5ndWFnZSk6IENhc2VbXSB7XG4gIGlmIChsYW5ndWFnZSA9PT0gXCJvY2FtbFwiKVxuICAgIHJldHVybiBbXG4gICAgICBbW1wiLS1oZWxwXCJdLCAwLCBcIlVzYWdlOiB3b3JrYmVuY2gtY291bnQgVEVYVFxcblwiLCBcIlwiXSxcbiAgICAgIFtbXSwgMiwgXCJcIiwgXCJVc2FnZTogd29ya2JlbmNoLWNvdW50IFRFWFRcXG5cIl0sXG4gICAgXTtcbiAgcmV0dXJuIFtbW10sIDEsIFwiXCIsIFwidXNhZ2U6IHdvcmtiZW5jaC1jb3VudCBURVhUXFxuXCJdXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHZlcmlmeUNvdW50Q29tbWFuZChleGVjdXRhYmxlOiBzdHJpbmcsIGN3ZDogc3RyaW5nLCBlbnY6IE5vZGVKUy5Qcm9jZXNzRW52LCBsYW5ndWFnZTogTGFuZ3VhZ2UpIHtcbiAgY29uc3QgY2FzZXM6IENhc2VbXSA9IFtcbiAgICBbW1wib25lIHR3byB0aHJlZVwiXSwgMCwgJ3tcIndvcmRzXCI6M31cXG4nLCBcIlwiXSxcbiAgICBbW2xhbmd1YWdlID09PSBcImhhc2tlbGxcIiA/IFwiXCIgOiBcIiBcXHRcIl0sIDAsICd7XCJ3b3Jkc1wiOjB9XFxuJywgXCJcIl0sXG4gICAgLi4udXNhZ2UobGFuZ3VhZ2UpLFxuICBdO1xuICBmb3IgKGNvbnN0IFthcmdzLCBzdGF0dXMsIHN0ZG91dCwgc3RkZXJyXSBvZiBjYXNlcykge1xuICAgIGNvbnN0IHJlc3VsdCA9IHNwYXduU3luYyhleGVjdXRhYmxlLCBhcmdzLCB7IGN3ZCwgZW52LCBlbmNvZGluZzogXCJ1dGY4XCIsIHRpbWVvdXQ6IDMwMDAwIH0pO1xuICAgIGlmIChyZXN1bHQuZXJyb3IpIHRocm93IHJlc3VsdC5lcnJvcjtcbiAgICBhc3NlcnQuZXF1YWwocmVzdWx0LnNpZ25hbCwgbnVsbCk7XG4gICAgYXNzZXJ0LmVxdWFsKHJlc3VsdC5zdGF0dXMsIHN0YXR1cywgcmVzdWx0LnN0ZGVycik7XG4gICAgYXNzZXJ0LmVxdWFsKHJlc3VsdC5zdGRvdXQucmVwbGFjZUFsbChcIlxcclxcblwiLCBcIlxcblwiKSwgc3Rkb3V0KTtcbiAgICBhc3NlcnQuZXF1YWwocmVzdWx0LnN0ZGVyci5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpLCBzdGRlcnIpO1xuICB9XG59XG5cbi8vIEEgY29waWVkIGFyY2hpdmUgbXVzdCB3b3JrIHdpdGhvdXQgaXRzIGJ1aWxkIHRyZWUsIGNvbXBpbGVyLCBvciBhIGRldmVsb3BlcidzIGhvbWUuXG5leHBvcnQgZnVuY3Rpb24gdmVyaWZ5Q291bnRSZWxlYXNlKGxhbmd1YWdlOiBMYW5ndWFnZSwgYXJ0aWZhY3Q6IHN0cmluZykge1xuICBjb25zdCByb290ID0gcmVhbHBhdGhTeW5jKGFydGlmYWN0KTtcbiAgZm9yIChjb25zdCBlbnRyeSBvZiByZWFkZGlyU3luYyhyb290LCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgd2l0aEZpbGVUeXBlczogdHJ1ZSB9KSkge1xuICAgIGlmICghZW50cnkuaXNTeW1ib2xpY0xpbmsoKSkgY29udGludWU7XG4gICAgY29uc3QgcGF0aCA9IGpvaW4oZW50cnkucGFyZW50UGF0aCwgZW50cnkubmFtZSk7XG4gICAgY29uc3QgbGluayA9IHJlYWRsaW5rU3luYyhwYXRoKTtcbiAgICBjb25zdCB0YXJnZXQgPSByZWxhdGl2ZShyb290LCByZWFscGF0aFN5bmMocmVzb2x2ZShkaXJuYW1lKHBhdGgpLCBsaW5rKSkpO1xuICAgIGlmIChpc0Fic29sdXRlKGxpbmspIHx8IGlzQWJzb2x1dGUodGFyZ2V0KSB8fCB0YXJnZXQgPT09IFwiLi5cIiB8fCB0YXJnZXQuc3RhcnRzV2l0aChcIi4uXCIgKyBzZXApKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBSZWxlYXNlIHN5bWxpbmsgZXNjYXBlcyBpdHMgcnVudGltZSBkaXJlY3Rvcnk6ICR7cGF0aH1gKTtcbiAgfVxuICBjb25zdCBzY3JhdGNoID0gbWtkdGVtcFN5bmMoam9pbih0bXBkaXIoKSwgXCJ3b3JrYmVuY2ggXCIgKyBsYW5ndWFnZSArIFwiIHJlbGVhc2UgXCIpKTtcbiAgdHJ5IHtcbiAgICBjb25zdCByZWxlYXNlID0gam9pbihzY3JhdGNoLCBcInJlbG9jYXRlZCBhcHBsaWNhdGlvblwiKSxcbiAgICAgIGN3ZCA9IGpvaW4oc2NyYXRjaCwgXCJ3b3JraW5nIGRpcmVjdG9yeVwiKSxcbiAgICAgIGhvbWUgPSBqb2luKHNjcmF0Y2gsIFwicnVudGltZSBob21lXCIpO1xuICAgIGZvciAoY29uc3QgZGlyZWN0b3J5IG9mIFtjd2QsIGhvbWVdKSBta2RpclN5bmMoZGlyZWN0b3J5KTtcbiAgICBjcFN5bmMocm9vdCwgcmVsZWFzZSwgeyByZWN1cnNpdmU6IHRydWUsIHZlcmJhdGltU3ltbGlua3M6IHRydWUgfSk7XG4gICAgY29uc3Qgd2luZG93cyA9IHByb2Nlc3MucGxhdGZvcm0gPT09IFwid2luMzJcIjtcbiAgICBjb25zdCBzeXN0ZW0gPSB3aW5kb3dzID8gcHJvY2Vzcy5lbnYuU3lzdGVtUm9vdCA6IHVuZGVmaW5lZDtcbiAgICBpZiAod2luZG93cyAmJiAhc3lzdGVtKSB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgV2luZG93cyByZWxlYXNlIHZlcmlmaWVyIHJlcXVpcmVzIFN5c3RlbVJvb3QuXCIpO1xuICAgIGNvbnN0IGVudiA9IHtcbiAgICAgIFBBVEg6IHN5c3RlbSA/IGpvaW4oc3lzdGVtLCBcIlN5c3RlbTMyXCIpIDogXCIvdXNyL2JpbjovYmluXCIsXG4gICAgICBIT01FOiBob21lLFxuICAgICAgVE1QRElSOiBzY3JhdGNoLFxuICAgICAgVE1QOiBzY3JhdGNoLFxuICAgICAgVEVNUDogc2NyYXRjaCxcbiAgICAgIC4uLihzeXN0ZW0gPyB7IFN5c3RlbVJvb3Q6IHN5c3RlbSwgV0lORElSOiBzeXN0ZW0sIFVTRVJQUk9GSUxFOiBob21lIH0gOiB7fSksXG4gICAgfTtcbiAgICBjb25zdCBleGVjdXRhYmxlID0gam9pbihcbiAgICAgIHJlbGVhc2UsXG4gICAgICBsYW5ndWFnZSA9PT0gXCJuaW1cIiA/IFwiXCIgOiBcImJpblwiLFxuICAgICAgd2luZG93cyA/IFwid29ya2JlbmNoLWNvdW50LmV4ZVwiIDogXCJ3b3JrYmVuY2gtY291bnRcIixcbiAgICApO1xuICAgIHZlcmlmeUNvdW50Q29tbWFuZChleGVjdXRhYmxlLCBjd2QsIGVudiwgbGFuZ3VhZ2UpO1xuICAgIGNvbnNvbGUubG9nKGBWZXJpZmllZCB0aGUgcmVsb2NhdGVkICR7bGFuZ3VhZ2V9IGNvbW1hbmQgZnJvbSBhIHNlcGFyYXRlIHdvcmtpbmcgZGlyZWN0b3J5LmApO1xuICB9IGZpbmFsbHkge1xuICAgIC8vIE5peCBzdG9yZSBjb3BpZXMgcmV0YWluIHJlYWQtb25seSBkaXJlY3Rvcmllcy4gTmV2ZXIgY2htb2QgYSBsaW5rZWQgdGFyZ2V0LlxuICAgIGlmIChwcm9jZXNzLnBsYXRmb3JtICE9PSBcIndpbjMyXCIpXG4gICAgICBmb3IgKGNvbnN0IGVudHJ5IG9mIHJlYWRkaXJTeW5jKHNjcmF0Y2gsIHsgcmVjdXJzaXZlOiB0cnVlLCB3aXRoRmlsZVR5cGVzOiB0cnVlIH0pKVxuICAgICAgICBpZiAoZW50cnkuaXNEaXJlY3RvcnkoKSkgY2htb2RTeW5jKGpvaW4oZW50cnkucGFyZW50UGF0aCwgZW50cnkubmFtZSksIDBvNzAwKTtcbiAgICBybVN5bmMoc2NyYXRjaCwgeyByZWN1cnNpdmU6IHRydWUsIGZvcmNlOiB0cnVlIH0pO1xuICB9XG59XG4iXSwibWFwcGluZ3MiOiI7OztBQUFBLFNBQVMsUUFBQUEsYUFBWTs7O0FDQXJCLE9BQU8sWUFBWTtBQUNuQixTQUFTLGlCQUFpQjtBQUMxQixTQUFTLFdBQVcsUUFBUSxXQUFXLGFBQWEsYUFBYSxjQUFjLGNBQWMsY0FBYztBQUMzRyxTQUFTLGNBQWM7QUFDdkIsU0FBUyxTQUFTLFlBQVksTUFBTSxVQUFVLFNBQVMsV0FBVztBQUtsRSxTQUFTLE1BQU0sVUFBNEI7QUFDekMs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SUFBSSwwQkFBMEIsaUJBQVEsOENBQTZDO0FBQUEsRUFDN0YsVUFBRTtBQUVBLFFBQUksUUFBUSxhQUFhO0FBQ3ZCLGlCQUFXLFNBQVMsWUFBWSxTQUFTLEVBQUUsV0FBVyxNQUFNLGVBQWUsS0FBSyxDQUFDO0FBQy9FLFlBQUksTUFBTSxZQUFZLEVBQUcsV0FBVSxLQUFLLE1BQU0sWUFBWSxNQUFNLElBQUksR0FBRyxHQUFLO0FBQUE7QUFDaEYsV0FBTyxTQUFTLEVBQUUsV0FBVyxNQUFNLE9BQU8sS0FBSyxDQUFDO0FBQUEsRUFDbEQ7QUFDRjs7O0FEM0VBLElBQU0sV0FBVyxRQUFRLEtBQUssQ0FBQyxLQUFLLFFBQVEsSUFBSSw4QkFBOEIsUUFBUSxJQUFJO0FBQzFGLElBQUksQ0FBQyxTQUFVLE9BQU0sSUFBSSxNQUFNLDhDQUE4QztBQUM3RSxtQkFBbUIsV0FBV0MsTUFBSyxVQUFVLFNBQVMsQ0FBQzsiLCJuYW1lcyI6WyJqb2luIiwiYXJ0aWZhY3QiLCJqb2luIl0sImZpbGUiOiJleGFtcGxlcy9sYW5ndWFnZXMvaGFza2VsbC9zY3JpcHRzL3JlbGVhc2UtdmVyaWZ5Lm1qcyJ9
