// Generated from prepare-development.mts; edit the TypeScript source.
import { string } from "../app/src/core/runtime/values.mjs";
import { installImageTools, openImagePreparation } from "./prepare-image-tools.mjs";
const [builder, ...options] = process.argv.slice(2);
if (builder !== "native" && builder !== "nix" && builder !== "guix")
  throw new Error(
    "Use prepare-development.mjs native|nix|guix [--verify|--verify-tools|--tools-only|--dependencies-only|--acquire-only] [--path ROOT]... [--toolchain NAME] [--skip-ci-toolchains]"
  );
const selectedPaths = [];
let toolchain;
let skipCIToolchains = false;
const modes = ["verify", "verify-tools", "tools-only", "dependencies-only", "acquire-only"];
let mode = "prepare";
for (let index = 0; index < options.length; index++) {
  const option = options[index];
  const selected = modes.find((candidate) => option === `--${candidate}`);
  if (selected && mode === "prepare") mode = selected;
  else if (option === "--path" && options[index + 1] && !options[index + 1]?.startsWith("--"))
    selectedPaths.push(string(options[++index], "Missing preparation path"));
  else if (option === "--toolchain" && !toolchain && /^[a-z][a-z0-9_-]*$/.test(options[index + 1] ?? ""))
    toolchain = options[++index];
  else if (option === "--skip-ci-toolchains" && !skipCIToolchains) skipCIToolchains = true;
  else throw new Error(`Invalid preparation option: ${String(option)}`);
}
if (toolchain && builder !== "native") throw new Error("--toolchain selects a native preparation toolchain");
const toolchainArgs = toolchain ? ["--toolchain", toolchain] : [];
const verify = mode === "verify" || mode === "verify-tools";
if (!verify && builder !== "native")
  throw new Error(
    "Managed images are assembled by scripts/prepare-managed-development.mjs from their declared closures"
  );
const preparation = openImagePreparation(!verify);
const { root, run, cancellation } = preparation;
try {
  if (mode !== "acquire-only" || process.env.WORKBENCH_SCOPED_ACQUISITION !== "1") await run(["project", "add", root]);
  const paths = await preparation.paths(selectedPaths);
  if (!verify && mode !== "dependencies-only" && mode !== "acquire-only" && builder === "native")
    await installImageTools(preparation, paths, toolchain, skipCIToolchains);
  if (mode === "verify-tools") {
    for (const path of paths)
      await run(["shell", "--path", path, "--environment", builder, ...toolchainArgs, "--", "node", "--version"]);
  } else if (mode !== "tools-only") {
    for (const path of paths) {
      console.log(`::group::${verify ? "Offline verification" : "Prepare"}: ${builder} ${path}`);
      const selection = ["--path", path, "--environment", builder, ...toolchainArgs];
      if (!verify) await run(["prepare", ...selection]);
      if (mode !== "acquire-only" && mode !== "dependencies-only")
        await run(["check", ...selection, "--no-cache", "--role", "build", ...verify ? ["--role", "smoke"] : []]);
      console.log("::endgroup::");
    }
  }
} finally {
  cancellation.close();
}
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInByZXBhcmUtZGV2ZWxvcG1lbnQubXRzIl0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IHN0cmluZyB9IGZyb20gXCIuLi9hcHAvc3JjL2NvcmUvcnVudGltZS92YWx1ZXMubWpzXCI7XG5pbXBvcnQgeyBpbnN0YWxsSW1hZ2VUb29scywgb3BlbkltYWdlUHJlcGFyYXRpb24gfSBmcm9tIFwiLi9wcmVwYXJlLWltYWdlLXRvb2xzLm1qc1wiO1xuXG4vLyBTaGFyZWQgcmVjaXBlOiBhY3F1aXJlIGRlY2xhcmVkIGlucHV0cywgdGhlbiBwcm92ZSBmcmVzaCBvZmZsaW5lIGJ1aWxkcyBhbmQgc21va2UgZXhlY3V0aW9uLlxuY29uc3QgW2J1aWxkZXIsIC4uLm9wdGlvbnNdID0gcHJvY2Vzcy5hcmd2LnNsaWNlKDIpO1xuaWYgKGJ1aWxkZXIgIT09IFwibmF0aXZlXCIgJiYgYnVpbGRlciAhPT0gXCJuaXhcIiAmJiBidWlsZGVyICE9PSBcImd1aXhcIilcbiAgdGhyb3cgbmV3IEVycm9yKFxuICAgIFwiVXNlIHByZXBhcmUtZGV2ZWxvcG1lbnQubWpzIG5hdGl2ZXxuaXh8Z3VpeCBbLS12ZXJpZnl8LS12ZXJpZnktdG9vbHN8LS10b29scy1vbmx5fC0tZGVwZW5kZW5jaWVzLW9ubHl8LS1hY3F1aXJlLW9ubHldIFstLXBhdGggUk9PVF0uLi4gWy0tdG9vbGNoYWluIE5BTUVdIFstLXNraXAtY2ktdG9vbGNoYWluc11cIixcbiAgKTtcbmNvbnN0IHNlbGVjdGVkUGF0aHM6IHN0cmluZ1tdID0gW107XG5sZXQgdG9vbGNoYWluOiBzdHJpbmcgfCB1bmRlZmluZWQ7XG5sZXQgc2tpcENJVG9vbGNoYWlucyA9IGZhbHNlO1xuY29uc3QgbW9kZXMgPSBbXCJ2ZXJpZnlcIiwgXCJ2ZXJpZnktdG9vbHNcIiwgXCJ0b29scy1vbmx5XCIsIFwiZGVwZW5kZW5jaWVzLW9ubHlcIiwgXCJhY3F1aXJlLW9ubHlcIl0gYXMgY29uc3Q7XG5sZXQgbW9kZTogXCJwcmVwYXJlXCIgfCAodHlwZW9mIG1vZGVzKVtudW1iZXJdID0gXCJwcmVwYXJlXCI7XG5mb3IgKGxldCBpbmRleCA9IDA7IGluZGV4IDwgb3B0aW9ucy5sZW5ndGg7IGluZGV4KyspIHtcbiAgY29uc3Qgb3B0aW9uID0gb3B0aW9uc1tpbmRleF07XG4gIGNvbnN0IHNlbGVjdGVkID0gbW9kZXMuZmluZCgoY2FuZGlkYXRlKSA9PiBvcHRpb24gPT09IGAtLSR7Y2FuZGlkYXRlfWApO1xuICBpZiAoc2VsZWN0ZWQgJiYgbW9kZSA9PT0gXCJwcmVwYXJlXCIpIG1vZGUgPSBzZWxlY3RlZDtcbiAgZWxzZSBpZiAob3B0aW9uID09PSBcIi0tcGF0aFwiICYmIG9wdGlvbnNbaW5kZXggKyAxXSAmJiAhb3B0aW9uc1tpbmRleCArIDFdPy5zdGFydHNXaXRoKFwiLS1cIikpXG4gICAgc2VsZWN0ZWRQYXRocy5wdXNoKHN0cmluZyhvcHRpb25zWysraW5kZXhdLCBcIk1pc3NpbmcgcHJlcGFyYXRpb24gcGF0aFwiKSk7XG4gIGVsc2UgaWYgKG9wdGlvbiA9PT0gXCItLXRvb2xjaGFpblwiICYmICF0b29sY2hhaW4gJiYgL15bYS16XVthLXowLTlfLV0qJC8udGVzdChvcHRpb25zW2luZGV4ICsgMV0gPz8gXCJcIikpXG4gICAgdG9vbGNoYWluID0gb3B0aW9uc1srK2luZGV4XTtcbiAgZWxzZSBpZiAob3B0aW9uID09PSBcIi0tc2tpcC1jaS10b29sY2hhaW5zXCIgJiYgIXNraXBDSVRvb2xjaGFpbnMpIHNraXBDSVRvb2xjaGFpbnMgPSB0cnVlO1xuICBlbHNlIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBwcmVwYXJhdGlvbiBvcHRpb246ICR7U3RyaW5nKG9wdGlvbil9YCk7XG59XG5pZiAodG9vbGNoYWluICYmIGJ1aWxkZXIgIT09IFwibmF0aXZlXCIpIHRocm93IG5ldyBFcnJvcihcIi0tdG9vbGNoYWluIHNlbGVjdHMgYSBuYXRpdmUgcHJlcGFyYXRpb24gdG9vbGNoYWluXCIpO1xuY29uc3QgdG9vbGNoYWluQXJncyA9IHRvb2xjaGFpbiA/IFtcIi0tdG9vbGNoYWluXCIsIHRvb2xjaGFpbl0gOiBbXTtcbmNvbnN0IHZlcmlmeSA9IG1vZGUgPT09IFwidmVyaWZ5XCIgfHwgbW9kZSA9PT0gXCJ2ZXJpZnktdG9vbHNcIjtcbmlmICghdmVyaWZ5ICYmIGJ1aWxkZXIgIT09IFwibmF0aXZlXCIpXG4gIHRocm93IG5ldyBFcnJvcihcbiAgICBcIk1hbmFnZWQgaW1hZ2VzIGFyZSBhc3NlbWJsZWQgYnkgc2NyaXB0cy9wcmVwYXJlLW1hbmFnZWQtZGV2ZWxvcG1lbnQubWpzIGZyb20gdGhlaXIgZGVjbGFyZWQgY2xvc3VyZXNcIixcbiAgKTtcbmNvbnN0IHByZXBhcmF0aW9uID0gb3BlbkltYWdlUHJlcGFyYXRpb24oIXZlcmlmeSk7XG5jb25zdCB7IHJvb3QsIHJ1biwgY2FuY2VsbGF0aW9uIH0gPSBwcmVwYXJhdGlvbjtcbnRyeSB7XG4gIGlmIChtb2RlICE9PSBcImFjcXVpcmUtb25seVwiIHx8IHByb2Nlc3MuZW52LldPUktCRU5DSF9TQ09QRURfQUNRVUlTSVRJT04gIT09IFwiMVwiKSBhd2FpdCBydW4oW1wicHJvamVjdFwiLCBcImFkZFwiLCByb290XSk7XG4gIGNvbnN0IHBhdGhzID0gYXdhaXQgcHJlcGFyYXRpb24ucGF0aHMoc2VsZWN0ZWRQYXRocyk7XG4gIGlmICghdmVyaWZ5ICYmIG1vZGUgIT09IFwiZGVwZW5kZW5jaWVzLW9ubHlcIiAmJiBtb2RlICE9PSBcImFjcXVpcmUtb25seVwiICYmIGJ1aWxkZXIgPT09IFwibmF0aXZlXCIpXG4gICAgYXdhaXQgaW5zdGFsbEltYWdlVG9vbHMocHJlcGFyYXRpb24sIHBhdGhzLCB0b29sY2hhaW4sIHNraXBDSVRvb2xjaGFpbnMpO1xuICBpZiAobW9kZSA9PT0gXCJ2ZXJpZnktdG9vbHNcIikge1xuICAgIGZvciAoY29uc3QgcGF0aCBvZiBwYXRocylcbiAgICAgIGF3YWl0IHJ1bihbXCJzaGVsbFwiLCBcIi0tcGF0aFwiLCBwYXRoLCBcIi0tZW52aXJvbm1lbnRcIiwgYnVpbGRlciwgLi4udG9vbGNoYWluQXJncywgXCItLVwiLCBcIm5vZGVcIiwgXCItLXZlcnNpb25cIl0pO1xuICB9IGVsc2UgaWYgKG1vZGUgIT09IFwidG9vbHMtb25seVwiKSB7XG4gICAgZm9yIChjb25zdCBwYXRoIG9mIHBhdGhzKSB7XG4gICAgICBjb25zb2xlLmxvZyhgOjpncm91cDo6JHt2ZXJpZnkgPyBcIk9mZmxpbmUgdmVyaWZpY2F0aW9uXCIgOiBcIlByZXBhcmVcIn06ICR7YnVpbGRlcn0gJHtwYXRofWApO1xuICAgICAgY29uc3Qgc2VsZWN0aW9uID0gW1wiLS1wYXRoXCIsIHBhdGgsIFwiLS1lbnZpcm9ubWVudFwiLCBidWlsZGVyLCAuLi50b29sY2hhaW5BcmdzXTtcbiAgICAgIGlmICghdmVyaWZ5KSBhd2FpdCBydW4oW1wicHJlcGFyZVwiLCAuLi5zZWxlY3Rpb25dKTtcbiAgICAgIC8vIE9uZSBzZXR1cCBhbmQgYnVpbGQgc2Vzc2lvbiByZXRhaW5zIHRoZSBmcmVzaCBvdXRwdXRzIGZvciBzbW9rZSBleGVjdXRpb24uXG4gICAgICBpZiAobW9kZSAhPT0gXCJhY3F1aXJlLW9ubHlcIiAmJiBtb2RlICE9PSBcImRlcGVuZGVuY2llcy1vbmx5XCIpXG4gICAgICAgIGF3YWl0IHJ1bihbXCJjaGVja1wiLCAuLi5zZWxlY3Rpb24sIFwiLS1uby1jYWNoZVwiLCBcIi0tcm9sZVwiLCBcImJ1aWxkXCIsIC4uLih2ZXJpZnkgPyBbXCItLXJvbGVcIiwgXCJzbW9rZVwiXSA6IFtdKV0pO1xuICAgICAgY29uc29sZS5sb2coXCI6OmVuZGdyb3VwOjpcIik7XG4gICAgfVxuICB9XG59IGZpbmFsbHkge1xuICBjYW5jZWxsYXRpb24uY2xvc2UoKTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsY0FBYztBQUN2QixTQUFTLG1CQUFtQiw0QkFBNEI7QUFHeEQsTUFBTSxDQUFDLFNBQVMsR0FBRyxPQUFPLElBQUksUUFBUSxLQUFLLE1BQU0sQ0FBQztBQUNsRCxJQUFJLFlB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
