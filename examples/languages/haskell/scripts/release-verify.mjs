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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInJlbGVhc2UtdmVyaWZ5Lm10cyIsIi4uLy4uLy4uLy4uL3NjcmlwdHMvc3RhbmRhbG9uZS1jb3VudC1yZWxlYXNlLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBqb2luIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgdmVyaWZ5Q291bnRSZWxlYXNlIH0gZnJvbSBcIi4uLy4uLy4uLy4uL3NjcmlwdHMvc3RhbmRhbG9uZS1jb3VudC1yZWxlYXNlLm10c1wiO1xuY29uc3QgYXJ0aWZhY3QgPSBwcm9jZXNzLmFyZ3ZbMl0gPz8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX1JFTEVBU0VfQVJUSUZBQ1QgPz8gcHJvY2Vzcy5lbnYuV09SS0JFTkNIX0RJU1RfRElSO1xuaWYgKCFhcnRpZmFjdCkgdGhyb3cgbmV3IEVycm9yKFwiUGFzcyB0aGUgSGFza2VsbCByZWxlYXNlIGFydGlmYWN0IGRpcmVjdG9yeS5cIik7XG52ZXJpZnlDb3VudFJlbGVhc2UoXCJoYXNrZWxsXCIsIGpvaW4oYXJ0aWZhY3QsIFwiaGFza2VsbFwiKSk7XG4iLCJpbXBvcnQgYXNzZXJ0IGZyb20gXCJub2RlOmFzc2VydC9zdHJpY3RcIjtcbmltcG9ydCB7IHNwYXduU3luYyB9IGZyb20gXCJub2RlOmNoaWxkX3Byb2Nlc3NcIjtcbmltcG9ydCB7IGNobW9kU3luYywgY3BTeW5jLCBta2RpclN5bmMsIG1rZHRlbXBTeW5jLCByZWFkZGlyU3luYywgcmVhZGxpbmtTeW5jLCByZWFscGF0aFN5bmMsIHJtU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tIFwibm9kZTpvc1wiO1xuaW1wb3J0IHsgZGlybmFtZSwgaXNBYnNvbHV0ZSwgam9pbiwgcmVsYXRpdmUsIHJlc29sdmUsIHNlcCB9IGZyb20gXCJub2RlOnBhdGhcIjtcblxudHlwZSBMYW5ndWFnZSA9IFwibmltXCIgfCBcIm9jYW1sXCIgfCBcImhhc2tlbGxcIiB8IFwiemlnXCI7XG50eXBlIENhc2UgPSBbc3RyaW5nW10sIG51bWJlciwgc3RyaW5nLCBzdHJpbmddO1xuXG5mdW5jdGlvbiB1c2FnZShsYW5ndWFnZTogTGFuZ3VhZ2UpOiBDYXNlW10ge1xuICBpZiAobGFuZ3VhZ2UgPT09IFwib2NhbWxcIilcbiAgICByZXR1cm4gW1xuICAgICAgW1tcIi0taGVscFwiXSwgMCwgXCJVc2FnZTogd29ya2JlbmNoLWNvdW50IFRFWFRcXG5cIiwgXCJcIl0sXG4gICAgICBbW10sIDIsIFwiXCIsIFwiVXNhZ2U6IHdvcmtiZW5jaC1jb3VudCBURVhUXFxuXCJdLFxuICAgIF07XG4gIHJldHVybiBbW1tdLCAxLCBcIlwiLCBcInVzYWdlOiB3b3JrYmVuY2gtY291bnQgVEVYVFxcblwiXV07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB2ZXJpZnlDb3VudENvbW1hbmQoZXhlY3V0YWJsZTogc3RyaW5nLCBjd2Q6IHN0cmluZywgZW52OiBOb2RlSlMuUHJvY2Vzc0VudiwgbGFuZ3VhZ2U6IExhbmd1YWdlKSB7XG4gIGNvbnN0IGNhc2VzOiBDYXNlW10gPSBbXG4gICAgW1tcIm9uZSB0d28gdGhyZWVcIl0sIDAsICd7XCJ3b3Jkc1wiOjN9XFxuJywgXCJcIl0sXG4gICAgW1tsYW5ndWFnZSA9PT0gXCJoYXNrZWxsXCIgPyBcIlwiIDogXCIgXFx0XCJdLCAwLCAne1wid29yZHNcIjowfVxcbicsIFwiXCJdLFxuICAgIC4uLnVzYWdlKGxhbmd1YWdlKSxcbiAgXTtcbiAgZm9yIChjb25zdCBbYXJncywgc3RhdHVzLCBzdGRvdXQsIHN0ZGVycl0gb2YgY2FzZXMpIHtcbiAgICBjb25zdCByZXN1bHQgPSBzcGF3blN5bmMoZXhlY3V0YWJsZSwgYXJncywgeyBjd2QsIGVudiwgZW5jb2Rpbmc6IFwidXRmOFwiLCB0aW1lb3V0OiAzMDAwMCB9KTtcbiAgICBpZiAocmVzdWx0LmVycm9yKSB0aHJvdyByZXN1bHQuZXJyb3I7XG4gICAgYXNzZXJ0LmVxdWFsKHJlc3VsdC5zaWduYWwsIG51bGwpO1xuICAgIGFzc2VydC5lcXVhbChyZXN1bHQuc3RhdHVzLCBzdGF0dXMsIHJlc3VsdC5zdGRlcnIpO1xuICAgIGFzc2VydC5lcXVhbChyZXN1bHQuc3Rkb3V0LnJlcGxhY2VBbGwoXCJcXHJcXG5cIiwgXCJcXG5cIiksIHN0ZG91dCk7XG4gICAgYXNzZXJ0LmVxdWFsKHJlc3VsdC5zdGRlcnIucmVwbGFjZUFsbChcIlxcclxcblwiLCBcIlxcblwiKSwgc3RkZXJyKTtcbiAgfVxufVxuXG4vLyBBIGNvcGllZCBhcmNoaXZlIG11c3Qgd29yayB3aXRob3V0IGl0cyBidWlsZCB0cmVlLCBjb21waWxlciwgb3IgYSBkZXZlbG9wZXIncyBob21lLlxuZXhwb3J0IGZ1bmN0aW9uIHZlcmlmeUNvdW50UmVsZWFzZShsYW5ndWFnZTogTGFuZ3VhZ2UsIGFydGlmYWN0OiBzdHJpbmcpIHtcbiAgY29uc3Qgcm9vdCA9IHJlYWxwYXRoU3luYyhhcnRpZmFjdCk7XG4gIGZvciAoY29uc3QgZW50cnkgb2YgcmVhZGRpclN5bmMocm9vdCwgeyByZWN1cnNpdmU6IHRydWUsIHdpdGhGaWxlVHlwZXM6IHRydWUgfSkpIHtcbiAgICBpZiAoIWVudHJ5LmlzU3ltYm9saWNMaW5rKCkpIGNvbnRpbnVlO1xuICAgIGNvbnN0IHBhdGggPSBqb2luKGVudHJ5LnBhcmVudFBhdGgsIGVudHJ5Lm5hbWUpO1xuICAgIGNvbnN0IGxpbmsgPSByZWFkbGlua1N5bmMocGF0aCk7XG4gICAgY29uc3QgdGFyZ2V0ID0gcmVsYXRpdmUocm9vdCwgcmVhbHBhdGhTeW5jKHJlc29sdmUoZGlybmFtZShwYXRoKSwgbGluaykpKTtcbiAgICBpZiAoaXNBYnNvbHV0ZShsaW5rKSB8fCBpc0Fic29sdXRlKHRhcmdldCkgfHwgdGFyZ2V0ID09PSBcIi4uXCIgfHwgdGFyZ2V0LnN0YXJ0c1dpdGgoXCIuLlwiICsgc2VwKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgUmVsZWFzZSBzeW1saW5rIGVzY2FwZXMgaXRzIHJ1bnRpbWUgZGlyZWN0b3J5OiAke3BhdGh9YCk7XG4gIH1cbiAgY29uc3Qgc2NyYXRjaCA9IG1rZHRlbXBTeW5jKGpvaW4odG1wZGlyKCksIFwid29ya2JlbmNoIFwiICsgbGFuZ3VhZ2UgKyBcIiByZWxlYXNlIFwiKSk7XG4gIHRyeSB7XG4gICAgY29uc3QgcmVsZWFzZSA9IGpvaW4oc2NyYXRjaCwgXCJyZWxvY2F0ZWQgYXBwbGljYXRpb25cIiksXG4gICAgICBjd2QgPSBqb2luKHNjcmF0Y2gsIFwid29ya2luZyBkaXJlY3RvcnlcIiksXG4gICAgICBob21lID0gam9pbihzY3JhdGNoLCBcInJ1bnRpbWUgaG9tZVwiKTtcbiAgICBmb3IgKGNvbnN0IGRpcmVjdG9yeSBvZiBbY3dkLCBob21lXSkgbWtkaXJTeW5jKGRpcmVjdG9yeSk7XG4gICAgY3BTeW5jKHJvb3QsIHJlbGVhc2UsIHsgcmVjdXJzaXZlOiB0cnVlLCB2ZXJiYXRpbVN5bWxpbmtzOiB0cnVlIH0pO1xuICAgIGNvbnN0IHdpbmRvd3MgPSBwcm9jZXNzLnBsYXRmb3JtID09PSBcIndpbjMyXCI7XG4gICAgY29uc3Qgc3lzdGVtID0gd2luZG93cyA/IHByb2Nlc3MuZW52LlN5c3RlbVJvb3QgOiB1bmRlZmluZWQ7XG4gICAgaWYgKHdpbmRvd3MgJiYgIXN5c3RlbSkgdGhyb3cgbmV3IEVycm9yKFwiVGhlIFdpbmRvd3MgcmVsZWFzZSB2ZXJpZmllciByZXF1aXJlcyBTeXN0ZW1Sb290LlwiKTtcbiAgICBjb25zdCBlbnYgPSB7XG4gICAgICBQQVRIOiBzeXN0ZW0gPyBqb2luKHN5c3RlbSwgXCJTeXN0ZW0zMlwiKSA6IFwiL3Vzci9iaW46L2JpblwiLFxuICAgICAgSE9NRTogaG9tZSxcbiAgICAgIFRNUERJUjogc2NyYXRjaCxcbiAgICAgIFRNUDogc2NyYXRjaCxcbiAgICAgIFRFTVA6IHNjcmF0Y2gsXG4gICAgICAuLi4oc3lzdGVtID8geyBTeXN0ZW1Sb290OiBzeXN0ZW0sIFdJTkRJUjogc3lzdGVtLCBVU0VSUFJPRklMRTogaG9tZSB9IDoge30pLFxuICAgIH07XG4gICAgY29uc3QgZXhlY3V0YWJsZSA9IGpvaW4oXG4gICAgICByZWxlYXNlLFxuICAgICAgbGFuZ3VhZ2UgPT09IFwibmltXCIgPyBcIlwiIDogXCJiaW5cIixcbiAgICAgIHdpbmRvd3MgPyBcIndvcmtiZW5jaC1jb3VudC5leGVcIiA6IFwid29ya2JlbmNoLWNvdW50XCIsXG4gICAgKTtcbiAgICB2ZXJpZnlDb3VudENvbW1hbmQoZXhlY3V0YWJsZSwgY3dkLCBlbnYsIGxhbmd1YWdlKTtcbiAgICBjb25zb2xlLmxvZyhgVmVyaWZpZWQgdGhlIHJlbG9jYXRlZCAke2xhbmd1YWdlfSBjb21tYW5kIGZyb20gYSBzZXBhcmF0ZSB3b3JraW5nIGRpcmVjdG9yeS5gKTtcbiAgfSBmaW5hbGx5IHtcbiAgICAvLyBOaXggc3RvcmUgY29waWVzIHJldGFpbiByZWFkLW9ubHkgZGlyZWN0b3JpZXMuIE5ldmVyIGNobW9kIGEgbGlua2VkIHRhcmdldC5cbiAgICBpZiAocHJvY2Vzcy5wbGF0Zm9ybSAhPT0gXCJ3aW4zMlwiKVxuICAgICAgZm9yIChjb25zdCBlbnRyeSBvZiByZWFkZGlyU3luYyhzY3JhdGNoLCB7IHJlY3Vyc2l2ZTogdHJ1ZSwgd2l0aEZpbGVUeXBlczogdHJ1ZSB9KSlcbiAgICAgICAgaWYgKGVudHJ5LmlzRGlyZWN0b3J5KCkpIGNobW9kU3luYyhqb2luKGVudHJ5LnBhcmVudFBhdGgsIGVudHJ5Lm5hbWUpLCAwbzcwMCk7XG4gICAgcm1TeW5jKHNjcmF0Y2gsIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbiAgfVxufVxuIl0sIm1hcHBpbmdzIjoiOzs7QUFBQSxTQUFTLFFBQUFBLGFBQVk7OztBQ0FyQixPQUFPLFlBQVk7QUFDbkIsU0FBUyxpQkFBaUI7QUFDMUIsU0FBUyxXQUFXLFFBQVEsV0FBVyxhQUFhLGFBQWEsY0FBYyxjQUFjLGNBQWM7QUFDM0csU0FBUyxjQUFjO0FBQ3ZCLFNBQVMsU0FBUyxZQUFZLE1BQU0sVUFBVSxTQUFTLFdBQVc7QUFLbEUsU0FBUyxNQUFNLFVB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QUNqRCxZQUFRLElBQUksMEJBQTBCLGlCQUFRLDhDQUE2QztBQUFBLEVBQzdGLFVBQUU7QUFFQSxRQUFJLFFBQVEsYUFBYTtBQUN2QixpQkFBVyxTQUFTLFlBQVksU0FBUyxFQUFFLFdBQVcsTUFBTSxlQUFlLEtBQUssQ0FBQztBQUMvRSxZQUFJLE1BQU0sWUFBWSxFQUFHLFdBQVUsS0FBSyxNQUFNLFlBQVksTUFBTSxJQUFJLEdBQUcsR0FBSztBQUFBO0FBQ2hGLFdBQU8sU0FBUyxFQUFFLFdBQVcsTUFBTSxPQUFPLEtBQUssQ0FBQztBQUFBLEVBQ2xEO0FBQ0Y7OztBRDNFQSxJQUFNLFdBQVcsUUFBUSxLQUFLLENBQUMsS0FBSyxRQUFRLElBQUksOEJBQThCLFFBQVEsSUFBSTtBQUMxRixJQUFJLENBQUMsU0FBVSxPQUFNLElBQUksTUFBTSw4Q0FBOEM7QUFDN0UsbUJBQW1CLFdBQVdDLE1BQUssVUFBVSxTQUFTLENBQUM7IiwibmFtZXMiOlsiam9pbiIsImFydGlmYWN0Iiwiam9pbiJdLCJmaWxlIjoiZXhhbXBsZXMvbGFuZ3VhZ2VzL2hhc2tlbGwvc2NyaXB0cy9yZWxlYXNlLXZlcmlmeS5tanMifQ==
