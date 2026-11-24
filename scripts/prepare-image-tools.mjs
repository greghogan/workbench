// Generated from prepare-image-tools.mts; edit the TypeScript source.
import { record, string, strings } from "../app/src/core/runtime/values.mjs";
import { runOwnedChild, captureOwnedChild, processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { join, resolve } from "node:path";
import { isMainScript } from "./script-entry.mjs";
import { imageToolMarker, imageToolReader } from "../app/src/core/artifacts/image-tool-progress.mjs";
function openImagePreparation(quietTools) {
  const distribution = resolve(import.meta.dirname, "..");
  const root = resolve(process.env.WORKBENCH_PROJECT_ROOT ?? process.cwd());
  const cli = join(distribution, "bin/workbench.mjs");
  const environment = { ...process.env, WORKBENCH_PROJECT_ROOT: root, WORKBENCH_DISTRIBUTION_ROOT: distribution };
  const cancellation = processCancellation();
  async function run(args) {
    const quiet = quietTools && args[0] === "tools" && args[1] === "install";
    let tail = Buffer.alloc(0), total = 0;
    if (quiet) console.log(`Preparing verified native tools (${args.slice(2).join(" ")})...`);
    const outcome = await runOwnedChild(process.execPath, [cli, ...args], {
      cwd: root,
      env: quiet ? { ...environment, WORKBENCH_IMAGE_TOOL_PROGRESS: "1" } : environment,
      signal: cancellation.signal,
      ...quiet ? {
        output: (stdout, stderr) => {
          const report = imageToolReader(
            (tool, phase) => process.stderr.write(imageToolMarker(tool, phase) + "\n")
          );
          stderr.on("data", (chunk) => {
            report(chunk.toString("utf8"));
          });
          for (const stream of [stdout, stderr])
            stream.on("data", (chunk) => {
              total += chunk.length;
              tail = Buffer.concat([tail, chunk]).subarray(-64 * 1024);
            });
        }
      } : {}
    });
    const failure = processFailure("image preparation", outcome);
    if (failure) {
      if (quiet)
        console.error(`${total > tail.length ? "Earlier preparation output omitted.\n" : ""}${tail.toString("utf8")}`);
      throw failure;
    }
  }
  async function query(args) {
    const result = await captureOwnedChild(
      process.execPath,
      [cli, ...args],
      { cwd: root, env: environment, signal: cancellation.signal },
      16 * 1024 * 1024
    );
    const failure = processFailure("preparation metadata", result, result);
    if (failure) throw failure;
    return result.stdout;
  }
  const paths = async (selectedPaths) => {
    const values = strings(
      JSON.parse(await query(["image-roots", ...selectedPaths.flatMap((path) => ["--path", path])])),
      "Invalid image language roots"
    );
    if (!values.length) throw new Error("Image preparation needs registered language roots");
    return values;
  };
  return { root, cli, cancellation, run, query, paths };
}
async function installImageTools({ run, query }, paths, toolchain, skipCIToolchains = false) {
  const toolchainArgs = toolchain ? ["--toolchain", toolchain] : [];
  for (const path of paths) await run(["tools", "install", "--path", path, ...toolchainArgs, "--exclude-tool", "miri"]);
  if (!toolchain && !skipCIToolchains) {
    const matrix = record(JSON.parse(await query(["check", "matrix"])), "Invalid check matrix");
    const include = record(matrix.native, "Missing native matrix").include;
    if (!Array.isArray(include)) throw new Error("Missing native matrix entries");
    const operatingSystem = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
    const entries = include.map((value) => record(value, "Invalid matrix entry")).filter(
      (entry) => entry.os === operatingSystem && entry.architecture === process.arch && paths.includes(String(entry.path))
    );
    for (const name of [
      ...new Set(entries.flatMap((entry) => entry.toolchain ? [string(entry.toolchain, "Invalid toolchain")] : []))
    ])
      await run(["tools", "install", "--toolchain", name, "--exclude-tool", "miri"]);
  }
}
if (isMainScript(import.meta.url)) {
  const preparation = openImagePreparation(true);
  try {
    await preparation.run(["project", "add", preparation.root]);
    await installImageTools(preparation, await preparation.paths([]));
  } finally {
    preparation.cancellation.close();
  }
}
export {
  installImageTools,
  openImagePreparation
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInByZXBhcmUtaW1hZ2UtdG9vbHMubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHJlY29yZCwgc3RyaW5nLCBzdHJpbmdzIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IHJ1bk93bmVkQ2hpbGQsIGNhcHR1cmVPd25lZENoaWxkLCBwcm9jZXNzQ2FuY2VsbGF0aW9uIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL293bmVkLWNoaWxkLm1qc1wiO1xuaW1wb3J0IHsgcHJvY2Vzc0ZhaWx1cmUgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvcHJvY2Vzcy1vdXRjb21lLm1qc1wiO1xuaW1wb3J0IHsgam9pbiwgcmVzb2x2ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IGlzTWFpblNjcmlwdCB9IGZyb20gXCIuL3NjcmlwdC1lbnRyeS5tanNcIjtcbmltcG9ydCB7IGltYWdlVG9vbE1hcmtlciwgaW1hZ2VUb29sUmVhZGVyIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9hcnRpZmFjdHMvaW1hZ2UtdG9vbC1wcm9ncmVzcy5tanNcIjtcblxuZXhwb3J0IGZ1bmN0aW9uIG9wZW5JbWFnZVByZXBhcmF0aW9uKHF1aWV0VG9vbHM6IGJvb2xlYW4pIHtcbiAgY29uc3QgZGlzdHJpYnV0aW9uID0gcmVzb2x2ZShpbXBvcnQubWV0YS5kaXJuYW1lLCBcIi4uXCIpO1xuICBjb25zdCByb290ID0gcmVzb2x2ZShwcm9jZXNzLmVudi5XT1JLQkVOQ0hfUFJPSkVDVF9ST09UID8/IHByb2Nlc3MuY3dkKCkpO1xuICBjb25zdCBjbGkgPSBqb2luKGRpc3RyaWJ1dGlvbiwgXCJiaW4vd29ya2JlbmNoLm1qc1wiKTtcbiAgY29uc3QgZW52aXJvbm1lbnQgPSB7IC4uLnByb2Nlc3MuZW52LCBXT1JLQkVOQ0hfUFJPSkVDVF9ST09UOiByb290LCBXT1JLQkVOQ0hfRElTVFJJQlVUSU9OX1JPT1Q6IGRpc3RyaWJ1dGlvbiB9O1xuICBjb25zdCBjYW5jZWxsYXRpb24gPSBwcm9jZXNzQ2FuY2VsbGF0aW9uKCk7XG4gIGFzeW5jIGZ1bmN0aW9uIHJ1bihhcmdzOiBzdHJpbmdbXSkge1xuICAgIGNvbnN0IHF1aWV0ID0gcXVpZXRUb29scyAmJiBhcmdzWzBdID09PSBcInRvb2xzXCIgJiYgYXJnc1sxXSA9PT0gXCJpbnN0YWxsXCI7XG4gICAgbGV0IHRhaWwgPSBCdWZmZXIuYWxsb2MoMCksXG4gICAgICB0b3RhbCA9IDA7XG4gICAgaWYgKHF1aWV0KSBjb25zb2xlLmxvZyhgUHJlcGFyaW5nIHZlcmlmaWVkIG5hdGl2ZSB0b29scyAoJHthcmdzLnNsaWNlKDIpLmpvaW4oXCIgXCIpfSkuLi5gKTtcbiAgICBjb25zdCBvdXRjb21lID0gYXdhaXQgcnVuT3duZWRDaGlsZChwcm9jZXNzLmV4ZWNQYXRoLCBbY2xpLCAuLi5hcmdzXSwge1xuICAgICAgY3dkOiByb290LFxuICAgICAgZW52OiBxdWlldCA/IHsgLi4uZW52aXJvbm1lbnQsIFdPUktCRU5DSF9JTUFHRV9UT09MX1BST0dSRVNTOiBcIjFcIiB9IDogZW52aXJvbm1lbnQsXG4gICAgICBzaWduYWw6IGNhbmNlbGxhdGlvbi5zaWduYWwsXG4gICAgICAuLi4ocXVpZXRcbiAgICAgICAgPyB7XG4gICAgICAgICAgICBvdXRwdXQ6IChzdGRvdXQ6IE5vZGVKUy5SZWFkYWJsZVN0cmVhbSwgc3RkZXJyOiBOb2RlSlMuUmVhZGFibGVTdHJlYW0pID0+IHtcbiAgICAgICAgICAgICAgY29uc3QgcmVwb3J0ID0gaW1hZ2VUb29sUmVhZGVyKCh0b29sLCBwaGFzZSkgPT5cbiAgICAgICAgICAgICAgICBwcm9jZXNzLnN0ZGVyci53cml0ZShpbWFnZVRvb2xNYXJrZXIodG9vbCwgcGhhc2UpICsgXCJcXG5cIiksXG4gICAgICAgICAgICAgICk7XG4gICAgICAgICAgICAgIHN0ZGVyci5vbihcImRhdGFcIiwgKGNodW5rOiBCdWZmZXIpID0+IHtcbiAgICAgICAgICAgICAgICByZXBvcnQoY2h1bmsudG9TdHJpbmcoXCJ1dGY4XCIpKTtcbiAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICAgIGZvciAoY29uc3Qgc3RyZWFtIG9mIFtzdGRvdXQsIHN0ZGVycl0pXG4gICAgICAgICAgICAgICAgc3RyZWFtLm9uKFwiZGF0YVwiLCAoY2h1bms6IEJ1ZmZlcikgPT4ge1xuICAgICAgICAgICAgICAgICAgdG90YWwgKz0gY2h1bmsubGVuZ3RoO1xuICAgICAgICAgICAgICAgICAgdGFpbCA9IEJ1ZmZlci5jb25jYXQoW3RhaWwsIGNodW5rXSkuc3ViYXJyYXkoLTY0ICogMTAyNCk7XG4gICAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH1cbiAgICAgICAgOiB7fSksXG4gICAgfSk7XG4gICAgY29uc3QgZmFpbHVyZSA9IHByb2Nlc3NGYWlsdXJlKFwiaW1hZ2UgcHJlcGFyYXRpb25cIiwgb3V0Y29tZSk7XG4gICAgaWYgKGZhaWx1cmUpIHtcbiAgICAgIGlmIChxdWlldClcbiAgICAgICAgY29uc29sZS5lcnJvcihgJHt0b3RhbCA+IHRhaWwubGVuZ3RoID8gXCJFYXJsaWVyIHByZXBhcmF0aW9uIG91dHB1dCBvbWl0dGVkLlxcblwiIDogXCJcIn0ke3RhaWwudG9TdHJpbmcoXCJ1dGY4XCIpfWApO1xuICAgICAgdGhyb3cgZmFpbHVyZTtcbiAgICB9XG4gIH1cbiAgYXN5bmMgZnVuY3Rpb24gcXVlcnkoYXJnczogc3RyaW5nW10pIHtcbiAgICBjb25zdCByZXN1bHQgPSBhd2FpdCBjYXB0dXJlT3duZWRDaGlsZChcbiAgICAgIHByb2Nlc3MuZXhlY1BhdGgsXG4gICAgICBbY2xpLCAuLi5hcmdzXSxcbiAgICAgIHsgY3dkOiByb290LCBlbnY6IGVudmlyb25tZW50LCBzaWduYWw6IGNhbmNlbGxhdGlvbi5zaWduYWwgfSxcbiAgICAgIDE2ICogMTAyNCAqIDEwMjQsXG4gICAgKTtcbiAgICBjb25zdCBmYWlsdXJlID0gcHJvY2Vzc0ZhaWx1cmUoXCJwcmVwYXJhdGlvbiBtZXRhZGF0YVwiLCByZXN1bHQsIHJlc3VsdCk7XG4gICAgaWYgKGZhaWx1cmUpIHRocm93IGZhaWx1cmU7XG4gICAgcmV0dXJuIHJlc3VsdC5zdGRvdXQ7XG4gIH1cbiAgY29uc3QgcGF0aHMgPSBhc3luYyAoc2VsZWN0ZWRQYXRoczogc3RyaW5nW10pID0+IHtcbiAgICBjb25zdCB2YWx1ZXMgPSBzdHJpbmdzKFxuICAgICAgSlNPTi5wYXJzZShhd2FpdCBxdWVyeShbXCJpbWFnZS1yb290c1wiLCAuLi5zZWxlY3RlZFBhdGhzLmZsYXRNYXAoKHBhdGgpID0+IFtcIi0tcGF0aFwiLCBwYXRoXSldKSksXG4gICAgICBcIkludmFsaWQgaW1hZ2UgbGFuZ3VhZ2Ugcm9vdHNcIixcbiAgICApO1xuICAgIGlmICghdmFsdWVzLmxlbmd0aCkgdGhyb3cgbmV3IEVycm9yKFwiSW1hZ2UgcHJlcGFyYXRpb24gbmVlZHMgcmVnaXN0ZXJlZCBsYW5ndWFnZSByb290c1wiKTtcbiAgICByZXR1cm4gdmFsdWVzO1xuICB9O1xuICByZXR1cm4geyByb290LCBjbGksIGNhbmNlbGxhdGlvbiwgcnVuLCBxdWVyeSwgcGF0aHMgfTtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIGluc3RhbGxJbWFnZVRvb2xzKFxuICB7IHJ1biwgcXVlcnkgfTogUmV0dXJuVHlwZTx0eXBlb2Ygb3BlbkltYWdlUHJlcGFyYXRpb24+LFxuICBwYXRoczogc3RyaW5nW10sXG4gIHRvb2xjaGFpbj86IHN0cmluZyxcbiAgc2tpcENJVG9vbGNoYWlucyA9IGZhbHNlLFxuKTogUHJvbWlzZTx2b2lkPiB7XG4gIGNvbnN0IHRvb2xjaGFpbkFyZ3MgPSB0b29sY2hhaW4gPyBbXCItLXRvb2xjaGFpblwiLCB0b29sY2hhaW5dIDogW107XG4gIGZvciAoY29uc3QgcGF0aCBvZiBwYXRocykgYXdhaXQgcnVuKFtcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tcGF0aFwiLCBwYXRoLCAuLi50b29sY2hhaW5BcmdzLCBcIi0tZXhjbHVkZS10b29sXCIsIFwibWlyaVwiXSk7XG4gIC8vIE9wdGlvbmFsIENJIHRvb2wgdmFyaWFudHMgY29udHJpYnV0ZSBTREtzLCBidXQgQ0kgZG9lcyBub3Qgc2VsZWN0IGltYWdlIHJvb3RzIG9yIHZlcmlmaWNhdGlvbiBzdWl0ZXMuXG4gIGlmICghdG9vbGNoYWluICYmICFza2lwQ0lUb29sY2hhaW5zKSB7XG4gICAgY29uc3QgbWF0cml4ID0gcmVjb3JkKEpTT04ucGFyc2UoYXdhaXQgcXVlcnkoW1wiY2hlY2tcIiwgXCJtYXRyaXhcIl0pKSwgXCJJbnZhbGlkIGNoZWNrIG1hdHJpeFwiKTtcbiAgICBjb25zdCBpbmNsdWRlID0gcmVjb3JkKG1hdHJpeC5uYXRpdmUsIFwiTWlzc2luZyBuYXRpdmUgbWF0cml4XCIpLmluY2x1ZGU7XG4gICAgaWYgKCFBcnJheS5pc0FycmF5KGluY2x1ZGUpKSB0aHJvdyBuZXcgRXJyb3IoXCJNaXNzaW5nIG5hdGl2ZSBtYXRyaXggZW50cmllc1wiKTtcbiAgICBjb25zdCBvcGVyYXRpbmdTeXN0ZW0gPVxuICAgICAgcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJkYXJ3aW5cIiA/IFwibWFjb3NcIiA6IHByb2Nlc3MucGxhdGZvcm0gPT09IFwid2luMzJcIiA/IFwid2luZG93c1wiIDogcHJvY2Vzcy5wbGF0Zm9ybTtcbiAgICBjb25zdCBlbnRyaWVzID0gaW5jbHVkZVxuICAgICAgLm1hcCgodmFsdWU6IHVua25vd24pID0+IHJlY29yZCh2YWx1ZSwgXCJJbnZhbGlkIG1hdHJpeCBlbnRyeVwiKSlcbiAgICAgIC5maWx0ZXIoXG4gICAgICAgIChlbnRyeSkgPT5cbiAgICAgICAgICBlbnRyeS5vcyA9PT0gb3BlcmF0aW5nU3lzdGVtICYmIGVudHJ5LmFyY2hpdGVjdHVyZSA9PT0gcHJvY2Vzcy5hcmNoICYmIHBhdGhzLmluY2x1ZGVzKFN0cmluZyhlbnRyeS5wYXRoKSksXG4gICAgICApO1xuICAgIGZvciAoY29uc3QgbmFtZSBvZiBbXG4gICAgICAuLi5uZXcgU2V0KGVudHJpZXMuZmxhdE1hcCgoZW50cnkpID0+IChlbnRyeS50b29sY2hhaW4gPyBbc3RyaW5nKGVudHJ5LnRvb2xjaGFpbiwgXCJJbnZhbGlkIHRvb2xjaGFpblwiKV0gOiBbXSkpKSxcbiAgICBdKVxuICAgICAgYXdhaXQgcnVuKFtcInRvb2xzXCIsIFwiaW5zdGFsbFwiLCBcIi0tdG9vbGNoYWluXCIsIG5hbWUsIFwiLS1leGNsdWRlLXRvb2xcIiwgXCJtaXJpXCJdKTtcbiAgfVxufVxuXG5pZiAoaXNNYWluU2NyaXB0KGltcG9ydC5tZXRhLnVybCkpIHtcbiAgY29uc3QgcHJlcGFyYXRpb24gPSBvcGVuSW1hZ2VQcmVwYXJhdGlvbih0cnVlKTtcbiAgdHJ5IHtcbiAgICBhd2FpdCBwcmVwYXJhdGlvbi5ydW4oW1wicHJvamVjdFwiLCBcImFkZFwiLCBwcmVwYXJhdGlvbi5yb290XSk7XG4gICAgYXdhaXQgaW5zdGFsbEltYWdlVG9vbHMocHJlcGFyYXRpb24sIGF3YWl0IHByZXBhcmF0aW9uLnBhdGhzKFtdKSk7XG4gIH0gZmluYWxseSB7XG4gICAgcHJlcGFyYXRpb24uY2FuY2VsbGF0aW9uLmNsb3NlKCk7XG4gIH1cbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsUUFBUSxRQUFRLGVBQWU7QUFDeEMsU0FBUyxlQUFlLG1CQUFtQiwyQkFBMkI7QUFDdEUsU0FBUyxzQkFBc0I7QUFDL0IsU0FBUyxNQUFNLGVBQWU7QUFDOUIsU0FBUyxvQkFBb0I7QUFDN0IsU0FBUyxpQkFBaUIsdUJBQXVCO0FBRTFDLFNBQVMscUJBQXFCLFlBQXFCO0FBQ3hELFFBQU0sZUFBZSxRQUFRLFlBQVksU0FBUyxJQUFJO0FBQ3RELFFBQU0sT0FBTyxRQUFRLFFBQVEsSUFBSSwwQkFBMEIsUUFBUSxJQUFJLENBQUM7QUFDeEUsUUFBTSxNQUFNLEtBQUssY0FBYyxtQkFBbUI7QUFDbEQsUUFBTSxjQUFjLEVBQUUsR0FBRyxRQUFRLEtBQUssd0JBQXdCLE1BQU0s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
