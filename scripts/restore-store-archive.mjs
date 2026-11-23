// Generated from restore-store-archive.mts; edit the TypeScript source.
import { chownSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  importManagedProfiles,
  restoredProfileDirectory
} from "../app/src/core/execution/environments/managed/profile-transfer.mjs";
import { record, required, strings } from "../app/src/core/runtime/values.mjs";
import { withManagedProcesses } from "./managed-process.mjs";
const file = required(process.argv[2], "Missing managed archive");
const selection = record(
  JSON.parse(required(process.argv[3], "Missing managed profile selection")),
  "Invalid selection"
);
const { builder, architecture, kind } = selection;
if (builder !== "nix" && builder !== "guix" || architecture !== "x64" && architecture !== "arm64" || kind !== "toolchain" && kind !== "development")
  throw new Error("Invalid managed profile selection");
const roots = strings(selection.roots, "Invalid managed archive roots");
const expected = { builder, architecture, kind, roots };
if (!existsSync("/.dockerenv") || process.getuid?.() !== 0 || process.arch !== architecture)
  throw new Error("Archive qualification must run in a disposable container matching its architecture");
const directory = restoredProfileDirectory;
mkdirSync(directory, { mode: 493 });
const env = { ...process.env, ...builder === "nix" ? { NIX_REMOTE: "daemon" } : {} };
const home = "/tmp/workbench-home";
const user = process.argv[4] ?? "1000:1000";
if (!/^[1-9]\d{0,9}:\d{1,10}$/.test(user)) throw new Error("Archive execution requires a non-root user and group");
const [uid, gid] = user.split(":").map(Number);
if (uid === void 0 || gid === void 0 || uid >= 4294967295 || gid >= 4294967295)
  throw new Error("Invalid numeric user for archive execution");
mkdirSync(home, { mode: 448 });
chownSync(home, uid, gid);
await withManagedProcesses(async (scope) => {
  const command = builder === "nix" ? "nix" : "guix";
  const args = builder === "nix" ? ["--extra-experimental-features", "nix-command", "store", "ping"] : ["gc", "--list-roots"];
  for (let attempt = 0; ; attempt++) {
    try {
      await scope.run(command, args, { capture: true, env });
      break;
    } catch (cause) {
      if (attempt >= 59) throw new Error(`The bootstrap ${builder} daemon did not become ready`, { cause });
      await delay(250);
    }
  }
  const restored = await importManagedProfiles(file, expected, {
    env,
    requireAbsentProfiles: true,
    guixVerifier: join(import.meta.dirname, "verify-guix-profile-archive.scm")
  });
  if (builder === "guix") mkdirSync(join(directory, "runtimes"));
  const registered = [];
  for (const [index, entry] of restored.entries()) {
    const name = String(index);
    const path = join(directory, name);
    if (builder === "nix") {
      await scope.run(
        "nix-store",
        ["--option", "substitute", "false", "--max-jobs", "0", "--add-root", path, "--realise", entry.profile],
        { env }
      );
    } else {
      const runtime = join(directory, "runtimes", name);
      const manager = join(directory, `manager-${name}`);
      symlinkSync(entry.profile, path);
      symlinkSync(required(entry.runtime, "Missing Guix runtime"), runtime);
      symlinkSync(required(entry.manager, "Missing Guix manager"), manager);
      registered.push(path, runtime, manager);
    }
  }
  if (registered.length) {
    await scope.run(
      "guix",
      ["repl", join(import.meta.dirname, "ci-guix-bootstrap.scm"), "register-roots", ...registered],
      { env }
    );
    const listed = (await scope.run("guix", ["gc", "--list-roots"], { capture: true, env })).split(/\r?\n/);
    if (registered.some((root) => !listed.includes(root)))
      throw new Error("Guix did not retain every restored profile root");
  }
  writeFileSync(join(directory, "roots.json"), JSON.stringify(roots), { flag: "wx", mode: 420 });
});
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInJlc3RvcmUtc3RvcmUtYXJjaGl2ZS5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgY2hvd25TeW5jLCBleGlzdHNTeW5jLCBta2RpclN5bmMsIHN5bWxpbmtTeW5jLCB3cml0ZUZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyBzZXRUaW1lb3V0IGFzIGRlbGF5IH0gZnJvbSBcIm5vZGU6dGltZXJzL3Byb21pc2VzXCI7XG5pbXBvcnQge1xuICBpbXBvcnRNYW5hZ2VkUHJvZmlsZXMsXG4gIHJlc3RvcmVkUHJvZmlsZURpcmVjdG9yeSxcbn0gZnJvbSBcIi4uL2FwcC9zcmMvY29yZS9leGVjdXRpb24vZW52aXJvbm1lbnRzL21hbmFnZWQvcHJvZmlsZS10cmFuc2Zlci5tanNcIjtcbmltcG9ydCB7IHJlY29yZCwgcmVxdWlyZWQsIHN0cmluZ3MgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgd2l0aE1hbmFnZWRQcm9jZXNzZXMgfSBmcm9tIFwiLi9tYW5hZ2VkLXByb2Nlc3MubWpzXCI7XG5cbmNvbnN0IGZpbGUgPSByZXF1aXJlZChwcm9jZXNzLmFyZ3ZbMl0sIFwiTWlzc2luZyBtYW5hZ2VkIGFyY2hpdmVcIik7XG5jb25zdCBzZWxlY3Rpb24gPSByZWNvcmQoXG4gIEpTT04ucGFyc2UocmVxdWlyZWQocHJvY2Vzcy5hcmd2WzNdLCBcIk1pc3NpbmcgbWFuYWdlZCBwcm9maWxlIHNlbGVjdGlvblwiKSksXG4gIFwiSW52YWxpZCBzZWxlY3Rpb25cIixcbik7XG5jb25zdCB7IGJ1aWxkZXIsIGFyY2hpdGVjdHVyZSwga2luZCB9ID0gc2VsZWN0aW9uO1xuaWYgKFxuICAoYnVpbGRlciAhPT0gXCJuaXhcIiAmJiBidWlsZGVyICE9PSBcImd1aXhcIikgfHxcbiAgKGFyY2hpdGVjdHVyZSAhPT0gXCJ4NjRcIiAmJiBhcmNoaXRlY3R1cmUgIT09IFwiYXJtNjRcIikgfHxcbiAgKGtpbmQgIT09IFwidG9vbGNoYWluXCIgJiYga2luZCAhPT0gXCJkZXZlbG9wbWVudFwiKVxuKVxuICB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIG1hbmFnZWQgcHJvZmlsZSBzZWxlY3Rpb25cIik7XG5jb25zdCByb290cyA9IHN0cmluZ3Moc2VsZWN0aW9uLnJvb3RzLCBcIkludmFsaWQgbWFuYWdlZCBhcmNoaXZlIHJvb3RzXCIpO1xuY29uc3QgZXhwZWN0ZWQgPSB7IGJ1aWxkZXIsIGFyY2hpdGVjdHVyZSwga2luZCwgcm9vdHMgfSBhcyBjb25zdDtcbmlmICghZXhpc3RzU3luYyhcIi8uZG9ja2VyZW52XCIpIHx8IHByb2Nlc3MuZ2V0dWlkPy4oKSAhPT0gMCB8fCBwcm9jZXNzLmFyY2ggIT09IGFyY2hpdGVjdHVyZSlcbiAgdGhyb3cgbmV3IEVycm9yKFwiQXJjaGl2ZSBxdWFsaWZpY2F0aW9uIG11c3QgcnVuIGluIGEgZGlzcG9zYWJsZSBjb250YWluZXIgbWF0Y2hpbmcgaXRzIGFyY2hpdGVjdHVyZVwiKTtcbmNvbnN0IGRpcmVjdG9yeSA9IHJlc3RvcmVkUHJvZmlsZURpcmVjdG9yeTtcbm1rZGlyU3luYyhkaXJlY3RvcnksIHsgbW9kZTogMG83NTUgfSk7XG5jb25zdCBlbnYgPSB7IC4uLnByb2Nlc3MuZW52LCAuLi4oYnVpbGRlciA9PT0gXCJuaXhcIiA/IHsgTklYX1JFTU9URTogXCJkYWVtb25cIiB9IDoge30pIH07XG5jb25zdCBob21lID0gXCIvdG1wL3dvcmtiZW5jaC1ob21lXCI7XG5jb25zdCB1c2VyID0gcHJvY2Vzcy5hcmd2WzRdID8/IFwiMTAwMDoxMDAwXCI7XG5pZiAoIS9eWzEtOV1cXGR7MCw5fTpcXGR7MSwxMH0kLy50ZXN0KHVzZXIpKSB0aHJvdyBuZXcgRXJyb3IoXCJBcmNoaXZlIGV4ZWN1dGlvbiByZXF1aXJlcyBhIG5vbi1yb290IHVzZXIgYW5kIGdyb3VwXCIpO1xuY29uc3QgW3VpZCwgZ2lkXSA9IHVzZXIuc3BsaXQoXCI6XCIpLm1hcChOdW1iZXIpO1xuaWYgKHVpZCA9PT0gdW5kZWZpbmVkIHx8IGdpZCA9PT0gdW5kZWZpbmVkIHx8IHVpZCA+PSAweGZmZmZfZmZmZiB8fCBnaWQgPj0gMHhmZmZmX2ZmZmYpXG4gIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgbnVtZXJpYyB1c2VyIGZvciBhcmNoaXZlIGV4ZWN1dGlvblwiKTtcbm1rZGlyU3luYyhob21lLCB7IG1vZGU6IDBvNzAwIH0pO1xuY2hvd25TeW5jKGhvbWUsIHVpZCwgZ2lkKTtcblxuYXdhaXQgd2l0aE1hbmFnZWRQcm9jZXNzZXMoYXN5bmMgKHNjb3BlKSA9PiB7XG4gIGNvbnN0IGNvbW1hbmQgPSBidWlsZGVyID09PSBcIm5peFwiID8gXCJuaXhcIiA6IFwiZ3VpeFwiO1xuICBjb25zdCBhcmdzID1cbiAgICBidWlsZGVyID09PSBcIm5peFwiID8gW1wiLS1leHRyYS1leHBlcmltZW50YWwtZmVhdHVyZXNcIiwgXCJuaXgtY29tbWFuZFwiLCBcInN0b3JlXCIsIFwicGluZ1wiXSA6IFtcImdjXCIsIFwiLS1saXN0LXJvb3RzXCJdO1xuICBmb3IgKGxldCBhdHRlbXB0ID0gMDsgOyBhdHRlbXB0KyspIHtcbiAgICB0cnkge1xuICAgICAgYXdhaXQgc2NvcGUucnVuKGNvbW1hbmQsIGFyZ3MsIHsgY2FwdHVyZTogdHJ1ZSwgZW52IH0pO1xuICAgICAgYnJlYWs7XG4gICAgfSBjYXRjaCAoY2F1c2UpIHtcbiAgICAgIGlmIChhdHRlbXB0ID49IDU5KSB0aHJvdyBuZXcgRXJyb3IoYFRoZSBib290c3RyYXAgJHtidWlsZGVyfSBkYWVtb24gZGlkIG5vdCBiZWNvbWUgcmVhZHlgLCB7IGNhdXNlIH0pO1xuICAgICAgYXdhaXQgZGVsYXkoMjUwKTtcbiAgICB9XG4gIH1cbiAgY29uc3QgcmVzdG9yZWQgPSBhd2FpdCBpbXBvcnRNYW5hZ2VkUHJvZmlsZXMoZmlsZSwgZXhwZWN0ZWQsIHtcbiAgICBlbnYsXG4gICAgcmVxdWlyZUFic2VudFByb2ZpbGVzOiB0cnVlLFxuICAgIGd1aXhWZXJpZmllcjogam9pbihpbXBvcnQubWV0YS5kaXJuYW1lLCBcInZlcmlmeS1ndWl4LXByb2ZpbGUtYXJjaGl2ZS5zY21cIiksXG4gIH0pO1xuICBpZiAoYnVpbGRlciA9PT0gXCJndWl4XCIpIG1rZGlyU3luYyhqb2luKGRpcmVjdG9yeSwgXCJydW50aW1lc1wiKSk7XG4gIGNvbnN0IHJlZ2lzdGVyZWQ6IHN0cmluZ1tdID0gW107XG4gIGZvciAoY29uc3QgW2luZGV4LCBlbnRyeV0gb2YgcmVzdG9yZWQuZW50cmllcygpKSB7XG4gICAgY29uc3QgbmFtZSA9IFN0cmluZyhpbmRleCk7XG4gICAgY29uc3QgcGF0aCA9IGpvaW4oZGlyZWN0b3J5LCBuYW1lKTtcbiAgICBpZiAoYnVpbGRlciA9PT0gXCJuaXhcIikge1xuICAgICAgYXdhaXQgc2NvcGUucnVuKFxuICAgICAgICBcIm5peC1zdG9yZVwiLFxuICAgICAgICBbXCItLW9wdGlvblwiLCBcInN1YnN0aXR1dGVcIiwgXCJmYWxzZVwiLCBcIi0tbWF4LWpvYnNcIiwgXCIwXCIsIFwiLS1hZGQtcm9vdFwiLCBwYXRoLCBcIi0tcmVhbGlzZVwiLCBlbnRyeS5wcm9maWxlXSxcbiAgICAgICAgeyBlbnYgfSxcbiAgICAgICk7XG4gICAgfSBlbHNlIHtcbiAgICAgIGNvbnN0IHJ1bnRpbWUgPSBqb2luKGRpcmVjdG9yeSwgXCJydW50aW1lc1wiLCBuYW1lKTtcbiAgICAgIGNvbnN0IG1hbmFnZXIgPSBqb2luKGRpcmVjdG9yeSwgYG1hbmFnZXItJHtuYW1lfWApO1xuICAgICAgc3ltbGlua1N5bmMoZW50cnkucHJvZmlsZSwgcGF0aCk7XG4gICAgICBzeW1saW5rU3luYyhyZXF1aXJlZChlbnRyeS5ydW50aW1lLCBcIk1pc3NpbmcgR3VpeCBydW50aW1lXCIpLCBydW50aW1lKTtcbiAgICAgIHN5bWxpbmtTeW5jKHJlcXVpcmVkKGVudHJ5Lm1hbmFnZXIsIFwiTWlzc2luZyBHdWl4IG1hbmFnZXJcIiksIG1hbmFnZXIpO1xuICAgICAgcmVnaXN0ZXJlZC5wdXNoKHBhdGgsIHJ1bnRpbWUsIG1hbmFnZXIpO1xuICAgIH1cbiAgfVxuICBpZiAocmVnaXN0ZXJlZC5sZW5ndGgpIHtcbiAgICBhd2FpdCBzY29wZS5ydW4oXG4gICAgICBcImd1aXhcIixcbiAgICAgIFtcInJlcGxcIiwgam9pbihpbXBvcnQubWV0YS5kaXJuYW1lLCBcImNpLWd1aXgtYm9vdHN0cmFwLnNjbVwiKSwgXCJyZWdpc3Rlci1yb290c1wiLCAuLi5yZWdpc3RlcmVkXSxcbiAgICAgIHsgZW52IH0sXG4gICAgKTtcbiAgICBjb25zdCBsaXN0ZWQgPSAoYXdhaXQgc2NvcGUucnVuKFwiZ3VpeFwiLCBbXCJnY1wiLCBcIi0tbGlzdC1yb290c1wiXSwgeyBjYXB0dXJlOiB0cnVlLCBlbnYgfSkpLnNwbGl0KC9cXHI/XFxuLyk7XG4gICAgaWYgKHJlZ2lzdGVyZWQuc29tZSgocm9vdCkgPT4gIWxpc3RlZC5pbmNsdWRlcyhyb290KSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJHdWl4IGRpZCBub3QgcmV0YWluIGV2ZXJ5IHJlc3RvcmVkIHByb2ZpbGUgcm9vdFwiKTtcbiAgfVxuICB3cml0ZUZpbGVTeW5jKGpvaW4oZGlyZWN0b3J5LCBcInJvb3RzLmpzb25cIiksIEpTT04uc3RyaW5naWZ5KHJvb3RzKSwgeyBmbGFnOiBcInd4XCIsIG1vZGU6IDBvNjQ0IH0pO1xufSk7XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLFdBQVcsWUFBWSxXQUFXLGFBQWEscUJBQXFCO0FBQzdFLFNBQVMsWUFBWTtBQUNyQixTQUFTLGNBQWMsYUFBYTtBQUNwQztBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsT0FDSztBQUNQLFNBQVMsUUFBUSxVQUFVLGVBQWU7QUFDMUMsU0FBUyw0QkFBNEI7QUFFckMsTUFBTSxPQUFPLFNBQVMsUUFBUSxLQUFLLENBQUMsR0FBRyx5QkFBeUI7QUFDaEUsTUFBTSxZQUFZO0FBQUEsRUFDaEIsS0FBSyxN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QUFDcEUsaUJBQVcsS0FBSyxNQUFNLFNBQVMsT0FBTztBQUFBLElBQ3hDO0FBQUEsRUFDRjtBQUNBLE1BQUksV0FBVyxRQUFRO0FBQ3JCLFVBQU0sTUFBTTtBQUFBLE1BQ1Y7QUFBQSxNQUNBLENBQUMsUUFBUSxLQUFLLFlBQVksU0FBUyx1QkFBdUIsR0FBRyxrQkFBa0IsR0FBRyxVQUFVO0FBQUEsTUFDNUYsRUFBRSxJQUFJO0FBQUEsSUFDUjtBQUNBLFVBQU0sVUFBVSxNQUFNLE1BQU0sSUFBSSxRQUFRLENBQUMsTUFBTSxjQUFjLEdBQUcsRUFBRSxTQUFTLE1BQU0sSUFBSSxDQUFDLEdBQUcsTUFBTSxPQUFPO0FBQ3RHLFFBQUksV0FBVyxLQUFLLENBQUMsU0FBUyxDQUFDLE9BQU8sU0FBUyxJQUFJLENBQUM7QUFDbEQsWUFBTSxJQUFJLE1BQU0saURBQWlEO0FBQUEsRUFDckU7QUFDQSxnQkFBYyxLQUFLLFdBQVcsWUFBWSxHQUFHLEtBQUssVUFBVSxLQUFLLEdBQUcsRUFBRSxNQUFNLE1BQU0sTUFBTSxJQUFNLENBQUM7QUFDakcsQ0FBQzsiLCJuYW1lcyI6W10sImZpbGUiOiJzY3JpcHRzL3Jlc3RvcmUtc3RvcmUtYXJjaGl2ZS5tanMifQ==
