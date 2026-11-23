// Generated from package-managed.mts; edit the TypeScript source.
import { isMainScript } from "./script-entry.mjs";
import { capturedText, record, required } from "../app/src/core/runtime/values.mjs";
import { guixChannelFile } from "../app/src/core/execution/environments/managed/managed-contract.mjs";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, openSync, closeSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { builderCPUArguments, cpuBudget } from "../app/src/core/execution/checks/cpu-budget.mjs";
function prepareManagedPackage(builder, output = process.env.WORKBENCH_RELEASE_OUTPUT, source = resolve(".")) {
  if (!output || !["nix", "guix"].includes(builder)) throw new Error("Use a configured Nix or Guix release profile");
  mkdirSync(output, { recursive: true });
  const cpus = cpuBudget();
  const env = { ...process.env };
  delete env.GUIX_BUILD_OPTIONS;
  function run(command, args, stdout = "inherit") {
    const options = {
      env,
      cwd: source,
      stdio: [stdout === "pipe" ? "ignore" : "inherit", stdout, "inherit"],
      encoding: "utf8",
      shell: false
    };
    const child = spawnSync(command, args, options);
    if (child.error || child.status !== 0)
      throw new Error(`${command} failed: ${String(child.error ?? (child.stderr || child.status))}`);
    return capturedText(child.stdout).trim();
  }
  function storePath(value, prefix) {
    if (!new RegExp(`^/${prefix}/store/[a-z0-9]{32}-[A-Za-z0-9+._-]+$`).test(value))
      throw new Error(`Expected one immutable ${prefix} package output: ${value}`);
    return value;
  }
  const check = record(
    JSON.parse(readFileSync(join(source, "managed-release-check.json"), "utf8")),
    "Invalid managed release check"
  );
  let packagePath;
  if (builder === "guix") {
    const preparedGuix = process.env.WORKBENCH_RELEASE_GUIX;
    const guix = preparedGuix ?? "guix";
    const arguments_ = preparedGuix ? [] : [
      "time-machine",
      "-C",
      guixChannelFile(process.env.WORKBENCH_PROJECT_ROOT ?? source, source),
      ...builderCPUArguments("guix", cpus),
      "--"
    ];
    packagePath = storePath(
      run(guix, [...arguments_, "build", ...builderCPUArguments("guix", cpus), "-f", "package.scm"], "pipe"),
      "gnu"
    );
    const pack = storePath(
      run(
        guix,
        [
          ...arguments_,
          "pack",
          ...builderCPUArguments("guix", cpus),
          "-RR",
          "--compression=gzip",
          ...check.site ? [] : ["-S", "/bin=bin"],
          "-m",
          "release-manifest.scm"
        ],
        "pipe"
      ),
      "gnu"
    );
    copyFileSync(pack, join(output, "package.tar.gz"));
  } else {
    packagePath = storePath(
      run(
        "nix",
        [
          ...builderCPUArguments("nix", cpus),
          "--extra-experimental-features",
          "nix-command flakes",
          "build",
          "--no-update-lock-file",
          "--no-link",
          "--print-out-paths",
          `path:${pathToFileURL(source).pathname}#default`
        ],
        "pipe"
      ),
      "nix"
    );
    const paths = run("nix-store", ["--query", "--requisites", packagePath], "pipe").split(/\r?\n/).map((path) => storePath(path, "nix"));
    if (!paths.includes(packagePath)) throw new Error("Nix closure does not contain the selected package");
    const archive = openSync(join(output, "closure.nar"), "w");
    try {
      run("nix-store", ["--export", ...paths], archive);
    } finally {
      closeSync(archive);
    }
  }
  mkdirSync(output, { recursive: true });
  writeFileSync(
    join(output, "managed-release.json"),
    JSON.stringify({ version: 1, builder, package: packagePath, check }, null, 2) + "\n"
  );
  console.log(`Prepared ${builder} package ${basename(packagePath)}`);
}
if (isMainScript(import.meta.url))
  prepareManagedPackage(required(process.argv[2], "Missing managed builder"), process.argv[3], process.argv[4]);
export {
  prepareManagedPackage
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInBhY2thZ2UtbWFuYWdlZC5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgaXNNYWluU2NyaXB0IH0gZnJvbSBcIi4vc2NyaXB0LWVudHJ5Lm1qc1wiO1xuaW1wb3J0IHsgY2FwdHVyZWRUZXh0LCByZWNvcmQsIHJlcXVpcmVkIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9ydW50aW1lL3ZhbHVlcy5tanNcIjtcblxuaW1wb3J0IHsgZ3VpeENoYW5uZWxGaWxlIH0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vZW52aXJvbm1lbnRzL21hbmFnZWQvbWFuYWdlZC1jb250cmFjdC5tanNcIjtcbmltcG9ydCB7IHNwYXduU3luYywgdHlwZSBTcGF3blN5bmNPcHRpb25zV2l0aFN0cmluZ0VuY29kaW5nIH0gZnJvbSBcIm5vZGU6Y2hpbGRfcHJvY2Vzc1wiO1xuaW1wb3J0IHsgY29weUZpbGVTeW5jLCBta2RpclN5bmMsIHJlYWRGaWxlU3luYywgd3JpdGVGaWxlU3luYywgb3BlblN5bmMsIGNsb3NlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBiYXNlbmFtZSwgam9pbiwgcmVzb2x2ZSB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHBhdGhUb0ZpbGVVUkwgfSBmcm9tIFwibm9kZTp1cmxcIjtcbmltcG9ydCB7IGJ1aWxkZXJDUFVBcmd1bWVudHMsIGNwdUJ1ZGdldCB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2NoZWNrcy9jcHUtYnVkZ2V0Lm1qc1wiO1xuXG5leHBvcnQgZnVuY3Rpb24gcHJlcGFyZU1hbmFnZWRQYWNrYWdlKFxuICBidWlsZGVyOiBzdHJpbmcsXG4gIG91dHB1dCA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9SRUxFQVNFX09VVFBVVCxcbiAgc291cmNlID0gcmVzb2x2ZShcIi5cIiksXG4pIHtcbiAgaWYgKCFvdXRwdXQgfHwgIVtcIm5peFwiLCBcImd1aXhcIl0uaW5jbHVkZXMoYnVpbGRlcikpIHRocm93IG5ldyBFcnJvcihcIlVzZSBhIGNvbmZpZ3VyZWQgTml4IG9yIEd1aXggcmVsZWFzZSBwcm9maWxlXCIpO1xuICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgY29uc3QgY3B1cyA9IGNwdUJ1ZGdldCgpO1xuICBjb25zdCBlbnYgPSB7IC4uLnByb2Nlc3MuZW52IH07XG4gIGRlbGV0ZSBlbnYuR1VJWF9CVUlMRF9PUFRJT05TO1xuICBmdW5jdGlvbiBydW4oY29tbWFuZDogc3RyaW5nLCBhcmdzOiByZWFkb25seSBzdHJpbmdbXSwgc3Rkb3V0OiBcInBpcGVcIiB8IFwiaW5oZXJpdFwiIHwgbnVtYmVyID0gXCJpbmhlcml0XCIpIHtcbiAgICBjb25zdCBvcHRpb25zID0ge1xuICAgICAgZW52LFxuICAgICAgY3dkOiBzb3VyY2UsXG4gICAgICBzdGRpbzogW3N0ZG91dCA9PT0gXCJwaXBlXCIgPyBcImlnbm9yZVwiIDogXCJpbmhlcml0XCIsIHN0ZG91dCwgXCJpbmhlcml0XCJdLFxuICAgICAgZW5jb2Rpbmc6IFwidXRmOFwiLFxuICAgICAgc2hlbGw6IGZhbHNlLFxuICAgIH0gc2F0aXNmaWVzIFNwYXduU3luY09wdGlvbnNXaXRoU3RyaW5nRW5jb2Rpbmc7XG4gICAgY29uc3QgY2hpbGQgPSBzcGF3blN5bmMoY29tbWFuZCwgYXJncywgb3B0aW9ucyk7XG4gICAgaWYgKGNoaWxkLmVycm9yIHx8IGNoaWxkLnN0YXR1cyAhPT0gMClcbiAgICAgIHRocm93IG5ldyBFcnJvcihgJHtjb21tYW5kfSBmYWlsZWQ6ICR7U3RyaW5nKGNoaWxkLmVycm9yID8/IChjaGlsZC5zdGRlcnIgfHwgY2hpbGQuc3RhdHVzKSl9YCk7XG4gICAgcmV0dXJuIGNhcHR1cmVkVGV4dChjaGlsZC5zdGRvdXQpLnRyaW0oKTtcbiAgfVxuICBmdW5jdGlvbiBzdG9yZVBhdGgodmFsdWU6IHN0cmluZywgcHJlZml4OiBzdHJpbmcpIHtcbiAgICBpZiAoIW5ldyBSZWdFeHAoYF4vJHtwcmVmaXh9L3N0b3JlL1thLXowLTldezMyfS1bQS1aYS16MC05Ky5fLV0rJGApLnRlc3QodmFsdWUpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBFeHBlY3RlZCBvbmUgaW1tdXRhYmxlICR7cHJlZml4fSBwYWNrYWdlIG91dHB1dDogJHt2YWx1ZX1gKTtcbiAgICByZXR1cm4gdmFsdWU7XG4gIH1cbiAgY29uc3QgY2hlY2sgPSByZWNvcmQoXG4gICAgSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoam9pbihzb3VyY2UsIFwibWFuYWdlZC1yZWxlYXNlLWNoZWNrLmpzb25cIiksIFwidXRmOFwiKSksXG4gICAgXCJJbnZhbGlkIG1hbmFnZWQgcmVsZWFzZSBjaGVja1wiLFxuICApO1xuICBsZXQgcGFja2FnZVBhdGg7XG4gIGlmIChidWlsZGVyID09PSBcImd1aXhcIikge1xuICAgIGNvbnN0IHByZXBhcmVkR3VpeCA9IHByb2Nlc3MuZW52LldPUktCRU5DSF9SRUxFQVNFX0dVSVg7XG4gICAgY29uc3QgZ3VpeCA9IHByZXBhcmVkR3VpeCA/PyBcImd1aXhcIjtcbiAgICBjb25zdCBhcmd1bWVudHNfID0gcHJlcGFyZWRHdWl4XG4gICAgICA/IFtdXG4gICAgICA6IFtcbiAgICAgICAgICBcInRpbWUtbWFjaGluZVwiLFxuICAgICAgICAgIFwiLUNcIixcbiAgICAgICAgICBndWl4Q2hhbm5lbEZpbGUocHJvY2Vzcy5lbnYuV09SS0JFTkNIX1BST0pFQ1RfUk9PVCA/PyBzb3VyY2UsIHNvdXJjZSksXG4gICAgICAgICAgLi4uYnVpbGRlckNQVUFyZ3VtZW50cyhcImd1aXhcIiwgY3B1cyksXG4gICAgICAgICAgXCItLVwiLFxuICAgICAgICBdO1xuICAgIHBhY2thZ2VQYXRoID0gc3RvcmVQYXRoKFxuICAgICAgcnVuKGd1aXgsIFsuLi5hcmd1bWVudHNfLCBcImJ1aWxkXCIsIC4uLmJ1aWxkZXJDUFVBcmd1bWVudHMoXCJndWl4XCIsIGNwdXMpLCBcIi1mXCIsIFwicGFja2FnZS5zY21cIl0sIFwicGlwZVwiKSxcbiAgICAgIFwiZ251XCIsXG4gICAgKTtcbiAgICBjb25zdCBwYWNrID0gc3RvcmVQYXRoKFxuICAgICAgcnVuKFxuICAgICAgICBndWl4LFxuICAgICAgICBbXG4gICAgICAgICAgLi4uYXJndW1lbnRzXyxcbiAgICAgICAgICBcInBhY2tcIixcbiAgICAgICAgICAuLi5idWlsZGVyQ1BVQXJndW1lbnRzKFwiZ3VpeFwiLCBjcHVzKSxcbiAgICAgICAgICBcIi1SUlwiLFxuICAgICAgICAgIFwiLS1jb21wcmVzc2lvbj1nemlwXCIsXG4gICAgICAgICAgLi4uKGNoZWNrLnNpdGUgPyBbXSA6IFtcIi1TXCIsIFwiL2Jpbj1iaW5cIl0pLFxuICAgICAgICAgIFwiLW1cIixcbiAgICAgICAgICBcInJlbGVhc2UtbWFuaWZlc3Quc2NtXCIsXG4gICAgICAgIF0sXG4gICAgICAgIFwicGlwZVwiLFxuICAgICAgKSxcbiAgICAgIFwiZ251XCIsXG4gICAgKTtcbiAgICBjb3B5RmlsZVN5bmMocGFjaywgam9pbihvdXRwdXQsIFwicGFja2FnZS50YXIuZ3pcIikpO1xuICB9IGVsc2Uge1xuICAgIHBhY2thZ2VQYXRoID0gc3RvcmVQYXRoKFxuICAgICAgcnVuKFxuICAgICAgICBcIm5peFwiLFxuICAgICAgICBbXG4gICAgICAgICAgLi4uYnVpbGRlckNQVUFyZ3VtZW50cyhcIm5peFwiLCBjcHVzKSxcbiAgICAgICAgICBcIi0tZXh0cmEtZXhwZXJpbWVudGFsLWZlYXR1cmVzXCIsXG4gICAgICAgICAgXCJuaXgtY29tbWFuZCBmbGFrZXNcIixcbiAgICAgICAgICBcImJ1aWxkXCIsXG4gICAgICAgICAgXCItLW5vLXVwZGF0ZS1sb2NrLWZpbGVcIixcbiAgICAgICAgICBcIi0tbm8tbGlua1wiLFxuICAgICAgICAgIFwiLS1wcmludC1vdXQtcGF0aHNcIixcbiAgICAgICAgICBgcGF0aDoke3BhdGhUb0ZpbGVVUkwoc291cmNlKS5wYXRobmFtZX0jZGVmYXVsdGAsXG4gICAgICAgIF0sXG4gICAgICAgIFwicGlwZVwiLFxuICAgICAgKSxcbiAgICAgIFwibml4XCIsXG4gICAgKTtcbiAgICBjb25zdCBwYXRocyA9IHJ1bihcIm5peC1zdG9yZVwiLCBbXCItLXF1ZXJ5XCIsIFwiLS1yZXF1aXNpdGVzXCIsIHBhY2thZ2VQYXRoXSwgXCJwaXBlXCIpXG4gICAgICAuc3BsaXQoL1xccj9cXG4vKVxuICAgICAgLm1hcCgocGF0aCkgPT4gc3RvcmVQYXRoKHBhdGgsIFwibml4XCIpKTtcbiAgICBpZiAoIXBhdGhzLmluY2x1ZGVzKHBhY2thZ2VQYXRoKSkgdGhyb3cgbmV3IEVycm9yKFwiTml4IGNsb3N1cmUgZG9lcyBub3QgY29udGFpbiB0aGUgc2VsZWN0ZWQgcGFja2FnZVwiKTtcbiAgICBjb25zdCBhcmNoaXZlID0gb3BlblN5bmMoam9pbihvdXRwdXQsIFwiY2xvc3VyZS5uYXJcIiksIFwid1wiKTtcbiAgICB0cnkge1xuICAgICAgcnVuKFwibml4LXN0b3JlXCIsIFtcIi0tZXhwb3J0XCIsIC4uLnBhdGhzXSwgYXJjaGl2ZSk7XG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIGNsb3NlU3luYyhhcmNoaXZlKTtcbiAgICB9XG4gIH1cbiAgbWtkaXJTeW5jKG91dHB1dCwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gIHdyaXRlRmlsZVN5bmMoXG4gICAgam9pbihvdXRwdXQsIFwibWFuYWdlZC1yZWxlYXNlLmpzb25cIiksXG4gICAgSlNPTi5zdHJpbmdpZnkoeyB2ZXJzaW9uOiAxLCBidWlsZGVyLCBwYWNrYWdlOiBwYWNrYWdlUGF0aCwgY2hlY2sgfSwgbnVsbCwgMikgKyBcIlxcblwiLFxuICApO1xuICBjb25zb2xlLmxvZyhgUHJlcGFyZWQgJHtidWlsZGVyfSBwYWNrYWdlICR7YmFzZW5hbWUocGFja2FnZVBhdGgpfWApO1xufVxuXG5pZiAoaXNNYWluU2NyaXB0KGltcG9ydC5tZXRhLnVybCkpXG4gIHByZXBhcmVNYW5hZ2VkUGFja2FnZShyZXF1aXJlZChwcm9jZXNzLmFyZ3ZbMl0sIFwiTWlzc2luZyBtYW5hZ2VkIGJ1aWxkZXJcIiksIHByb2Nlc3MuYXJndlszXSwgcHJvY2Vzcy5hcmd2WzRdKTtcbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsb0JBQW9CO0FBQzdCLFNBQVMsY0FBYyxRQUFRLGdCQUFnQjtBQUUvQyxTQUFTLHVCQUF1QjtBQUNoQyxTQUFTLGlCQUEwRDtBQUNuRSxTQUFTLGNBQWMsV0FBVyxjQUFjLGVBQWUsVUFBVSxpQkFBaUI7QUFDMUYsU0FBUyxVQUFVLE1BQU0sZUFBZTtBQUN4QyxTQUFTLHFCQUFxQjtBQUM5QixTQUFTLHFCQUFxQixpQkFBaUI7QUFFeEMsU0FBUyxzQkFDZCxTQUNBLFNBQVMsUUFBUSxJQUFJLDBCQUNyQixTQUFTLFFBQVEsR0FBRyxHQUNwQjtBQUNBLE1BQUksQ0FBQyxVQUFVLENBQUMsQ0FBQyxPQUFPLE1BQU0sRUFBRSxTQUFTLE9BQU8sRUFBRyxPQUFNLElBQUksTUFBTSw4Q0FBOEM7QUFDakgsWUFBVSxRQUFRLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFDckMsUUFBTSxPQUFPLFVBQVU7QUFDdkIsUUFBTSxNQUFNLEVBQUUsR0FBRyxRQUFRLElBQUk7QUFDN0IsU0FBTyxJQUFJO0FBQ1gsV0FBUyxJQUFJLFNBQWlCLE1BQXlCLFNBQXNDLFdBQVc7QUFDdEcsVUFBTSxVQUFVO0FBQUEsTUFDZDtBQUFBLE1BQ0EsS0FBSztBQUFBLE1BQ0wsT0FBTyxDQUFDLFdBQVcsU0FBUyxXQUFXLFdBQVcsUUFBUSxTQUFTO0FBQUEsTUFDbkUsVUFBVTtBQUFBLE1BQ1YsT0FBTztBQUFBLElBQ1Q7QUFDQSxVQUFNLFFBQVEsVUFBVSxTQUFTLE1BQU0sT0FBTztBQUM5QyxRQUFJLE1BQU0sU0FBUyxNQUFNLFdBQVc7QUFDbEMsWUFBTSxJQUFJLE1BQU0sR0FBRyxPQUFPLFlBQVksT0FBTyxNQUFNLFVBQVUsTUFBTSxVQUFVLE1BQU0sT0FBTyxDQUFDLEVBQUU7QUFDL0YsV0FBTyxhQUFhLE1BQU0sTUFBTSxFQUFFLEtBQUs7QUFBQSxFQUN6QztBQUNBLFdBQVMsVUFBVSxPQUFlLFFBQWdCO0FBQ2hELFFBQUksQ0FBQyxJQUFJLE9BQU8sS0FBSyxNQUFNLHVDQUF1QyxFQUFFLEtBQUssS0FBSztBQUM1RSxZQUFNLElBQUksTUFBTSwwQkFBMEIsTUFBTSxvQkFBb0IsS0FBSyxFQUFFO0FBQzdFLFdBQU87QUFBQSxFQUNUO0FBQ0EsUUFBTSxRQUFRO0FBQUEsSUFDWixLQUFLLE1BQU0sYUFBYSxLQUFLLFFBQVEsNEJBQTRCLEdBQUcsTUFBTSxDQUFDO0FBQUEsSUFDM0U7QUFBQSxFQUNGO0FBQ0EsTUFBSTtBQUNKLE1BQUksWUFBWSxRQUFRO0FBQ3RCLFVBQU0sZUFBZSxRQUFRLElBQUk7QUFDakMsVUFBTSxPQUFPLGdCQUFnQjtBQUM3QixVQUFNLGFBQWEsZUFDZixDQUFDLElBQ0Q7QUFBQSxNQUNFO0FBQUEsTUFDQTtBQUFBLE1BQ0EsZ0JBQWdCLFFBQVEsSUFBSSwwQkFBMEIsUUFBUSxNQUFNO0FBQUEsTUFDcEUsR0FBRyxvQkFBb0IsUUFBUSxJQUFJO0FBQUEsTUFDbkM7QUFBQSxJQUNGO0FBQ0osa0JBQWM7QUFBQSxNQUNaLElBQUksTUFBTSxDQUFDLEdBQUcsWUFBWSxTQUFTLEdBQUcsb0JBQW9CLFFBQVEsSUFBSSxHQUFHLE1BQU0sYUFBYSxHQUFHLE1BQU07QUFBQSxNQUNyRztBQUFBLElBQ0Y7QUFDQSxVQUFNLE9BQU87QUFBQSxNQUNYO0FBQUEsUUFDRTtBQUFBLFFBQ0E7QUFBQSxVQUNFLEdBQUc7QUFBQSxVQUNIO0FBQUEsVUFDQSxHQUFHLG9CQUFvQixRQUFRLElBQUk7QUFBQSxVQUNuQztBQUFBLFVBQ0E7QUFBQSxVQUNBLEdBQUksTUFBTSxPQUFPLENBQUMsSUFBSSxDQUFDLE1BQU0sVUFBVTtBQUFBLFVBQ3ZDO0FBQUEsVUFDQTtBQUFBLFFBQ0Y7QUFBQSxRQUNBO0FBQUEsTUFDRjtBQUFBLE1BQ0E7QUFBQSxJQUNGO0FBQ0EsaUJBQWEsTUFBTSxLQUFLLFFBQVEsZ0JBQWdCLENBQUM7QUFBQSxFQUNuRCxPQUFPO0FBQ0wsa0JBQWM7QUFBQSxNQUNaO0FBQUEsUUFDRTtBQUFBLFFBQ0E7QUFBQSxVQUNFLEdBQUcsb0JBQW9CLE9BQU8sSUFBSTtBQUFBLFVBQ2xDO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBO0FBQUEsVUFDQTtBQUFBLFVBQ0E7QUFBQSxVQUNBLFFBQVEsY0FBYyxNQUFNLEVBQUUsUUFBUTtBQUFBLFFBQ3hDO0FBQUEsUUFDQTtBQUFBLE1BQ0Y7QUFBQSxNQUNBO0FBQUEsSUFDRjtBQUNBLFVBQU0sUUFBUSxJQUFJLGFBQWEsQ0FBQyxXQUFXLGdCQUFnQixXQUFXLEdBQUcsTUFBTSxFQUM1RSxNQUFNLE9BQU8sRUFDYixJQUFJLENBQUMsU0FBUyxVQUFVLE1BQU0sS0FBSyxDQUFDO0FBQ3ZDLFFBQUksQ0FBQyxNQUFNLFNBQVMsV0FBVyxFQUFHLE9BQU0sSUFBSSxNQUFNLG1EQUFtRDtBQUNyRyxVQUFNLFVBQVUsU0FBUyxLQUFLLFFBQVEsYUFBYSxHQUFHLEdBQUc7QUFDekQsUUFBSTtBQUNGLFVBQUksYUFBYSxDQUFDLFlBQVksR0FBRyxLQUFLLEdBQUcsT0FBTztBQUFBLElBQ2xELFVBQUU7QUFDQSxnQkFBVSxPQUFPO0FBQUEsSUFDbkI7QUFBQSxFQUNGO0FBQ0EsWUFBVSxRQUFRLEVBQUUsV0FBVyxLQUFLLENBQUM7QUFDckM7QUFBQSxJQUNFLEtBQUssUUFBUSxzQkFBc0I7QUFBQSxJQUNuQyxLQUFLLFVBQVUsRUFBRSxTQUFTLEdBQUcsU0FBUyxTQUFTLGFBQWEsTUFBTSxHQUFHLE1BQU0sQ0FBQyxJQUFJO0FBQUEsRUFDbEY7QUFDQSxVQUFRLElBQUksWUFBWSxPQUFPLFlBQVksU0FBUyxXQUFXLENBQUMsRUFBRTtBQUNwRTtBQUVBLElBQUksYUFBYSxZQUFZLEdBQUc7QUFDOUIsd0JBQXNCLFNBQVMsUUFBUSxLQUFLLENBQUMsR0FBRyx5QkFBeUIsR0FBRyxRQUFRLEtBQUssQ0FBQyxHQUFHLFFBQVEsS0FBSyxDQUFDLENBQUM7IiwibmFtZXMiOltdLCJmaWxlIjoic2NyaXB0cy9wYWNrYWdlLW1hbmFnZWQubWpzIn0=
