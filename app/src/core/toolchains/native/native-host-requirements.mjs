// Generated from native-host-requirements.mts; edit the TypeScript source.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
const markers = {
  rust: "rust-toolchain.toml",
  ruby: ".ruby-version",
  php: ".php-version",
  perl: ".perl-version",
  go: ".go-version",
  ocaml: ".ocaml-version",
  haskell: "cabal.project"
};
const packages = {
  linux: [
    "build-essential",
    "pkg-config",
    "libssl-dev",
    "libyaml-dev",
    "libffi-dev",
    "zlib1g-dev",
    "libxml2-dev",
    "libonig-dev",
    "libcurl4-openssl-dev",
    "autoconf"
  ],
  darwin: ["pkg-config", "openssl@3", "libyaml", "libffi", "oniguruma", "autoconf", "libxml2", "libiconv", "curl"],
  win32: ["mingw-w64-ucrt-x86_64-gcc", "mingw-w64-ucrt-x86_64-make", "make"]
};
const browserPackages = [
  "libglib2.0-0t64",
  "libnspr4",
  "libnss3",
  "libatk1.0-0t64",
  "libatk-bridge2.0-0t64",
  "libdbus-1-3",
  "libx11-6",
  "libxcomposite1",
  "libxdamage1",
  "libxext6",
  "libxfixes3",
  "libxrandr2",
  "libgbm1",
  "libexpat1",
  "libxcb1",
  "libxkbcommon0",
  "libudev1",
  "libasound2t64",
  "libatspi2.0-0t64",
  "fonts-liberation"
];
function nativeHostLanguages(roots, runtime = "") {
  const languages = Object.entries(markers).filter(
    ([language, marker]) => roots.some((root) => existsSync(join(root, marker))) || ["ruby", "php", "perl"].includes(language) && runtime === language
  ).map(([language]) => language);
  if (!languages.includes("haskell") && roots.some(
    (root) => existsSync(root) && readdirSync(root, { withFileTypes: true }).some((file) => file.isFile() && file.name.endsWith(".cabal"))
  ))
    languages.push("haskell");
  if (runtime === "rakudo" || roots.some((root) => {
    const path = join(root, ".tool-versions");
    return existsSync(path) && /^[\t ]*rakudo[\t ]/m.test(readFileSync(path, "utf8"));
  }))
    languages.push("raku");
  if (runtime === "erlang" || roots.some((root) => {
    const path = join(root, ".tool-versions");
    return existsSync(path) && /^[\t ]*erlang[\t ]/m.test(readFileSync(path, "utf8"));
  }))
    languages.push("elixir");
  if (roots.some((root) => {
    const path = join(root, ".tool-versions");
    return existsSync(path) && /^[\t ]*chromium-headless-shell[\t ]/m.test(readFileSync(path, "utf8"));
  }))
    languages.push("browser");
  return languages;
}
function nativeHostRequirements(languages, platform = process.platform, architecture = process.arch) {
  const goCompiler = platform === "win32" && languages.includes("go");
  const buildTools = languages.some((language) => language === "ruby" || language === "php") || goCompiler;
  return {
    commands: [
      ...goCompiler || platform === "win32" && languages.includes("ocaml") ? ["gcc"] : [],
      ...platform === "win32" && languages.includes("ocaml") ? ["make"] : [],
      ...platform === "linux" && languages.includes("haskell") ? ["cc", "ld", "make"] : [],
      ...platform === "darwin" && buildTools ? ["brew"] : []
    ],
    packages: [
      .../* @__PURE__ */ new Set([
        ...buildTools && (platform === "linux" || platform === "darwin" || platform === "win32") ? packages[platform] : [],
        ...platform === "linux" && architecture === "arm64" && languages.includes("raku") ? ["build-essential", "perl"] : [],
        ...platform === "linux" && languages.includes("perl") ? ["build-essential", "zlib1g-dev"] : [],
        ...platform === "linux" && languages.includes("elixir") ? ["build-essential", "libncurses-dev", "libssl-dev"] : [],
        ...platform === "linux" && languages.includes("ocaml") ? ["build-essential"] : [],
        ...platform === "win32" && languages.includes("ocaml") ? packages.win32 : [],
        ...platform === "linux" && languages.includes("haskell") ? ["build-essential", "libgmp-dev", "libffi-dev", "libncurses-dev"] : [],
        ...platform === "linux" && languages.includes("browser") ? browserPackages : []
      ])
    ],
    pkgConfigPackages: buildTools && platform === "darwin" ? ["openssl@3", "libyaml", "libffi", "oniguruma", "libxml2", "curl"] : [],
    msvcLinker: platform === "win32" && languages.includes("rust")
  };
}
function linuxImageSdkPackages(architecture, browser = false) {
  return nativeHostRequirements(
    ["ruby", "php", "perl", "raku", "elixir", "ocaml", "haskell", ...browser ? ["browser"] : []],
    "linux",
    architecture
  ).packages;
}
export {
  linuxImageSdkPackages,
  nativeHostLanguages,
  nativeHostRequirements
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1ob3N0LXJlcXVpcmVtZW50cy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZGRpclN5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBqb2luIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuXG5jb25zdCBtYXJrZXJzID0ge1xuICBydXN0OiBcInJ1c3QtdG9vbGNoYWluLnRvbWxcIixcbiAgcnVieTogXCIucnVieS12ZXJzaW9uXCIsXG4gIHBocDogXCIucGhwLXZlcnNpb25cIixcbiAgcGVybDogXCIucGVybC12ZXJzaW9uXCIsXG4gIGdvOiBcIi5nby12ZXJzaW9uXCIsXG4gIG9jYW1sOiBcIi5vY2FtbC12ZXJzaW9uXCIsXG4gIGhhc2tlbGw6IFwiY2FiYWwucHJvamVjdFwiLFxufTtcbmNvbnN0IHBhY2thZ2VzID0ge1xuICBsaW51eDogW1xuICAgIFwiYnVpbGQtZXNzZW50aWFsXCIsXG4gICAgXCJwa2ctY29uZmlnXCIsXG4gICAgXCJsaWJzc2wtZGV2XCIsXG4gICAgXCJsaWJ5YW1sLWRldlwiLFxuICAgIFwibGliZmZpLWRldlwiLFxuICAgIFwiemxpYjFnLWRldlwiLFxuICAgIFwibGlieG1sMi1kZXZcIixcbiAgICBcImxpYm9uaWctZGV2XCIsXG4gICAgXCJsaWJjdXJsNC1vcGVuc3NsLWRldlwiLFxuICAgIFwiYXV0b2NvbmZcIixcbiAgXSxcbiAgZGFyd2luOiBbXCJwa2ctY29uZmlnXCIsIFwib3BlbnNzbEAzXCIsIFwibGlieWFtbFwiLCBcImxpYmZmaVwiLCBcIm9uaWd1cnVtYVwiLCBcImF1dG9jb25mXCIsIFwibGlieG1sMlwiLCBcImxpYmljb252XCIsIFwiY3VybFwiXSxcbiAgd2luMzI6IFtcIm1pbmd3LXc2NC11Y3J0LXg4Nl82NC1nY2NcIiwgXCJtaW5ndy13NjQtdWNydC14ODZfNjQtbWFrZVwiLCBcIm1ha2VcIl0sXG59O1xuY29uc3QgYnJvd3NlclBhY2thZ2VzID0gW1xuICBcImxpYmdsaWIyLjAtMHQ2NFwiLFxuICBcImxpYm5zcHI0XCIsXG4gIFwibGlibnNzM1wiLFxuICBcImxpYmF0azEuMC0wdDY0XCIsXG4gIFwibGliYXRrLWJyaWRnZTIuMC0wdDY0XCIsXG4gIFwibGliZGJ1cy0xLTNcIixcbiAgXCJsaWJ4MTEtNlwiLFxuICBcImxpYnhjb21wb3NpdGUxXCIsXG4gIFwibGlieGRhbWFnZTFcIixcbiAgXCJsaWJ4ZXh0NlwiLFxuICBcImxpYnhmaXhlczNcIixcbiAgXCJsaWJ4cmFuZHIyXCIsXG4gIFwibGliZ2JtMVwiLFxuICBcImxpYmV4cGF0MVwiLFxuICBcImxpYnhjYjFcIixcbiAgXCJsaWJ4a2Jjb21tb24wXCIsXG4gIFwibGlidWRldjFcIixcbiAgXCJsaWJhc291bmQydDY0XCIsXG4gIFwibGliYXRzcGkyLjAtMHQ2NFwiLFxuICBcImZvbnRzLWxpYmVyYXRpb25cIixcbl07XG5cbi8qKiBDSSBkaXNjb3ZlcnMgdGhlIHNhbWUgbGFuZ3VhZ2UgaWRlbnRpdGllcyB1c2VkIGJ5IGNoZWNrIGVudmlyb25tZW50IGNvbnN0cnVjdGlvbi4gKi9cbmV4cG9ydCBmdW5jdGlvbiBuYXRpdmVIb3N0TGFuZ3VhZ2VzKHJvb3RzOiByZWFkb25seSBzdHJpbmdbXSwgcnVudGltZSA9IFwiXCIpOiBzdHJpbmdbXSB7XG4gIGNvbnN0IGxhbmd1YWdlcyA9IE9iamVjdC5lbnRyaWVzKG1hcmtlcnMpXG4gICAgLmZpbHRlcihcbiAgICAgIChbbGFuZ3VhZ2UsIG1hcmtlcl0pID0+XG4gICAgICAgIHJvb3RzLnNvbWUoKHJvb3QpID0+IGV4aXN0c1N5bmMoam9pbihyb290LCBtYXJrZXIpKSkgfHxcbiAgICAgICAgKFtcInJ1YnlcIiwgXCJwaHBcIiwgXCJwZXJsXCJdLmluY2x1ZGVzKGxhbmd1YWdlKSAmJiBydW50aW1lID09PSBsYW5ndWFnZSksXG4gICAgKVxuICAgIC5tYXAoKFtsYW5ndWFnZV0pID0+IGxhbmd1YWdlKTtcbiAgaWYgKFxuICAgICFsYW5ndWFnZXMuaW5jbHVkZXMoXCJoYXNrZWxsXCIpICYmXG4gICAgcm9vdHMuc29tZShcbiAgICAgIChyb290KSA9PlxuICAgICAgICBleGlzdHNTeW5jKHJvb3QpICYmXG4gICAgICAgIHJlYWRkaXJTeW5jKHJvb3QsIHsgd2l0aEZpbGVUeXBlczogdHJ1ZSB9KS5zb21lKChmaWxlKSA9PiBmaWxlLmlzRmlsZSgpICYmIGZpbGUubmFtZS5lbmRzV2l0aChcIi5jYWJhbFwiKSksXG4gICAgKVxuICApXG4gICAgbGFuZ3VhZ2VzLnB1c2goXCJoYXNrZWxsXCIpO1xuICBpZiAoXG4gICAgcnVudGltZSA9PT0gXCJyYWt1ZG9cIiB8fFxuICAgIHJvb3RzLnNvbWUoKHJvb3QpID0+IHtcbiAgICAgIGNvbnN0IHBhdGggPSBqb2luKHJvb3QsIFwiLnRvb2wtdmVyc2lvbnNcIik7XG4gICAgICByZXR1cm4gZXhpc3RzU3luYyhwYXRoKSAmJiAvXltcXHQgXSpyYWt1ZG9bXFx0IF0vbS50ZXN0KHJlYWRGaWxlU3luYyhwYXRoLCBcInV0ZjhcIikpO1xuICAgIH0pXG4gIClcbiAgICBsYW5ndWFnZXMucHVzaChcInJha3VcIik7XG4gIGlmIChcbiAgICBydW50aW1lID09PSBcImVybGFuZ1wiIHx8XG4gICAgcm9vdHMuc29tZSgocm9vdCkgPT4ge1xuICAgICAgY29uc3QgcGF0aCA9IGpvaW4ocm9vdCwgXCIudG9vbC12ZXJzaW9uc1wiKTtcbiAgICAgIHJldHVybiBleGlzdHNTeW5jKHBhdGgpICYmIC9eW1xcdCBdKmVybGFuZ1tcXHQgXS9tLnRlc3QocmVhZEZpbGVTeW5jKHBhdGgsIFwidXRmOFwiKSk7XG4gICAgfSlcbiAgKVxuICAgIGxhbmd1YWdlcy5wdXNoKFwiZWxpeGlyXCIpO1xuICBpZiAoXG4gICAgcm9vdHMuc29tZSgocm9vdCkgPT4ge1xuICAgICAgY29uc3QgcGF0aCA9IGpvaW4ocm9vdCwgXCIudG9vbC12ZXJzaW9uc1wiKTtcbiAgICAgIHJldHVybiBleGlzdHNTeW5jKHBhdGgpICYmIC9eW1xcdCBdKmNocm9taXVtLWhlYWRsZXNzLXNoZWxsW1xcdCBdL20udGVzdChyZWFkRmlsZVN5bmMocGF0aCwgXCJ1dGY4XCIpKTtcbiAgICB9KVxuICApXG4gICAgbGFuZ3VhZ2VzLnB1c2goXCJicm93c2VyXCIpO1xuICByZXR1cm4gbGFuZ3VhZ2VzO1xufVxuXG4vKiogSW50ZXJuYWwgaG9zdCBTREsgcmVxdWlyZW1lbnRzOyBzZWxlY3RlZCBsYW5ndWFnZS90b29sIHBpbnMgcmVtYWluIHRoZWlyIG93biBhdXRob3JpdGllcy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBuYXRpdmVIb3N0UmVxdWlyZW1lbnRzKFxuICBsYW5ndWFnZXM6IHJlYWRvbmx5IHN0cmluZ1tdLFxuICBwbGF0Zm9ybTogTm9kZUpTLlBsYXRmb3JtID0gcHJvY2Vzcy5wbGF0Zm9ybSxcbiAgYXJjaGl0ZWN0dXJlOiBzdHJpbmcgPSBwcm9jZXNzLmFyY2gsXG4pIHtcbiAgY29uc3QgZ29Db21waWxlciA9IHBsYXRmb3JtID09PSBcIndpbjMyXCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwiZ29cIik7XG4gIGNvbnN0IGJ1aWxkVG9vbHMgPSBsYW5ndWFnZXMuc29tZSgobGFuZ3VhZ2UpID0+IGxhbmd1YWdlID09PSBcInJ1YnlcIiB8fCBsYW5ndWFnZSA9PT0gXCJwaHBcIikgfHwgZ29Db21waWxlcjtcbiAgcmV0dXJuIHtcbiAgICBjb21tYW5kczogW1xuICAgICAgLi4uKGdvQ29tcGlsZXIgfHwgKHBsYXRmb3JtID09PSBcIndpbjMyXCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwib2NhbWxcIikpID8gW1wiZ2NjXCJdIDogW10pLFxuICAgICAgLi4uKHBsYXRmb3JtID09PSBcIndpbjMyXCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwib2NhbWxcIikgPyBbXCJtYWtlXCJdIDogW10pLFxuICAgICAgLi4uKHBsYXRmb3JtID09PSBcImxpbnV4XCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwiaGFza2VsbFwiKSA/IFtcImNjXCIsIFwibGRcIiwgXCJtYWtlXCJdIDogW10pLFxuICAgICAgLi4uKHBsYXRmb3JtID09PSBcImRhcndpblwiICYmIGJ1aWxkVG9vbHMgPyBbXCJicmV3XCJdIDogW10pLFxuICAgIF0sXG4gICAgcGFja2FnZXM6IFtcbiAgICAgIC4uLm5ldyBTZXQoW1xuICAgICAgICAuLi4oYnVpbGRUb29scyAmJiAocGxhdGZvcm0gPT09IFwibGludXhcIiB8fCBwbGF0Zm9ybSA9PT0gXCJkYXJ3aW5cIiB8fCBwbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiKVxuICAgICAgICAgID8gcGFja2FnZXNbcGxhdGZvcm1dXG4gICAgICAgICAgOiBbXSksXG4gICAgICAgIC4uLihwbGF0Zm9ybSA9PT0gXCJsaW51eFwiICYmIGFyY2hpdGVjdHVyZSA9PT0gXCJhcm02NFwiICYmIGxhbmd1YWdlcy5pbmNsdWRlcyhcInJha3VcIilcbiAgICAgICAgICA/IFtcImJ1aWxkLWVzc2VudGlhbFwiLCBcInBlcmxcIl1cbiAgICAgICAgICA6IFtdKSxcbiAgICAgICAgLi4uKHBsYXRmb3JtID09PSBcImxpbnV4XCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwicGVybFwiKSA/IFtcImJ1aWxkLWVzc2VudGlhbFwiLCBcInpsaWIxZy1kZXZcIl0gOiBbXSksXG4gICAgICAgIC4uLihwbGF0Zm9ybSA9PT0gXCJsaW51eFwiICYmIGxhbmd1YWdlcy5pbmNsdWRlcyhcImVsaXhpclwiKVxuICAgICAgICAgID8gW1wiYnVpbGQtZXNzZW50aWFsXCIsIFwibGlibmN1cnNlcy1kZXZcIiwgXCJsaWJzc2wtZGV2XCJdXG4gICAgICAgICAgOiBbXSksXG4gICAgICAgIC4uLihwbGF0Zm9ybSA9PT0gXCJsaW51eFwiICYmIGxhbmd1YWdlcy5pbmNsdWRlcyhcIm9jYW1sXCIpID8gW1wiYnVpbGQtZXNzZW50aWFsXCJdIDogW10pLFxuICAgICAgICAuLi4ocGxhdGZvcm0gPT09IFwid2luMzJcIiAmJiBsYW5ndWFnZXMuaW5jbHVkZXMoXCJvY2FtbFwiKSA/IHBhY2thZ2VzLndpbjMyIDogW10pLFxuICAgICAgICAuLi4ocGxhdGZvcm0gPT09IFwibGludXhcIiAmJiBsYW5ndWFnZXMuaW5jbHVkZXMoXCJoYXNrZWxsXCIpXG4gICAgICAgICAgPyBbXCJidWlsZC1lc3NlbnRpYWxcIiwgXCJsaWJnbXAtZGV2XCIsIFwibGliZmZpLWRldlwiLCBcImxpYm5jdXJzZXMtZGV2XCJdXG4gICAgICAgICAgOiBbXSksXG4gICAgICAgIC4uLihwbGF0Zm9ybSA9PT0gXCJsaW51eFwiICYmIGxhbmd1YWdlcy5pbmNsdWRlcyhcImJyb3dzZXJcIikgPyBicm93c2VyUGFja2FnZXMgOiBbXSksXG4gICAgICBdKSxcbiAgICBdLFxuICAgIHBrZ0NvbmZpZ1BhY2thZ2VzOlxuICAgICAgYnVpbGRUb29scyAmJiBwbGF0Zm9ybSA9PT0gXCJkYXJ3aW5cIiA/IFtcIm9wZW5zc2xAM1wiLCBcImxpYnlhbWxcIiwgXCJsaWJmZmlcIiwgXCJvbmlndXJ1bWFcIiwgXCJsaWJ4bWwyXCIsIFwiY3VybFwiXSA6IFtdLFxuICAgIG1zdmNMaW5rZXI6IHBsYXRmb3JtID09PSBcIndpbjMyXCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwicnVzdFwiKSxcbiAgfTtcbn1cblxuLyoqIEEgcmV1c2FibGUgTGludXggcnVudGltZSBtdXN0IHNhdGlzZnkgdGhlIHNhbWUgU0RLIGRlY2xhcmF0aW9ucyBhcyBhIGZvY3VzZWQgaG9zdGVkIGpvYi4gKi9cbmV4cG9ydCBmdW5jdGlvbiBsaW51eEltYWdlU2RrUGFja2FnZXMoYXJjaGl0ZWN0dXJlOiBzdHJpbmcsIGJyb3dzZXIgPSBmYWxzZSk6IHN0cmluZ1tdIHtcbiAgcmV0dXJuIG5hdGl2ZUhvc3RSZXF1aXJlbWVudHMoXG4gICAgW1wicnVieVwiLCBcInBocFwiLCBcInBlcmxcIiwgXCJyYWt1XCIsIFwiZWxpeGlyXCIsIFwib2NhbWxcIiwgXCJoYXNrZWxsXCIsIC4uLihicm93c2VyID8gW1wiYnJvd3NlclwiXSA6IFtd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QztBQUFBLFFBQ0wsR0FBSSxhQUFhLFdBQVcsVUFBVSxTQUFTLFNBQVMsSUFBSSxrQkFBa0IsQ0FBQztBQUFBLE1BQ2pGLENBQUM7QUFBQSxJQUNIO0FBQUEsSUFDQSxtQkFDRSxjQUFjLGFBQWEsV0FBVyxDQUFDLGFBQWEsV0FBVyxVQUFVLGFBQWEsV0FBVyxNQUFNLElBQUksQ0FBQztBQUFBLElBQzlHLFlBQVksYUFBYSxXQUFXLFVBQVUsU0FBUyxNQUFNO0FBQUEsRUFDL0Q7QUFDRjtBQUdPLFNBQVMsc0JBQXNCLGNBQXNCLFVBQVUsT0FBaUI7QUFDckYsU0FBTztBQUFBLElBQ0wsQ0FBQyxRQUFRLE9BQU8sUUFBUSxRQUFRLFVBQVUsU0FBUyxXQUFXLEdBQUksVUFBVSxDQUFDLFNBQVMsSUFBSSxDQUFDLENBQUU7QUFBQSxJQUM3RjtBQUFBLElBQ0E7QUFBQSxFQUNGLEVBQUU7QUFDSjsiLCJuYW1lcyI6W10sImZpbGUiOiJhcHAvc3JjL2NvcmUvdG9vbGNoYWlucy9uYXRpdmUvbmF0aXZlLWhvc3QtcmVxdWlyZW1lbnRzLm1qcyJ9
