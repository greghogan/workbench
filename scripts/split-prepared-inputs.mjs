// Generated from split-prepared-inputs.mts; edit the TypeScript source.
import { isMainScript } from "./script-entry.mjs";
import {
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { strings } from "../app/src/core/runtime/values.mjs";
const toolLocations = ["cache/uv-python", "cache/container-tools", "cache/ci/rustup", "cache/ci/cargo/bin"];
function toolEntries(source) {
  const path = "cache/toolchains";
  const preparedProjectTools = /* @__PURE__ */ new Set(["vcpkg", "xdebug"]);
  return [
    ...toolLocations,
    ...existsSync(join(source, path)) ? readdirSync(join(source, path)).filter((name) => !preparedProjectTools.has(name)).map((name) => `${path}/${name}`) : []
  ];
}
function copyPreparedTools(source, output, installations) {
  [source, output] = layerPaths(source, output);
  const selected = /* @__PURE__ */ new Set();
  for (const installation of installations) {
    const path = relative(source, installation).split(sep).join("/");
    if (!/^(?:cache\/toolchains\/[^/]+\/[^/]+(?:\/[^/]+)*|cache\/uv-python\/[^/]+(?:\/[^/]+)*|cache\/ci\/rustup\/toolchains\/[^/]+)$/.test(
      path
    ))
      throw new Error(`Prepared installation is outside the tool layer: ${installation}`);
    if (/^cache\/toolchains\/(?:vcpkg|xdebug)\//.test(path)) continue;
    if (!lstatSync(installation).isDirectory() || relative(realpathSync(source), realpathSync(installation)).split(sep).join("/") !== path)
      throw new Error(`Invalid prepared installation: ${installation}`);
    selected.add(path);
    if (path.startsWith("cache/ci/rustup/toolchains/")) {
      for (const support of ["cache/ci/rustup/settings.toml", "cache/ci/cargo/bin"])
        if (existsSync(join(source, support))) selected.add(support);
    }
  }
  mkdirSync(output, { recursive: true });
  copyPreparedPaths([...selected].map((location) => [join(source, location), join(output, location)]));
}
function copyPreparedPaths(paths, omitted = /* @__PURE__ */ new Set()) {
  const links = /* @__PURE__ */ new Map();
  const duplicates = [];
  for (const [source, destination] of paths) {
    mkdirSync(dirname(destination), { recursive: true });
    cpSync(source, destination, {
      recursive: true,
      verbatimSymlinks: true,
      filter: (path, target) => {
        if (omitted.has(path)) return false;
        const stat = lstatSync(path, { bigint: true });
        if (stat.isFile() && stat.nlink > 1n && stat.ino > 0n) {
          const key = `${String(stat.dev)}:${String(stat.ino)}`;
          const first = links.get(key);
          if (first) duplicates.push([first, target]);
          else links.set(key, target);
        }
        return true;
      }
    });
  }
  for (const [first, duplicate] of duplicates) {
    rmSync(duplicate);
    linkSync(first, duplicate);
  }
}
function layerPaths(source, output) {
  source = resolve(source);
  output = resolve(output);
  const within = (root, path) => {
    const name = relative(root, path);
    return !isAbsolute(name) && name !== ".." && !name.startsWith(`..${sep}`);
  };
  if (within(source, output) || within(output, source))
    throw new Error("Prepared layer directories must be distinct and must not contain one another");
  if (existsSync(output)) throw new Error("Prepared layer output already exists");
  if (!lstatSync(source).isDirectory()) throw new Error("Prepared inputs must be a directory, not a file or link");
  return [source, output];
}
function copyPreparedDependencies(source, output) {
  [source, output] = layerPaths(source, output);
  const omitted = new Set(
    ["cache/builds", "cache/dependencies", ...toolEntries(source)].map((path) => join(source, path))
  );
  copyPreparedPaths([[source, output]], omitted);
}
if (isMainScript(import.meta.url)) {
  const [mode, source, output, receipt] = process.argv.slice(2);
  if (mode === "--tools-only" && source && output && receipt) {
    const selected = strings(JSON.parse(readFileSync(receipt, "utf8")), "Invalid prepared installation list");
    copyPreparedTools(source, output, selected);
  } else if (mode === "--dependencies-only" && source && output && !receipt) copyPreparedDependencies(source, output);
  else throw new Error("Supply --tools-only SOURCE OUTPUT RECEIPT or --dependencies-only SOURCE OUTPUT");
}
export {
  copyPreparedDependencies,
  copyPreparedTools
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbInNwbGl0LXByZXBhcmVkLWlucHV0cy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgaXNNYWluU2NyaXB0IH0gZnJvbSBcIi4vc2NyaXB0LWVudHJ5Lm1qc1wiO1xuaW1wb3J0IHtcbiAgY3BTeW5jLFxuICBleGlzdHNTeW5jLFxuICBsaW5rU3luYyxcbiAgbHN0YXRTeW5jLFxuICBta2RpclN5bmMsXG4gIHJlYWRkaXJTeW5jLFxuICByZWFkRmlsZVN5bmMsXG4gIHJlYWxwYXRoU3luYyxcbiAgcm1TeW5jLFxufSBmcm9tIFwibm9kZTpmc1wiO1xuaW1wb3J0IHsgZGlybmFtZSwgaXNBYnNvbHV0ZSwgam9pbiwgcmVsYXRpdmUsIHJlc29sdmUsIHNlcCB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHN0cmluZ3MgfSBmcm9tIFwiLi4vYXBwL3NyYy9jb3JlL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuXG5jb25zdCB0b29sTG9jYXRpb25zID0gW1wiY2FjaGUvdXYtcHl0aG9uXCIsIFwiY2FjaGUvY29udGFpbmVyLXRvb2xzXCIsIFwiY2FjaGUvY2kvcnVzdHVwXCIsIFwiY2FjaGUvY2kvY2FyZ28vYmluXCJdO1xuXG5mdW5jdGlvbiB0b29sRW50cmllcyhzb3VyY2U6IHN0cmluZyk6IHN0cmluZ1tdIHtcbiAgY29uc3QgcGF0aCA9IFwiY2FjaGUvdG9vbGNoYWluc1wiO1xuICAvLyBUaGVzZSBhcmUgaW5zdGFsbGVkIHdoaWxlIGFjcXVpcmluZyBhIEMvQysrIG9yIFBIUCBwcm9qZWN0J3MgbG9ja2VkIGRlcGVuZGVuY2llcy5cbiAgY29uc3QgcHJlcGFyZWRQcm9qZWN0VG9vbHMgPSBuZXcgU2V0KFtcInZjcGtnXCIsIFwieGRlYnVnXCJdKTtcbiAgcmV0dXJuIFtcbiAgICAuLi50b29sTG9jYXRpb25zLFxuICAgIC4uLihleGlzdHNTeW5jKGpvaW4oc291cmNlLCBwYXRoKSlcbiAgICAgID8gcmVhZGRpclN5bmMoam9pbihzb3VyY2UsIHBhdGgpKVxuICAgICAgICAgIC5maWx0ZXIoKG5hbWUpID0+ICFwcmVwYXJlZFByb2plY3RUb29scy5oYXMobmFtZSkpXG4gICAgICAgICAgLm1hcCgobmFtZSkgPT4gYCR7cGF0aH0vJHtuYW1lfWApXG4gICAgICA6IFtdKSxcbiAgXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvcHlQcmVwYXJlZFRvb2xzKHNvdXJjZTogc3RyaW5nLCBvdXRwdXQ6IHN0cmluZywgaW5zdGFsbGF0aW9uczogcmVhZG9ubHkgc3RyaW5nW10pIHtcbiAgW3NvdXJjZSwgb3V0cHV0XSA9IGxheWVyUGF0aHMoc291cmNlLCBvdXRwdXQpO1xuICBjb25zdCBzZWxlY3RlZCA9IG5ldyBTZXQ8c3RyaW5nPigpO1xuICBmb3IgKGNvbnN0IGluc3RhbGxhdGlvbiBvZiBpbnN0YWxsYXRpb25zKSB7XG4gICAgY29uc3QgcGF0aCA9IHJlbGF0aXZlKHNvdXJjZSwgaW5zdGFsbGF0aW9uKS5zcGxpdChzZXApLmpvaW4oXCIvXCIpO1xuICAgIGlmIChcbiAgICAgICEvXig/OmNhY2hlXFwvdG9vbGNoYWluc1xcL1teL10rXFwvW14vXSsoPzpcXC9bXi9dKykqfGNhY2hlXFwvdXYtcHl0aG9uXFwvW14vXSsoPzpcXC9bXi9dKykqfGNhY2hlXFwvY2lcXC9ydXN0dXBcXC90b29sY2hhaW5zXFwvW14vXSspJC8udGVzdChcbiAgICAgICAgcGF0aCxcbiAgICAgIClcbiAgICApXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFByZXBhcmVkIGluc3RhbGxhdGlvbiBpcyBvdXRzaWRlIHRoZSB0b29sIGxheWVyOiAke2luc3RhbGxhdGlvbn1gKTtcbiAgICBpZiAoL15jYWNoZVxcL3Rvb2xjaGFpbnNcXC8oPzp2Y3BrZ3x4ZGVidWcpXFwvLy50ZXN0KHBhdGgpKSBjb250aW51ZTtcbiAgICBpZiAoXG4gICAgICAhbHN0YXRTeW5jKGluc3RhbGxhdGlvbikuaXNEaXJlY3RvcnkoKSB8fFxuICAgICAgcmVsYXRpdmUocmVhbHBhdGhTeW5jKHNvdXJjZSksIHJlYWxwYXRoU3luYyhpbnN0YWxsYXRpb24pKS5zcGxpdChzZXApLmpvaW4oXCIvXCIpICE9PSBwYXRoXG4gICAgKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIHByZXBhcmVkIGluc3RhbGxhdGlvbjogJHtpbnN0YWxsYXRpb259YCk7XG4gICAgc2VsZWN0ZWQuYWRkKHBhdGgpO1xuICAgIGlmIChwYXRoLnN0YXJ0c1dpdGgoXCJjYWNoZS9jaS9ydXN0dXAvdG9vbGNoYWlucy9cIikpIHtcbiAgICAgIGZvciAoY29uc3Qgc3VwcG9ydCBvZiBbXCJjYWNoZS9jaS9ydXN0dXAvc2V0dGluZ3MudG9tbFwiLCBcImNhY2hlL2NpL2NhcmdvL2JpblwiXSlcbiAgICAgICAgaWYgKGV4aXN0c1N5bmMoam9pbihzb3VyY2UsIHN1cHBvcnQpKSkgc2VsZWN0ZWQuYWRkKHN1cHBvcnQpO1xuICAgIH1cbiAgfVxuICBta2RpclN5bmMob3V0cHV0LCB7IHJlY3Vyc2l2ZTogdHJ1ZSB9KTtcbiAgY29weVByZXBhcmVkUGF0aHMoWy4uLnNlbGVjdGVkXS5tYXAoKGxvY2F0aW9uKSA9PiBbam9pbihzb3VyY2UsIGxvY2F0aW9uKSwgam9pbihvdXRwdXQsIGxvY2F0aW9uKV0pKTtcbn1cblxuZnVuY3Rpb24gY29weVByZXBhcmVkUGF0aHMocGF0aHM6IFtzdHJpbmcsIHN0cmluZ11bXSwgb21pdHRlZDogUmVhZG9ubHlTZXQ8c3RyaW5nPiA9IG5ldyBTZXQoKSkge1xuICBjb25zdCBsaW5rcyA9IG5ldyBNYXA8c3RyaW5nLCBzdHJpbmc+KCk7XG4gIGNvbnN0IGR1cGxpY2F0ZXM6IFtzdHJpbmcsIHN0cmluZ11bXSA9IFtdO1xuICBmb3IgKGNvbnN0IFtzb3VyY2UsIGRlc3RpbmF0aW9uXSBvZiBwYXRocykge1xuICAgIG1rZGlyU3luYyhkaXJuYW1lKGRlc3RpbmF0aW9uKSwgeyByZWN1cnNpdmU6IHRydWUgfSk7XG4gICAgY3BTeW5jKHNvdXJjZSwgZGVzdGluYXRpb24sIHtcbiAgICAgIHJlY3Vyc2l2ZTogdHJ1ZSxcbiAgICAgIHZlcmJhdGltU3ltbGlua3M6IHRydWUsXG4gICAgICBmaWx0ZXI6IChwYXRoLCB0YXJnZXQpID0+IHtcbiAgICAgICAgaWYgKG9taXR0ZWQuaGFzKHBhdGgpKSByZXR1cm4gZmFsc2U7XG4gICAgICAgIGNvbnN0IHN0YXQgPSBsc3RhdFN5bmMocGF0aCwgeyBiaWdpbnQ6IHRydWUgfSk7XG4gICAgICAgIGlmIChzdGF0LmlzRmlsZSgpICYmIHN0YXQubmxpbmsgPiAxbiAmJiBzdGF0LmlubyA+IDBuKSB7XG4gICAgICAgICAgY29uc3Qga2V5ID0gYCR7U3RyaW5nKHN0YXQuZGV2KX06JHtTdHJpbmcoc3RhdC5pbm8pfWA7XG4gICAgICAgICAgY29uc3QgZmlyc3QgPSBsaW5rcy5nZXQoa2V5KTtcbiAgICAgICAgICBpZiAoZmlyc3QpIGR1cGxpY2F0ZXMucHVzaChbZmlyc3QsIHRhcmdldF0pO1xuICAgICAgICAgIGVsc2UgbGlua3Muc2V0KGtleSwgdGFyZ2V0KTtcbiAgICAgICAgfVxuICAgICAgICByZXR1cm4gdHJ1ZTtcbiAgICAgIH0sXG4gICAgfSk7XG4gIH1cbiAgLy8gQ29tcGlsZXIgaW5zdGFsbGF0aW9uIHJlY2VpcHRzIGRlcGVuZCBvbiBoYXJkIGxpbmtzIHN1cnZpdmluZyB0aGUgbGF5ZXIgY29weS5cbiAgZm9yIChjb25zdCBbZmlyc3QsIGR1cGxpY2F0ZV0gb2YgZHVwbGljYXRlcykge1xuICAgIHJtU3luYyhkdXBsaWNhdGUpO1xuICAgIGxpbmtTeW5jKGZpcnN0LCBkdXBsaWNhdGUpO1xuICB9XG59XG5cbmZ1bmN0aW9uIGxheWVyUGF0aHMoc291cmNlOiBzdHJpbmcsIG91dHB1dDogc3RyaW5nKTogW3N0cmluZywgc3RyaW5nXSB7XG4gIHNvdXJjZSA9IHJlc29sdmUoc291cmNlKTtcbiAgb3V0cHV0ID0gcmVzb2x2ZShvdXRwdXQpO1xuICBjb25zdCB3aXRoaW4gPSAocm9vdDogc3RyaW5nLCBwYXRoOiBzdHJpbmcpID0+IHtcbiAgICBjb25zdCBuYW1lID0gcmVsYXRpdmUocm9vdCwgcGF0aCk7XG4gICAgcmV0dXJuICFpc0Fic29sdXRlKG5hbWUpICYmIG5hbWUgIT09IFwiLi5cIiAmJiAhbmFtZS5zdGFydHNXaXRoKGAuLiR7c2VwfWApO1xuICB9O1xuICBpZiAod2l0aGluKHNvdXJjZSwgb3V0cHV0KSB8fCB3aXRoaW4ob3V0cHV0LCBzb3VyY2UpKVxuICAgIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmVkIGxheWVyIGRpcmVjdG9yaWVzIG11c3QgYmUgZGlzdGluY3QgYW5kIG11c3Qgbm90IGNvbnRhaW4gb25lIGFub3RoZXJcIik7XG4gIGlmIChleGlzdHNTeW5jKG91dHB1dCkpIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmVkIGxheWVyIG91dHB1dCBhbHJlYWR5IGV4aXN0c1wiKTtcbiAgaWYgKCFsc3RhdFN5bmMoc291cmNlKS5pc0RpcmVjdG9yeSgpKSB0aHJvdyBuZXcgRXJyb3IoXCJQcmVwYXJlZCBpbnB1dHMgbXVzdCBiZSBhIGRpcmVjdG9yeSwgbm90IGEgZmlsZSBvciBsaW5rXCIpO1xuICByZXR1cm4gW3NvdXJjZSwgb3V0cHV0XTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvcHlQcmVwYXJlZERlcGVuZGVuY2llcyhzb3VyY2U6IHN0cmluZywgb3V0cHV0OiBzdHJpbmcpIHtcbiAgW3NvdXJjZSwgb3V0cHV0XSA9IGxheWVyUGF0aHMoc291cmNlLCBvdXRwdXQpO1xuICBjb25zdCBvbWl0dGVkID0gbmV3IFNldChcbiAgICBbXCJjYWNoZS9idWlsZHNcIiwgXCJjYWNoZS9kZXBlbmRlbmNpZXNcIiwgLi4udG9vbEVudHJpZXMoc291cmNlKV0ubWFwKChwYXRoKSA9PiBqb2luKHNvdXJjZSwgcGF0aCkpLFxuICApO1xuICBjb3B5UHJlcGFyZWRQYXRocyhbW3NvdXJjZSwgb3V0cHV0XV0sIG9taXR0ZWQpO1xufVxuaWYgKGlzTWFpblNjcmlwdChpbXBvcnQubWV0YS51cmwpKSB7XG4gIGNvbnN0IFttb2RlLCBzb3VyY2UsIG91dHB1dCwgcmVjZWlwdF0gPSBwcm9jZXNzLmFyZ3Yuc2xpY2UoMik7XG4gIGlmIChtb2RlID09PSBcIi0tdG9vbHMtb25seVwiICYmIHNvdXJjZSAmJiBvdXRwdXQgJiYgcmVjZWlwdCkge1xuICAgIGNvbnN0IHNlbGVjdGVkID0gc3RyaW5ncyhKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhyZWNlaXB0LCBcInV0ZjhcIikpLCBcIkludmFsaWQgcHJlcGFyZWQgaW5zdGFsbGF0aW9uIGxpc3RcIik7XG4gICAgY29weVByZXBhcmVkVG9vbHMoc291cmNlLCBvdXRwdXQsIHNlbGVjdGVkKTtcbiAgfSBlbHNlIGlmIChtb2RlID09PSBcIi0tZGVwZW5kZW5jaWVzLW9ubHlcIiAmJiBzb3VyY2UgJiYgb3V0cHV0ICYmICFyZWNlaXB0KSBjb3B5UHJlcGFyZWREZXBlbmRlbmNpZXMoc291cmNlLCBvdXRwdXQpO1xuICBlbHNlIHRocm93IG5ldyBFcnJvcihcIlN1cHBseSAtLXRvb2xzLW9ubHkgU09VUkNFIE9VVFBVVCBSRUNFSVBUIG9yIC0tZGVwZW5kZW5jaWVzLW9ubHkgU09VUkNFIE9VVFBVVFwiKTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsb0JBQW9CO0FBQzdCO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsT0FDSztBQUNQLFNBQVMsU0FBUyxZQUFZLE1BQU0sVUFBVSxTQUFTLFdBQVc7QUFDbEUsU0FBUyxlQUFlO0FBRXhCLE1BQU0sZ0JBQWdCLENBQUMsbUJBQW1CLHlCQUF5QixtQkFBbUIsb0JBQW9CO0FBRTFHLFNBQVMsWUFBWSxRQUEwQjtBQUM3QyxRQUFNLE9BQU87QUFFYixRQUFNLHVCQUF1QixvQkFBSSxJQUFJLENBQUMsU0FBUyxRQUFRLENBQUM7QUFDeEQsU0FBTztBQUFBLElBQ0wsR0FBRztBQUFBLElBQ0gsR0FBSSxXQUFXLEtBQUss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
