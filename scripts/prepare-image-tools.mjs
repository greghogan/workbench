// Generated from prepare-image-tools.mts; edit the TypeScript source.
import { record, string, strings } from "../app/src/core/runtime/values.mjs";
import { runOwnedChild, captureOwnedChild, processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { processFailure } from "../app/src/core/runtime/process-outcome.mjs";
import { join, resolve } from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
async function installImageTools({ run, query }, paths, toolchain, skipCIToolchains = false, output) {
  const scratch = output ? mkdtempSync(join(tmpdir(), "workbench-image-installations-")) : void 0;
  const installed = /* @__PURE__ */ new Set();
  const install = async (args) => {
    const receipt = scratch && join(scratch, "installed.json");
    await run([
      "tools",
      "install",
      ...args,
      "--exclude-tool",
      "miri",
      ...receipt ? ["--image-installations", receipt] : []
    ]);
    if (receipt) {
      for (const path of strings(JSON.parse(readFileSync(receipt, "utf8")), "Invalid prepared installations"))
        installed.add(path);
      rmSync(receipt);
    }
  };
  try {
    const toolchainArgs = toolchain ? ["--toolchain", toolchain] : [];
    for (const path of paths) await install(["--path", path, ...toolchainArgs]);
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
        await install(["--toolchain", name]);
    }
    if (output) writeFileSync(output, JSON.stringify([...installed].sort()), { flag: "wx", mode: 384 });
  } finally {
    if (scratch) rmSync(scratch, { recursive: true });
  }
}
if (isMainScript(import.meta.url)) {
  const preparation = openImagePreparation(true);
  try {
    await preparation.run(["project", "add", preparation.root]);
    await installImageTools(preparation, await preparation.paths([]), void 0, false, process.argv[2]);
  } finally {
    preparation.cancellation.close();
  }
}
export {
  installImageTools,
  openImagePreparation
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInByZXBhcmUtaW1hZ2UtdG9vbHMubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHJlY29yZCwgc3RyaW5nLCBzdHJpbmdzIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IHJ1bk93bmVkQ2hpbGQsIGNhcHR1cmVPd25lZENoaWxkLCBwcm9jZXNzQ2FuY2VsbGF0aW9uIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL293bmVkLWNoaWxkLm1qc1wiO1xuaW1wb3J0IHsgcHJvY2Vzc0ZhaWx1cmUgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvcHJvY2Vzcy1vdXRjb21lLm1qc1wiO1xuaW1wb3J0IHsgam9pbiwgcmVzb2x2ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IG1rZHRlbXBTeW5jLCByZWFkRmlsZVN5bmMsIHJtU3luYywgd3JpdGVGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tIFwibm9kZTpvc1wiO1xuaW1wb3J0IHsgaXNNYWluU2NyaXB0IH0gZnJvbSBcIi4vc2NyaXB0LWVudHJ5Lm1qc1wiO1xuaW1wb3J0IHsgaW1hZ2VUb29sTWFya2VyLCBpbWFnZVRvb2xSZWFkZXIgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL2FydGlmYWN0cy9pbWFnZS10b29sLXByb2dyZXNzLm1qc1wiO1xuXG5leHBvcnQgZnVuY3Rpb24gb3BlbkltYWdlUHJlcGFyYXRpb24ocXVpZXRUb29sczogYm9vbGVhbikge1xuICBjb25zdCBkaXN0cmlidXRpb24gPSByZXNvbHZlKGltcG9ydC5tZXRhLmRpcm5hbWUsIFwiLi5cIik7XG4gIGNvbnN0IHJvb3QgPSByZXNvbHZlKHByb2Nlc3MuZW52LldPUktCRU5DSF9QUk9KRUNUX1JPT1QgPz8gcHJvY2Vzcy5jd2QoKSk7XG4gIGNvbnN0IGNsaSA9IGpvaW4oZGlzdHJpYnV0aW9uLCBcImJpbi93b3JrYmVuY2gubWpzXCIpO1xuICBjb25zdCBlbnZpcm9ubWVudCA9IHsgLi4ucHJvY2Vzcy5lbnYsIFdPUktCRU5DSF9QUk9KRUNUX1JPT1Q6IHJvb3QsIFdPUktCRU5DSF9ESVNUUklCVVRJT05fUk9PVDogZGlzdHJpYnV0aW9uIH07XG4gIGNvbnN0IGNhbmNlbGxhdGlvbiA9IHByb2Nlc3NDYW5jZWxsYXRpb24oKTtcbiAgYXN5bmMgZnVuY3Rpb24gcnVuKGFyZ3M6IHN0cmluZ1tdKSB7XG4gICAgY29uc3QgcXVpZXQgPSBxdWlldFRvb2xzICYmIGFyZ3NbMF0gPT09IFwidG9vbHNcIiAmJiBhcmdzWzFdID09PSBcImluc3RhbGxcIjtcbiAgICBsZXQgdGFpbCA9IEJ1ZmZlci5hbGxvYygwKSxcbiAgICAgIHRvdGFsID0gMDtcbiAgICBpZiAocXVpZXQpIGNvbnNvbGUubG9nKGBQcmVwYXJpbmcgdmVyaWZpZWQgbmF0aXZlIHRvb2xzICgke2FyZ3Muc2xpY2UoMikuam9pbihcIiBcIil9KS4uLmApO1xuICAgIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBydW5Pd25lZENoaWxkKHByb2Nlc3MuZXhlY1BhdGgsIFtjbGksIC4uLmFyZ3NdLCB7XG4gICAgICBjd2Q6IHJvb3QsXG4gICAgICBlbnY6IHF1aWV0ID8geyAuLi5lbnZpcm9ubWVudCwgV09SS0JFTkNIX0lNQUdFX1RPT0xfUFJPR1JFU1M6IFwiMVwiIH0gOiBlbnZpcm9ubWVudCxcbiAgICAgIHNpZ25hbDogY2FuY2VsbGF0aW9uLnNpZ25hbCxcbiAgICAgIC4uLihxdWlldFxuICAgICAgICA/IHtcbiAgICAgICAgICAgIG91dHB1dDogKHN0ZG91dDogTm9kZUpTLlJlYWRhYmxlU3RyZWFtLCBzdGRlcnI6IE5vZGVKUy5SZWFkYWJsZVN0cmVhbSkgPT4ge1xuICAgICAgICAgICAgICBjb25zdCByZXBvcnQgPSBpbWFnZVRvb2xSZWFkZXIoKHRvb2wsIHBoYXNlKSA9PlxuICAgICAgICAgICAgICAgIHByb2Nlc3Muc3RkZXJyLndyaXRlKGltYWdlVG9vbE1hcmtlcih0b29sLCBwaGFzZSkgKyBcIlxcblwiKSxcbiAgICAgICAgICAgICAgKTtcbiAgICAgICAgICAgICAgc3RkZXJyLm9uKFwiZGF0YVwiLCAoY2h1bms6IEJ1ZmZlcikgPT4ge1xuICAgICAgICAgICAgICAgIHJlcG9ydChjaHVuay50b1N0cmluZyhcInV0ZjhcIikpO1xuICAgICAgICAgICAgICB9KTtcbiAgICAgICAgICAgICAgZm9yIChjb25zdCBzdHJlYW0gb2YgW3N0ZG91dCwgc3RkZXJyXSlcbiAgICAgICAgICAgICAgICBzdHJlYW0ub24oXCJkYXRhXCIsIChjaHVuazogQnVmZmVyKSA9PiB7XG4gICAgICAgICAgICAgICAgICB0b3RhbCArPSBjaHVuay5sZW5ndGg7XG4gICAgICAgICAgICAgICAgICB0YWlsID0gQnVmZmVyLmNvbmNhdChbdGFpbCwgY2h1bmtdKS5zdWJhcnJheSgtNjQgKiAxMDI0KTtcbiAgICAgICAgICAgICAgICB9KTtcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgfVxuICAgICAgICA6IHt9KSxcbiAgICB9KTtcbiAgICBjb25zdCBmYWlsdXJlID0gcHJvY2Vzc0ZhaWx1cmUoXCJpbWFnZSBwcmVwYXJhdGlvblwiLCBvdXRjb21lKTtcbiAgICBpZiAoZmFpbHVyZSkge1xuICAgICAgaWYgKHF1aWV0KVxuICAgICAgICBjb25zb2xlLmVycm9yKGAke3RvdGFsID4gdGFpbC5sZW5ndGggPyBcIkVhcmxpZXIgcHJlcGFyYXRpb24gb3V0cHV0IG9taXR0ZWQuXFxuXCIgOiBcIlwifSR7dGFpbC50b1N0cmluZyhcInV0ZjhcIil9YCk7XG4gICAgICB0aHJvdyBmYWlsdXJlO1xuICAgIH1cbiAgfVxuICBhc3luYyBmdW5jdGlvbiBxdWVyeShhcmdzOiBzdHJpbmdbXSkge1xuICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGNhcHR1cmVPd25lZENoaWxkKFxuICAgICAgcHJvY2Vzcy5leGVjUGF0aCxcbiAgICAgIFtjbGksIC4uLmFyZ3NdLFxuICAgICAgeyBjd2Q6IHJvb3QsIGVudjogZW52aXJvbm1lbnQsIHNpZ25hbDogY2FuY2VsbGF0aW9uLnNpZ25hbCB9LFxuICAgICAgMTYgKiAxMDI0ICogMTAyNCxcbiAgICApO1xuICAgIGNvbnN0IGZhaWx1cmUgPSBwcm9jZXNzRmFpbHVyZShcInByZXBhcmF0aW9uIG1ldGFkYXRhXCIsIHJlc3VsdCwgcmVzdWx0KTtcbiAgICBpZiAoZmFpbHVyZSkgdGhyb3cgZmFpbHVyZTtcbiAgICByZXR1cm4gcmVzdWx0LnN0ZG91dDtcbiAgfVxuICBjb25zdCBwYXRocyA9IGFzeW5jIChzZWxlY3RlZFBhdGhzOiBzdHJpbmdbXSkgPT4ge1xuICAgIGNvbnN0IHZhbHVlcyA9IHN0cmluZ3MoXG4gICAgICBKU09OLnBhcnNlKGF3YWl0IHF1ZXJ5KFtcImltYWdlLXJvb3RzXCIsIC4uLnNlbGVjdGVkUGF0aHMuZmxhdE1hcCgocGF0aCkgPT4gW1wiLS1wYXRoXCIsIHBhdGhdKV0pKSxcbiAgICAgIFwiSW52YWxpZCBpbWFnZSBsYW5ndWFnZSByb290c1wiLFxuICAgICk7XG4gICAgaWYgKCF2YWx1ZXMubGVuZ3RoKSB0aHJvdyBuZXcgRXJyb3IoXCJJbWFnZSBwcmVwYXJhdGlvbiBuZWVkcyByZWdpc3RlcmVkIGxhbmd1YWdlIHJvb3RzXCIpO1xuICAgIHJldHVybiB2YWx1ZXM7XG4gIH07XG4gIHJldHVybiB7IHJvb3QsIGNsaSwgY2FuY2VsbGF0aW9uLCBydW4sIHF1ZXJ5LCBwYXRocyB9O1xufVxuXG5leHBvcnQgYXN5bmMgZnVuY3Rpb24gaW5zdGFsbEltYWdlVG9vbHMoXG4gIHsgcnVuLCBxdWVyeSB9OiBSZXR1cm5UeXBlPHR5cGVvZiBvcGVuSW1hZ2VQcmVwYXJhdGlvbj4sXG4gIHBhdGhzOiBzdHJpbmdbXSxcbiAgdG9vbGNoYWluPzogc3RyaW5nLFxuICBza2lwQ0lUb29sY2hhaW5zID0gZmFsc2UsXG4gIG91dHB1dD86IHN0cmluZyxcbik6IFByb21pc2U8dm9pZD4ge1xuICBjb25zdCBzY3JhdGNoID0gb3V0cHV0ID8gbWtkdGVtcFN5bmMoam9pbih0bXBkaXIoKSwgXCJ3b3JrYmVuY2gtaW1hZ2UtaW5zdGFsbGF0aW9ucy1cIikpIDogdW5kZWZpbmVkO1xuICBjb25zdCBpbnN0YWxsZWQgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgY29uc3QgaW5zdGFsbCA9IGFzeW5jIChhcmdzOiBzdHJpbmdbXSkgPT4ge1xuICAgIGNvbnN0IHJlY2VpcHQgPSBzY3JhdGNoICYmIGpvaW4oc2NyYXRjaCwgXCJpbnN0YWxsZWQuanNvblwiKTtcbiAgICBhd2FpdCBydW4oW1xuICAgICAgXCJ0b29sc1wiLFxuICAgICAgXCJpbnN0YWxsXCIsXG4gICAgICAuLi5hcmdzLFxuICAgICAgXCItLWV4Y2x1ZGUtdG9vbFwiLFxuICAgICAgXCJtaXJpXCIsXG4gICAgICAuLi4ocmVjZWlwdCA/IFtcIi0taW1hZ2UtaW5zdGFsbGF0aW9uc1wiLCByZWNlaXB0XSA6IFtdKSxcbiAgICBdKTtcbiAgICBpZiAocmVjZWlwdCkge1xuICAgICAgZm9yIChjb25zdCBwYXRoIG9mIHN0cmluZ3MoSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMocmVjZWlwdCwgXCJ1dGY4XCIpKSwgXCJJbnZhbGlkIHByZXBhcmVkIGluc3RhbGxhdGlvbnNcIikpXG4gICAgICAgIGluc3RhbGxlZC5hZGQocGF0aCk7XG4gICAgICBybVN5bmMocmVjZWlwdCk7XG4gICAgfVxuICB9O1xuICB0cnkge1xuICAgIGNvbnN0IHRvb2xjaGFpbkFyZ3MgPSB0b29sY2hhaW4gPyBbXCItLXRvb2xjaGFpblwiLCB0b29sY2hhaW5dIDogW107XG4gICAgZm9yIChjb25zdCBwYXRoIG9mIHBhdGhzKSBhd2FpdCBpbnN0YWxsKFtcIi0tcGF0aFwiLCBwYXRoLCAuLi50b29sY2hhaW5BcmdzXSk7XG4gICAgLy8gT3B0aW9uYWwgQ0kgdG9vbCB2YXJpYW50cyBjb250cmlidXRlIFNES3MsIGJ1dCBDSSBkb2VzIG5vdCBzZWxlY3QgaW1hZ2Ugcm9vdHMgb3IgdmVyaWZpY2F0aW9uIHN1aXRlcy5cbiAgICBpZiAoIXRvb2xjaGFpbiAmJiAhc2tpcENJVG9vbGNoYWlucykge1xuICAgICAgY29uc3QgbWF0cml4ID0gcmVjb3JkKEpTT04ucGFyc2UoYXdhaXQgcXVlcnkoW1wiY2hlY2tcIiwgXCJtYXRyaXhcIl0pKSwgXCJJbnZhbGlkIGNoZWNrIG1hdHJpeFwiKTtcbiAgICAgIGNvbnN0IGluY2x1ZGUgPSByZWNvcmQobWF0cml4Lm5hdGl2ZSwgXCJNaXNzaW5nIG5hdGl2ZSBtYXRyaXhcIikuaW5jbHVkZTtcbiAgICAgIGlmICghQXJyYXkuaXNBcnJheShpbmNsdWRlKSkgdGhyb3cgbmV3IEVycm9yKFwiTWlzc2luZyBuYXRpdmUgbWF0cml4IGVudHJpZXNcIik7XG4gICAgICBjb25zdCBvcGVyYXRpbmdTeXN0ZW0gPVxuICAgICAgICBwcm9jZXNzLnBsYXRmb3JtID09PSBcImRhcndpblwiID8gXCJtYWNvc1wiIDogcHJvY2Vzcy5wbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiID8gXCJ3aW5kb3dzXCIgOiBwcm9jZXNzLnBsYXRmb3JtO1xuICAgICAgY29uc3QgZW50cmllcyA9IGluY2x1ZGVcbiAgICAgICAgLm1hcCgodmFsdWU6IHVua25vd24pID0+IHJlY29yZCh2YWx1ZSwgXCJJbnZhbGlkIG1hdHJpeCBlbnRyeVwiKSlcbiAgICAgICAgLmZpbHRlcihcbiAgICAgICAgICAoZW50cnkpID0+XG4gICAgICAgICAgICBlbnRyeS5vcyA9PT0gb3BlcmF0aW5nU3lzdGVtICYmIGVudHJ5LmFyY2hpdGVjdHVyZSA9PT0gcHJvY2Vzcy5hcmNoICYmIHBhdGhzLmluY2x1ZGVzKFN0cmluZyhlbnRyeS5wYXRoKSksXG4gICAgICAgICk7XG4gICAgICBmb3IgKGNvbnN0IG5hbWUgb2YgW1xuICAgICAgICAuLi5uZXcgU2V0KGVudHJpZXMuZmxhdE1hcCgoZW50cnkpID0+IChlbnRyeS50b29sY2hhaW4gPyBbc3RyaW5nKGVudHJ5LnRvb2xjaGFpbiwgXCJJbnZhbGlkIHRvb2xjaGFpblwiKV0gOiBbXSkpKSxcbiAgICAgIF0pXG4gICAgICAgIGF3YWl0IGluc3RhbGwoW1wiLS10b29sY2hhaW5cIiwgbmFtZV0pO1xuICAgIH1cbiAgICBpZiAob3V0cHV0KSB3cml0ZUZpbGVTeW5jKG91dHB1dCwgSlNPTi5zdHJpbmdpZnkoWy4uLmluc3RhbGxlZF0uc29ydCgpKSwgeyBmbGFnOiBcInd4XCIsIG1vZGU6IDBvNjAwIH0pO1xuICB9IGZpbmFsbHkge1xuICAgIGlmIChzY3JhdGNoKSBybVN5bmMoc2NyYXRjaCwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gIH1cbn1cblxuaWYgKGlzTWFpblNjcmlwdChpbXBvcnQubWV0YS51cmwpKSB7XG4gIGNvbnN0IHByZXBhcmF0aW9uID0gb3BlbkltYWdlUHJlcGFyYXRpb24odHJ1ZSk7XG4gIHRyeSB7XG4gICAgYXdhaXQgcHJlcGFyYXRpb24ucnVuKFtcInByb2plY3RcIiwgXCJhZGRcIiwgcHJlcGFyYXRpb24ucm9vdF0pO1xuICAgIGF3YWl0IGluc3RhbGxJbWFnZVRvb2xzKHByZXBhcmF0aW9uLCBhd2FpdCBwcmVwYXJhdGlvbi5wYXRocyhbXSksIHVuZGVmaW5lZCwgZmFsc2UsIHByb2Nlc3MuYXJndlsyXSk7XG4gIH0gZmluYWxseSB7XG4gICAgcHJlcGFyYXRpb24uY2FuY2VsbGF0aW9uLmNsb3NlKCk7XG4gIH1cbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsUUFBUSxRQUFRLGVBQWU7QUFDeEMsU0FBUyxlQUFlLG1CQUFtQiwyQkFBMkI7QUFDdEUsU0FBUyxzQkFBc0I7QUFDL0IsU0FBUyxNQUFNLGVBQWU7QUFDOUIsU0FBUyxhQUFhLGNBQWMsUUFBUSxxQkFBcUI7QUFDakUsU0FBUyxjQUFjO0FBQ3ZCLFNBQVMsb0JBQW9CO0FBQzdCLFNBQVMsaUJBQWlCLHVCQUF1QjtBQUUxQyxTQUFTLHFCQUFxQixZQUFxQjtBQUN4RCxRQUFNLGVBQWUsUUFBUSxZQUFZLFNBQVMsSUFBSTtBQUN0RCxRQUFNLE9BQU8sUUFBUSxRQUFRLElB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
