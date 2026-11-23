// Generated from prepare-managed-release.mts; edit the TypeScript source.
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { guixChannelFile, mountFields } from "../app/src/core/execution/environments/managed/managed-contract.mjs";
import { withManagedProcesses } from "./managed-process.mjs";
import { managedBuilder } from "./managed-builder.mjs";
const [builder, root, directory, output, ...command] = process.argv.slice(2);
if (builder !== "nix" && builder !== "guix" || !root || !directory || !output || !command.length)
  throw new Error("Managed release packaging requires a builder, project, source directory, output, and command");
await withManagedProcesses(async (scope) => {
  const temporary = mkdtempSync(join(tmpdir(), "workbench-managed-release-"));
  scope.defer(() => {
    rmSync(temporary, { recursive: true, force: true });
  });
  const channels = builder === "guix" ? guixChannelFile(root, join(root, directory)) : void 0;
  const session = await managedBuilder(scope, builder, root, channels, temporary);
  const distribution = resolve(import.meta.dirname, "..");
  await session.execute(
    [
      "--mount",
      mountFields("type=bind", `src=${root}`, "dst=/preparation", "readonly"),
      "--mount",
      mountFields("type=bind", `src=${distribution}`, "dst=/workbench", "readonly"),
      "--mount",
      mountFields("type=bind", `src=${output}`, "dst=/output"),
      "--env",
      "WORKBENCH_PROJECT_ROOT=/preparation",
      "--env",
      "WORKBENCH_RELEASE_OUTPUT=/output",
      "--env",
      "WORKBENCH_CPUS",
      "--env",
      "WORKBENCH_CPU_BUDGET",
      "--env",
      `WORKBENCH_IMAGE_ARCHITECTURE=${process.arch}`,
      "--workdir",
      join("/preparation", directory)
    ],
    ["/workbench/scripts/managed-builder-daemon.sh", builder, "release", ...command]
  );
});
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInByZXBhcmUtbWFuYWdlZC1yZWxlYXNlLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBta2R0ZW1wU3luYywgcm1TeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4sIHJlc29sdmUgfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tIFwibm9kZTpvc1wiO1xuaW1wb3J0IHsgZ3VpeENoYW5uZWxGaWxlLCBtb3VudEZpZWxkcyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtY29udHJhY3QubWpzXCI7XG5pbXBvcnQgeyB3aXRoTWFuYWdlZFByb2Nlc3NlcyB9IGZyb20gXCIuL21hbmFnZWQtcHJvY2Vzcy5tanNcIjtcbmltcG9ydCB7IG1hbmFnZWRCdWlsZGVyIH0gZnJvbSBcIi4vbWFuYWdlZC1idWlsZGVyLm1qc1wiO1xuXG5jb25zdCBbYnVpbGRlciwgcm9vdCwgZGlyZWN0b3J5LCBvdXRwdXQsIC4uLmNvbW1hbmRdID0gcHJvY2Vzcy5hcmd2LnNsaWNlKDIpO1xuaWYgKChidWlsZGVyICE9PSBcIm5peFwiICYmIGJ1aWxkZXIgIT09IFwiZ3VpeFwiKSB8fCAhcm9vdCB8fCAhZGlyZWN0b3J5IHx8ICFvdXRwdXQgfHwgIWNvbW1hbmQubGVuZ3RoKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJNYW5hZ2VkIHJlbGVhc2UgcGFja2FnaW5nIHJlcXVpcmVzIGEgYnVpbGRlciwgcHJvamVjdCwgc291cmNlIGRpcmVjdG9yeSwgb3V0cHV0LCBhbmQgY29tbWFuZFwiKTtcbmF3YWl0IHdpdGhNYW5hZ2VkUHJvY2Vzc2VzKGFzeW5jIChzY29wZSkgPT4ge1xuICBjb25zdCB0ZW1wb3JhcnkgPSBta2R0ZW1wU3luYyhqb2luKHRtcGRpcigpLCBcIndvcmtiZW5jaC1tYW5hZ2VkLXJlbGVhc2UtXCIpKTtcbiAgc2NvcGUuZGVmZXIoKCkgPT4ge1xuICAgIHJtU3luYyh0ZW1wb3JhcnksIHsgcmVjdXJzaXZlOiB0cnVlLCBmb3JjZTogdHJ1ZSB9KTtcbiAgfSk7XG4gIGNvbnN0IGNoYW5uZWxzID0gYnVpbGRlciA9PT0gXCJndWl4XCIgPyBndWl4Q2hhbm5lbEZpbGUocm9vdCwgam9pbihyb290LCBkaXJlY3RvcnkpKSA6IHVuZGVmaW5lZDtcbiAgY29uc3Qgc2Vzc2lvbiA9IGF3YWl0IG1hbmFnZWRCdWlsZGVyKHNjb3BlLCBidWlsZGVyLCByb290LCBjaGFubmVscywgdGVtcG9yYXJ5KTtcbiAgY29uc3QgZGlzdHJpYnV0aW9uID0gcmVzb2x2ZShpbXBvcnQubWV0YS5kaXJuYW1lLCBcIi4uXCIpO1xuICBhd2FpdCBzZXNzaW9uLmV4ZWN1dGUoXG4gICAgW1xuICAgICAgXCItLW1vdW50XCIsXG4gICAgICBtb3VudEZpZWxkcyhcInR5cGU9YmluZFwiLCBgc3JjPSR7cm9vdH1gLCBcImRzdD0vcHJlcGFyYXRpb25cIiwgXCJyZWFkb25seVwiKSxcbiAgICAgIFwiLS1tb3VudFwiLFxuICAgICAgbW91bnRGaWVsZHMoXCJ0eXBlPWJpbmRcIiwgYHNyYz0ke2Rpc3RyaWJ1dGlvbn1gLCBcImRzdD0vd29ya2JlbmNoXCIsIFwicmVhZG9ubHlcIiksXG4gICAgICBcIi0tbW91bnRcIixcbiAgICAgIG1vdW50RmllbGRzKFwidHlwZT1iaW5kXCIsIGBzcmM9JHtvdXRwdXR9YCwgXCJkc3Q9L291dHB1dFwiKSxcbiAgICAgIFwiLS1lbnZcIixcbiAgICAgIFwiV09SS0JFTkNIX1BST0pFQ1RfUk9PVD0vcHJlcGFyYXRpb25cIixcbiAgICAgIFwiLS1lbnZcIixcbiAgICAgIFwiV09SS0JFTkNIX1JFTEVBU0VfT1VUUFVUPS9vdXRwdXRcIixcbiAgICAgIFwiLS1lbnZcIixcbiAgICAgIFwiV09SS0JFTkNIX0NQVVNcIixcbiAgICAgIFwiLS1lbnZcIixcbiAgICAgIFwiV09SS0JFTkNIX0NQVV9CVURHRVRcIixcbiAgICAgIFwiLS1lbnZcIixcbiAgICAgIGBXT1JLQkVOQ0hfSU1BR0VfQVJDSElURUNUVVJFPSR7cHJvY2Vzcy5hcmNofWAsXG4gICAgICBcIi0td29ya2RpclwiLFxuICAgICAgam9pbihcIi9wcmVwYXJhdGlvblwiLCBkaXJlY3RvcnkpLFxuICAgIF0sXG4gICAgW1wiL3dvcmtiZW5jaC9zY3JpcHRzL21hbmFnZWQtYnVpbGRlci1kYWVtb24uc2hcIiwgYnVpbGRlciwgXCJyZWxlYXNlXCIsIC4uLmNvbW1hbmRdLFxuICApO1xufSk7XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLGFBQWEsY0FBYztBQUNwQyxTQUFTLE1BQU0sZUFBZTtBQUM5QixTQUFTLGNBQWM7QUFDdkIsU0FBUyxpQkFBaUIsbUJBQW1CO0FBQzdDLFNBQVMsNEJBQTRCO0FBQ3JDLFNBQVMsc0JBQXNCO0FBRS9CLE1BQU0sQ0FBQyxTQUFTLE1BQU0sV0FBVyxRQUFRLEdBQUcsT0FBTyxJQUFJLFFBQVEsS0FBSyxNQUFNLENBQUM7QUFDM0UsSUFBSyxZQUFZLFNBQVMsWUFBWSxVQUFXLENBQUMsUUFBUSxDQUFDLGFBQWEsQ0FBQyxVQUFVLENBQUMsUUFBUTtBQUMxRixRQUFNLElBQUksTUFBTSw4RkFBOEY7QUFDaEgsTUFBTSxxQkFBcUIsT0FBTyxVQUFVO0FBQzFDLFFBQU0sWUFBWSxZQUFZLEtBQUssT0FBTyxHQUFHLDRCQUE0QixDQUFDO0FBQzFFLFFBQU0sTUFBTSxNQUFNO0FBQ2hCLFdBQU8sV0FBVyxFQUFFLFdBQVcsTUFBTSxPQUFPLEtBQUssQ0FBQztBQUFBLEVBQ3BELENBQUM7QUFDRCxRQUFNLFdBQVcsWUFBWSxTQUFTLGdCQUFnQixNQUFNLEtBQUssTUFBTSxTQUFTLENBQUMsSUFBSTtBQUNyRixRQUFNLFVBQVUsTUFBTSxlQUFlLE9BQU8sU0FBUyxNQUFNLFVBQVUsU0FBUztBQUM5RSxRQUFNLGVBQWUsUUFBUSxZQUFZLFNBQVMsSUFBSTtBQUN0RCxRQUFNLFFBQVE7QUFBQSxJQUNaO0FBQUEsTUFDRTtBQUFBLE1BQ0EsWUFBWSxhQUFhLE9BQU8sSUFBSSxJQUFJLG9CQUFvQixVQUFVO0FBQUEsTUFDdEU7QUFBQSxNQUNBLFlBQVksYUFBYSxPQUFPLFlBQVksSUFBSSxrQkFBa0IsVUFBVTtBQUFBLE1BQzVFO0FBQUEsTUFDQSxZQUFZLGFBQWEsT0FBTyxNQUFNLElBQUksYUFBYTtBQUFBLE1BQ3ZEO0FBQUEsTUFDQTtBQUFBLE1BQ0E7QUFBQSxNQUNBO0FBQUEsTUFDQTtBQUFBLE1BQ0E7QUFBQSxNQUNBO0FBQUEsTUFDQTtBQUFBLE1BQ0E7QUFBQSxNQUNBLGdDQUFnQyxRQUFRLElBQUk7QUFBQSxNQUM1QztBQUFBLE1BQ0EsS0FBSyxnQkFBZ0IsU0FBUztBQUFBLElBQ2hDO0FBQUEsSUFDQSxDQUFDLGdEQUFnRCxTQUFTLFdBQVcsR0FBRyxPQUFPO0FBQUEsRUFDakY7QUFDRixDQUFDOyIsIm5hbWVzIjpbXSwiZmlsZSI6InNjcmlwdHMvcHJlcGFyZS1tYW5hZ2VkLXJlbGVhc2UubWpzIn0=
