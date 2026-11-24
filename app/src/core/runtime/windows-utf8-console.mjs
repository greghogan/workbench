// Generated from windows-utf8-console.mts; edit the TypeScript source.
import {
  createOwnedScratch,
  shortWindowsScratchParent,
  createWindowsDirectoryAlias,
  windowsWorkingDirectoryBudget
} from "./owned-scratch.mjs";
import { processCancellation, runOwnedChild } from "./owned-child.mjs";
import { processFailure } from "./process-outcome.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { windowsExecutableArgument } from "./windows-arguments.mjs";
const launch = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$request = $env:WORKBENCH_NATIVE_CONSOLE_REQUEST | ConvertFrom-Json
function Record-Stage($stage) { [System.IO.File]::WriteAllText($request.stage, $stage) }
Record-Stage 'console setup'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WorkbenchConsole {
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool FreeConsole();
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool AllocConsole();
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleCP(uint page);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetConsoleOutputCP(uint page);
  [DllImport("kernel32.dll")] public static extern IntPtr GetStdHandle(int stream);
  [DllImport("kernel32.dll", SetLastError = true)] public static extern bool SetStdHandle(int stream, IntPtr handle);
  [DllImport("kernel32.dll")] public static extern IntPtr GetConsoleWindow();
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
}
'@
$handles = @(-10, -11, -12) | ForEach-Object { [WorkbenchConsole]::GetStdHandle($_) }
Record-Stage 'console detach'
[void][WorkbenchConsole]::FreeConsole()
Record-Stage 'console allocation'
if (-not [WorkbenchConsole]::AllocConsole()) { throw 'Cannot allocate the build console' }
try {
  Record-Stage 'console handles'
  [void][WorkbenchConsole]::ShowWindow([WorkbenchConsole]::GetConsoleWindow(), 0)
  for ($i = 0; $i -lt 3; $i++) {
    if (-not [WorkbenchConsole]::SetStdHandle(-10 - $i, $handles[$i])) { throw 'Cannot restore build output' }
  }
  if (-not [WorkbenchConsole]::SetConsoleCP(65001) -or -not [WorkbenchConsole]::SetConsoleOutputCP(65001)) {
    throw 'Cannot select UTF-8 compiler output'
  }
  Remove-Item Env:WORKBENCH_NATIVE_CONSOLE_REQUEST
  Record-Stage 'native command'
  # PowerShell's native-command processor queries its old console handles after detachment.
  # Start directly through .NET, retaining the private console and original output pipes.
  $child = [System.Diagnostics.Process]::new()
  try {
    $child.StartInfo.FileName = $request.node
    $child.StartInfo.Arguments = $request.commandLine
    $child.StartInfo.UseShellExecute = $false
    $child.StartInfo.CreateNoWindow = $false
    if (-not $child.Start()) { throw 'Cannot start the native build' }
    $child.WaitForExit()
    $result = $child.ExitCode
    [System.IO.File]::WriteAllText($request.result, (ConvertTo-Json @{status = $result}))
  } finally {
    $child.Dispose()
  }
} finally {
  [void][WorkbenchConsole]::FreeConsole()
}
exit $result
`;
async function runWindowsUtf8Console(args, builds, cwd = process.cwd()) {
  if (process.platform !== "win32") throw new Error("A private Windows console requires Windows");
  const alias = await createWindowsDirectoryAlias(cwd, windowsWorkingDirectoryBudget);
  const scratch = alias ?? createOwnedScratch(shortWindowsScratchParent(builds), "utf8"), cancellation = processCancellation(), receipt = join(scratch.directory, "result.json"), stage = join(scratch.directory, "stage.txt");
  let failure;
  try {
    const outcome = await runOwnedChild(
      "powershell.exe",
      [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
        Buffer.from(launch, "utf16le").toString("base64")
      ],
      {
        cwd: alias?.path ?? cwd,
        env: {
          ...process.env,
          TEMP: scratch.directory,
          TMP: scratch.directory,
          WORKBENCH_NATIVE_UTF8_CONSOLE: "1",
          WORKBENCH_NATIVE_CONSOLE_REQUEST: JSON.stringify({
            node: process.execPath,
            commandLine: args.map(windowsExecutableArgument).join(" "),
            result: receipt,
            stage
          })
        },
        signal: cancellation.signal,
        owner: scratch.owner
      }
    );
    cancellation.signal.throwIfAborted();
    failure = processFailure("UTF-8 native build", outcome);
    if (!failure) {
      if (!existsSync(receipt))
        throw new Error(
          `Build console ended before command completion (last stage: ${existsSync(stage) ? readFileSync(stage, "utf8").slice(0, 128) : "not started"})`
        );
      const result = JSON.parse(readFileSync(receipt, "utf8"));
      if (typeof result.status !== "number" || !Number.isInteger(result.status) || result.status < -2147483648 || result.status > 4294967295)
        throw new Error("Invalid native build exit status");
      if (result.status !== 0) throw new Error(`Native build failed (status=${String(result.status)})`);
    }
  } catch (error) {
    failure = error;
  }
  await settleCleanup([cancellation.close, scratch.release], failure);
}
export {
  runWindowsUtf8Console
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIndpbmRvd3MtdXRmOC1jb25zb2xlLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQge1xuICBjcmVhdGVPd25lZFNjcmF0Y2gsXG4gIHNob3J0V2luZG93c1NjcmF0Y2hQYXJlbnQsXG4gIGNyZWF0ZVdpbmRvd3NEaXJlY3RvcnlBbGlhcyxcbiAgd2luZG93c1dvcmtpbmdEaXJlY3RvcnlCdWRnZXQsXG59IGZyb20gXCIuL293bmVkLXNjcmF0Y2gubWpzXCI7XG5pbXBvcnQgeyBwcm9jZXNzQ2FuY2VsbGF0aW9uLCBydW5Pd25lZENoaWxkIH0gZnJvbSBcIi4vb3duZWQtY2hpbGQubWpzXCI7XG5pbXBvcnQgeyBwcm9jZXNzRmFpbHVyZSB9IGZyb20gXCIuL3Byb2Nlc3Mtb3V0Y29tZS5tanNcIjtcbmltcG9ydCB7IHNldHRsZUNsZWFudXAgfSBmcm9tIFwiLi4vZGlhZ25vc3RpY3MvZGlhZ25vc3RpYy1lcnJvcnMubWpzXCI7XG5pbXBvcnQgeyBleGlzdHNTeW5jLCByZWFkRmlsZVN5bmMgfSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHdpbmRvd3NFeGVjdXRhYmxlQXJndW1lbnQgfSBmcm9tIFwiLi93aW5kb3dzLWFyZ3VtZW50cy5tanNcIjtcblxuLy8gTVNWQyByZWRpcmVjdHMgL3Nob3dJbmNsdWRlcyB1c2luZyB0aGUgY29uc29sZSBjb2RlIHBhZ2UuIEdpdmUgdGhlIGJ1aWxkIGl0cyBvd24gY29uc29sZTpcbi8vIGNoYW5naW5nIGEgY2FsbGVyJ3MgY29uc29sZSB3b3VsZCByYWNlIG90aGVyIGJ1aWxkcyBhbmQgYWx0ZXIgdGhlIHVzZXIncyB0ZXJtaW5hbCBzZXR0aW5ncy5cbmNvbnN0IGxhdW5jaCA9IFN0cmluZy5yYXdgXG4kRXJyb3JBY3Rpb25QcmVmZXJlbmNlID0gJ1N0b3AnXG4kUHJvZ3Jlc3NQcmVmZXJlbmNlID0gJ1NpbGVudGx5Q29udGludWUnXG4kcmVxdWVzdCA9ICRlbnY6V09SS0JFTkNIX05BVElWRV9DT05TT0xFX1JFUVVFU1QgfCBDb252ZXJ0RnJvbS1Kc29uXG5mdW5jdGlvbiBSZWNvcmQtU3RhZ2UoJHN0YWdlKSB7IFtTeXN0ZW0uSU8uRmlsZV06OldyaXRlQWxsVGV4dCgkcmVxdWVzdC5zdGFnZSwgJHN0YWdlKSB9XG5SZWNvcmQtU3RhZ2UgJ2NvbnNvbGUgc2V0dXAnXG5BZGQtVHlwZSAtVHlwZURlZmluaXRpb24gQCdcbnVzaW5nIFN5c3RlbTtcbnVzaW5nIFN5c3RlbS5SdW50aW1lLkludGVyb3BTZXJ2aWNlcztcbnB1YmxpYyBzdGF0aWMgY2xhc3MgV29ya2JlbmNoQ29uc29sZSB7XG4gIFtEbGxJbXBvcnQoXCJrZXJuZWwzMi5kbGxcIiwgU2V0TGFzdEVycm9yID0gdHJ1ZSldIHB1YmxpYyBzdGF0aWMgZXh0ZXJuIGJvb2wgRnJlZUNvbnNvbGUoKTtcbiAgW0RsbEltcG9ydChcImtlcm5lbDMyLmRsbFwiLCBTZXRMYXN0RXJyb3IgPSB0cnVlKV0gcHVibGljIHN0YXRpYyBleHRlcm4gYm9vbCBBbGxvY0NvbnNvbGUoKTtcbiAgW0RsbEltcG9ydChcImtlcm5lbDMyLmRsbFwiLCBTZXRMYXN0RXJyb3IgPSB0cnVlKV0gcHVibGljIHN0YXRpYyBleHRlcm4gYm9vbCBTZXRDb25zb2xlQ1AodWludCBwYWdlKTtcbiAgW0RsbEltcG9ydChcImtlcm5lbDMyLmRsbFwiLCBTZXRMYXN0RXJyb3IgPSB0cnVlKV0gcHVibGljIHN0YXRpYyBleHRlcm4gYm9vbCBTZXRDb25zb2xlT3V0cHV0Q1AodWludCBwYWdlKTtcbiAgW0RsbEltcG9ydChcImtlcm5lbDMyLmRsbFwiKV0gcHVibGljIHN0YXRpYyBleHRlcm4gSW50UHRyIEdldFN0ZEhhbmRsZShpbnQgc3RyZWFtKTtcbiAgW0RsbEltcG9ydChcImtlcm5lbDMyLmRsbFwiLCBTZXRMYXN0RXJyb3IgPSB0cnVlKV0gcHVibGljIHN0YXRpYyBleHRlcm4gYm9vbCBTZXRTdGRIYW5kbGUoaW50IHN0cmVhbSwgSW50UHRyIGhhbmRsZSk7XG4gIFtEbGxJbXBvcnQoXCJrZXJuZWwzMi5kbGxcIildIHB1YmxpYyBzdGF0aWMgZXh0ZXJuIEludFB0ciBHZXRDb25zb2xlV2luZG93KCk7XG4gIFtEbGxJbXBvcnQoXCJ1c2VyMzIuZGxsXCIpXSBwdWJsaWMgc3RhdGljIGV4dGVybiBib29sIFNob3dXaW5kb3coSW50UHRyIHdpbmRvdywgaW50IGNvbW1hbmQpO1xufVxuJ0BcbiRoYW5kbGVzID0gQCgtMTAsIC0xMSwgLTEyKSB8IEZvckVhY2gtT2JqZWN0IHsgW1dvcmtiZW5jaENvbnNvbGVdOjpHZXRTdGRIYW5kbGUoJF8pIH1cblJlY29yZC1TdGFnZSAnY29uc29sZSBkZXRhY2gnXG5bdm9pZF1bV29ya2JlbmNoQ29uc29sZV06OkZyZWVDb25zb2xlKClcblJlY29yZC1TdGFnZSAnY29uc29sZSBhbGxvY2F0aW9uJ1xuaWYgKC1ub3QgW1dvcmtiZW5jaENvbnNvbGVdOjpBbGxvY0NvbnNvbGUoKSkgeyB0aHJvdyAnQ2Fubm90IGFsbG9jYXRlIHRoZSBidWlsZCBjb25zb2xlJyB9XG50cnkge1xuICBSZWNvcmQtU3RhZ2UgJ2NvbnNvbGUgaGFuZGxlcydcbiAgW3ZvaWRdW1dvcmtiZW5jaENvbnNvbGVdOjpTaG93V2luZG93KFtXb3JrYmVuY2hDb25zb2xlXTo6R2V0Q29uc29sZVdpbmRvdygpLCAwKVxuICBmb3IgKCRpID0gMDsgJGkgLWx0IDM7ICRpKyspIHtcbiAgICBpZiAoLW5vdCBbV29ya2JlbmNoQ29uc29sZV06OlNldFN0ZEhhbmRsZSgtMTAgLSAkaSwgJGhhbmRsZXNbJGldKSkgeyB0aHJvdyAnQ2Fubm90IHJlc3RvcmUgYnVpbGQgb3V0cHV0JyB9XG4gIH1cbiAgaWYgKC1ub3QgW1dvcmtiZW5jaENvbnNvbGVdOjpTZXRDb25zb2xlQ1AoNjUwMDEpIC1vciAtbm90IFtXb3JrYmVuY2hDb25zb2xlXTo6U2V0Q29uc29sZU91dHB1dENQKDY1MDAxKSkge1xuICAgIHRocm93ICdDYW5ub3Qgc2VsZWN0IFVURi04IGNvbXBpbGVyIG91dHB1dCdcbiAgfVxuICBSZW1vdmUtSXRlbSBFbnY6V09SS0JFTkNIX05BVElWRV9DT05TT0xFX1JFUVVFU1RcbiAgUmVjb3JkLVN0YWdlICduYXRpdmUgY29tbWFuZCdcbiAgIyBQb3dlclNoZWxsJ3MgbmF0aXZlLWNvbW1hbmQgcHJvY2Vzc29yIHF1ZXJpZXMgaXRzIG9sZCBjb25zb2xlIGhhbmRsZXMgYWZ0ZXIgZGV0YWNobWVudC5cbiAgIyBTdGFydCBkaXJlY3RseSB0aHJvdWdoIC5ORVQsIHJldGFpbmluZyB0aGUgcHJpdmF0ZSBjb25zb2xlIGFuZCBvcmlnaW5hbCBvdXRwdXQgcGlwZXMuXG4gICRjaGlsZCA9IFtTeXN0ZW0uRGlhZ25vc3RpY3MuUHJvY2Vzc106Om5ldygpXG4gIHRyeSB7XG4gICAgJGNoaWxkLlN0YXJ0SW5mby5GaWxlTmFtZSA9ICRyZXF1ZXN0Lm5vZGVcbiAgICAkY2hpbGQuU3RhcnRJbmZvLkFyZ3VtZW50cyA9ICRyZXF1ZXN0LmNvbW1hbmRMaW5lXG4gICAgJGNoaWxkLlN0YXJ0SW5mby5Vc2VTaGVsbEV4ZWN1dGUgPSAkZmFsc2VcbiAgICAkY2hpbGQuU3RhcnRJbmZvLkNyZWF0ZU5vV2luZG93ID0gJGZhbHNlXG4gICAgaWYgKC1ub3QgJGNoaWxkLlN0YXJ0KCkpIHsgdGhyb3cgJ0Nhbm5vdCBzdGFydCB0aGUgbmF0aXZlIGJ1aWxkJyB9XG4gICAgJGNoaWxkLldhaXRGb3JFeGl0KClcbiAgICAkcmVzdWx0ID0gJGNoaWxkLkV4aXRDb2RlXG4gICAgW1N5c3RlbS5JTy5GaWxlXTo6V3JpdGVBbGxUZXh0KCRyZXF1ZXN0LnJlc3VsdCwgKENvbnZlcnRUby1Kc29uIEB7c3RhdHVzID0gJHJlc3VsdH0pKVxuICB9IGZpbmFsbHkge1xuICAgICRjaGlsZC5EaXNwb3NlKClcbiAgfVxufSBmaW5hbGx5IHtcbiAgW3ZvaWRdW1dvcmtiZW5jaENvbnNvbGVdOjpGcmVlQ29uc29sZSgpXG59XG5leGl0ICRyZXN1bHRcbmA7XG5cbi8qKiBTdHJlYW0gYSBuYXRpdmUgYnVpbGQgdGhyb3VnaCBhIHByaXZhdGUgVVRGLTggV2luZG93cyBjb25zb2xlLCBpbmNsdWRpbmcgaGlkZGVuIENJIHByb2Nlc3Nlcy4gKi9cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBydW5XaW5kb3dzVXRmOENvbnNvbGUoYXJnczogc3RyaW5nW10sIGJ1aWxkczogc3RyaW5nLCBjd2QgPSBwcm9jZXNzLmN3ZCgpKTogUHJvbWlzZTx2b2lkPiB7XG4gIGlmIChwcm9jZXNzLnBsYXRmb3JtICE9PSBcIndpbjMyXCIpIHRocm93IG5ldyBFcnJvcihcIkEgcHJpdmF0ZSBXaW5kb3dzIGNvbnNvbGUgcmVxdWlyZXMgV2luZG93c1wiKTtcbiAgY29uc3QgYWxpYXMgPSBhd2FpdCBjcmVhdGVXaW5kb3dzRGlyZWN0b3J5QWxpYXMoY3dkLCB3aW5kb3dzV29ya2luZ0RpcmVjdG9yeUJ1ZGdldCk7XG4gIGNvbnN0IHNjcmF0Y2ggPSBhbGlhcyA/PyBjcmVhdGVPd25lZFNjcmF0Y2goc2hvcnRXaW5kb3dzU2NyYXRjaFBhcmVudChidWlsZHMpLCBcInV0ZjhcIiksXG4gICAgY2FuY2VsbGF0aW9uID0gcHJvY2Vzc0NhbmNlbGxhdGlvbigpLFxuICAgIHJlY2VpcHQgPSBqb2luKHNjcmF0Y2guZGlyZWN0b3J5LCBcInJlc3VsdC5qc29uXCIpLFxuICAgIHN0YWdlID0gam9pbihzY3JhdGNoLmRpcmVjdG9yeSwgXCJzdGFnZS50eHRcIik7XG4gIGxldCBmYWlsdXJlOiB1bmtub3duO1xuICB0cnkge1xuICAgIGNvbnN0IG91dGNvbWUgPSBhd2FpdCBydW5Pd25lZENoaWxkKFxuICAgICAgXCJwb3dlcnNoZWxsLmV4ZVwiLFxuICAgICAgW1xuICAgICAgICBcIi1Ob0xvZ29cIixcbiAgICAgICAgXCItTm9Qcm9maWxlXCIsXG4gICAgICAgIFwiLU5vbkludGVyYWN0aXZlXCIsXG4gICAgICAgIFwiLUVuY29kZWRDb21tYW5kXCIsXG4gICAgICAgIEJ1ZmZlci5mcm9tKGxhdW5jaCwgXCJ1dGYxNmxlXCIpLnRvU3RyaW5nKFwiYmFzZTY0XCIpLFxuICAgICAgXSxcbiAgICAgIHtcbiAgICAgICAgY3dkOiBhbGlhcz8ucGF0aCA/PyBjd2QsXG4gICAgICAgIGVudjoge1xuICAgICAgICAgIC4uLnByb2Nlc3MuZW52LFxuICAgICAgICAgIFRFTVA6IHNjcmF0Y2guZGlyZWN0b3J5LFxuICAgICAgICAgIFRNUDogc2NyYXRjaC5kaXJlY3RvcnksXG4gICAgICAgICAgV09SS0JFTkNIX05BVElWRV9VVEY4X0NPTlNPTEU6IFwiMVwiLFxuICAgICAgICAgIFdPUktCRU5DSF9OQVRJVkVfQ09OU09MRV9SRVFVRVNUOiBKU09OLnN0cmluZ2lmeSh7XG4gICAgICAgICAgICBub2RlOiBwcm9jZXNzLmV4ZWNQYXRoLFxuICAgICAgICAgICAgY29tbWFuZExpbmU6IGFyZ3MubWFwKHdpbmRvd3NFeGVjdXRhYmxlQXJndW1lbnQpLmpvaW4oXCIgXCIpLFxuICAgICAgICAgICAgcmVzdWx0OiByZWNlaXB0LFxuICAgICAgICAgICAgc3RhZ2UsXG4gICAgICAgICAgfSksXG4gICAgICAgIH0sXG4gICAgICAgIHNpZ25hbDogY2FuY2VsbGF0aW9uLnNpZ25hbCxcbiAgICAgICAgb3duZXI6IHNjcmF0Y2gub3duZXIsXG4gICAgICB9LFxuICAgICk7XG4gICAgY2FuY2VsbGF0aW9uLnNpZ25hbC50aHJvd0lmQWJvcnRlZCgpO1xuICAgIGZhaWx1cmUgPSBwcm9jZXNzRmFpbHVyZShcIlVURi04IG5hdGl2ZSBidWlsZFwiLCBvdXRjb21lKTtcbiAgICBpZiAoIWZhaWx1cmUpIHtcbiAgICAgIGlmICghZXhpc3RzU3luYyhyZWNlaXB0KSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFxuICAgICAgICAgIGBCdWlsZCBjb25zb2xlIGVuZGVkIGJlZm9yZSBjb21tYW5kIGNvbXBsZXRpb24gKGxhc3Qgc3RhZ2U6ICR7ZXhpc3RzU3luYyhzdGFnZSkgPyByZWFkRmlsZVN5bmMoc3RhZ2UsIFwidXRmOFwiKS5zbGljZSgwLCAxMjgpIDogXCJub3Qgc3RhcnRlZFwifSlgLFxuICAgICAgICApO1xuICAgICAgY29uc3QgcmVzdWx0ID0gSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMocmVjZWlwdCwgXCJ1dGY4XCIpKSBhcyB7IHN0YXR1cz86IHVua25vd24gfTtcbiAgICAgIGlmIChcbiAgICAgICAgdHlwZW9mIHJlc3VsdC5zdGF0dXMgIT09IFwibnVtYmVyXCIgfHxcbiAgICAgICAgIU51bWJlci5pc0ludGVnZXIocmVzdWx0LnN0YXR1cykgfHxcbiAgICAgICAgcmVzdWx0LnN0YXR1cyA8IC0weDgwMDAwMDAwIHx8XG4gICAgICAgIHJlc3VsdC5zdGF0dXMgPiAweGZmZmZmZmZmXG4gICAgICApXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihcIkludmFsaWQgbmF0aXZlIGJ1aWxkIGV4aXQgc3RhdHVzXCIpO1xuICAgICAgaWYgKHJlc3VsdC5zdGF0dXMgIT09IDApIHRocm93IG5ldyBFcnJvcihgTmF0aXZlIGJ1aWxkIGZhaWxlZCAoc3RhdHVzPSR7U3RyaW5nKHJlc3VsdC5zdGF0dXMpfSlgKTtcbiAgICB9XG4gIH0gY2F0Y2ggKGVycm9yKSB7XG4gICAgZmFpbHVyZSA9IGVycm9yO1xuICB9XG4gIGF3YWl0IHNldHRsZUNsZWFudXAoW2NhbmNlbGxhdGlvbi5jbG9zZSwgc2NyYXRjaC5yZWxlYXNlXSwgZmFpbHVyZSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQTtBQUFBLEVBQ0U7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBQ1AsU0FBUyxxQkFBcUIscUJBQXFCO0FBQ25ELFNBQVMsc0JBQXNCO0FBQy9CLFNBQVMscUJBQXFCO0FBQzlCLFNBQVMsWUFBWSxvQkFBb0I7QUFDekMsU0FBUyxZQUFZO0FBQ3JCLFNBQVMsaUNBQWlDO0FBSTFDLE1BQU0sU0FBUyxPQUFPO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUFBQTtBQUFBO0FBQUE7QUEwRHRCLGVBQXNCLHNCQUFzQixNQUFnQixRQUFnQixNQUFNLFFBQVEsSUFBSSxHQUFrQjtBQUM5RyxNQUFJLFFBQVEsYUFBYSxRQUFTLE9BQU0sSUFBSSxNQUFNLDRDQUE0QztBQUM5RixRQUFNLFFBQVEsTUFBTSw0QkFBNEIsS0FBSyw2QkFBNkI7QUFDbEYsUUFBTSxVQUFVLFNBQVMsbUJBQW1CLDBCQUEwQixNQUFNLEdBQUcsTUFBTSxHQUNuRixlQUFlLG9CQUFvQixHQUNuQyxVQUFVLEtBQUssUUFBUSxXQUFXLGFBQWEsR0FDL0MsUUFBUSxLQUFLLFFBQVEsV0FBVyxXQUFXO0FBQzdDLE1BQUk7QUFDSixNQUFJO0FBQ0YsVUFBTSxVQUFVLE1BQU07QUFBQSxNQUNwQjtBQUFBLE1BQ0E7QUFBQSxRQUNFO0FBQUEsUUFDQTtBQUFBLFFBQ0E7QUFBQSxRQUNBO0FBQUEsUUFDQSxPQUFPLEtBQUssUUFBUSxTQUFTLEVBQUUsU0FBUyxRQUFRO0FBQUEsTUFDbEQ7QUFBQSxNQUNBO0FBQUEsUUFDRSxLQUFLLE9BQU8sUUFBUTtBQUFBLFFBQ3BCLEtBQUs7QUFBQSxVQUNILEdBQUcsUUFBUTtBQUFBLFVBQ1gsTUFBTSxRQUFRO0FBQUEsVUFDZCxLQUFLLFFBQVE7QUFBQSxVQUNiLCtCQUErQjtBQUFBLFVBQy9CLGtDQUFrQyxLQUFLLFVBQVU7QUFBQSxZQUMvQyxNQUFNLFFBQVE7QUFBQSxZQUNkLGFBQWEsS0FBSyxJQUFJLHlCQUF5QixFQUFFLEtBQUssR0FBRztBQUFBLFlBQ3pELFFBQVE7QUFBQSxZQUNSO0FBQUEsVUFDRixDQUFDO0FBQUEsUUFDSDtBQUFBLFFBQ0EsUUFBUSxhQUFhO0FBQUEsUUFDckIsT0FBTyxRQUFRO0FBQUEsTUFDakI7QUFBQSxJQUNGO0FBQ0EsaUJBQWEsT0FBTyxlQUFlO0FBQ25DLGNBQVUsZUFBZSxzQkFBc0IsT0FBTztBQUN0RCxRQUFJLENBQUMsU0FBUztBQUNaLFVBQUksQ0FBQyxXQUFXLE9BQU87QUFDckIsY0FBTSxJQUFJO0FBQUEsVUFDUiw4REFBOEQsV0FBVyxLQUFLLElBQUksYUFBYSxPQUFPLE1BQU0sRUFBRSxNQUFNLEdBQUcsR0FBRyxJQUFJLGFBQWE7QUFBQSxRQUM3STtBQUNGLFlBQU0sU0FBUyxLQUFLLE1BQU0sYUFBYSxTQUFTLE1BQU0sQ0FBQztBQUN2RCxVQUNFLE9BQU8sT0FBTyxXQUFXLFlBQ3pCLENBQUMsT0FBTyxVQUFVLE9BQU8sTUFBTSxLQUMvQixPQUFPLFNBQVMsZUFDaEIsT0FBTyxTQUFTO0FBRWhCLGNBQU0sSUFBSSxNQUFNLGtDQUFrQztBQUNwRCxVQUFJLE9BQU8sV0FBVyxFQUFHLE9BQU0sSUFBSSxNQUFNLCtCQUErQixPQUFPLE9BQU8sTUFBTSxDQUFDLEdBQUc7QUFBQSxJQUNsRztBQUFBLEVBQ0YsU0FBUyxPQUFPO0FBQ2QsY0FBVTtBQUFBLEVBQ1o7QUFDQSxRQUFNLGNBQWMsQ0FBQyxhQUFhLE9BQU8sUUFBUSxPQUFPLEdBQUcsT0FBTztBQUNwRTsiLCJuYW1lcyI6W10sImZpbGUiOiJhcHAvc3JjL2NvcmUvcnVudGltZS93aW5kb3dzLXV0ZjgtY29uc29sZS5tanMifQ==
