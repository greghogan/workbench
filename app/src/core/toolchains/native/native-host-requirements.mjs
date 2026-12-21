// Generated from native-host-requirements.mts; edit the TypeScript source.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
const markers = {
  rust: "rust-toolchain.toml",
  ruby: ".ruby-version",
  php: ".php-version",
  perl: ".perl-version",
  go: ".go-version"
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
    commands: goCompiler ? ["gcc"] : platform === "darwin" && buildTools ? ["brew"] : [],
    packages: [
      .../* @__PURE__ */ new Set([
        ...buildTools && (platform === "linux" || platform === "darwin" || platform === "win32") ? packages[platform] : [],
        ...platform === "linux" && architecture === "arm64" && languages.includes("raku") ? ["build-essential", "perl"] : [],
        ...platform === "linux" && languages.includes("perl") ? ["build-essential", "zlib1g-dev"] : [],
        ...platform === "linux" && languages.includes("elixir") ? ["build-essential", "libncurses-dev", "libssl-dev"] : [],
        ...platform === "linux" && languages.includes("browser") ? browserPackages : []
      ])
    ],
    pkgConfigPackages: buildTools && platform === "darwin" ? ["openssl@3", "libyaml", "libffi", "oniguruma", "libxml2", "curl"] : [],
    msvcLinker: platform === "win32" && languages.includes("rust")
  };
}
export {
  nativeHostLanguages,
  nativeHostRequirements
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1ob3N0LXJlcXVpcmVtZW50cy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5cbmNvbnN0IG1hcmtlcnMgPSB7XG4gIHJ1c3Q6IFwicnVzdC10b29sY2hhaW4udG9tbFwiLFxuICBydWJ5OiBcIi5ydWJ5LXZlcnNpb25cIixcbiAgcGhwOiBcIi5waHAtdmVyc2lvblwiLFxuICBwZXJsOiBcIi5wZXJsLXZlcnNpb25cIixcbiAgZ286IFwiLmdvLXZlcnNpb25cIixcbn07XG5jb25zdCBwYWNrYWdlcyA9IHtcbiAgbGludXg6IFtcbiAgICBcImJ1aWxkLWVzc2VudGlhbFwiLFxuICAgIFwicGtnLWNvbmZpZ1wiLFxuICAgIFwibGlic3NsLWRldlwiLFxuICAgIFwibGlieWFtbC1kZXZcIixcbiAgICBcImxpYmZmaS1kZXZcIixcbiAgICBcInpsaWIxZy1kZXZcIixcbiAgICBcImxpYnhtbDItZGV2XCIsXG4gICAgXCJsaWJvbmlnLWRldlwiLFxuICAgIFwibGliY3VybDQtb3BlbnNzbC1kZXZcIixcbiAgICBcImF1dG9jb25mXCIsXG4gIF0sXG4gIGRhcndpbjogW1wicGtnLWNvbmZpZ1wiLCBcIm9wZW5zc2xAM1wiLCBcImxpYnlhbWxcIiwgXCJsaWJmZmlcIiwgXCJvbmlndXJ1bWFcIiwgXCJhdXRvY29uZlwiLCBcImxpYnhtbDJcIiwgXCJsaWJpY29udlwiLCBcImN1cmxcIl0sXG4gIHdpbjMyOiBbXCJtaW5ndy13NjQtdWNydC14ODZfNjQtZ2NjXCIsIFwibWluZ3ctdzY0LXVjcnQteDg2XzY0LW1ha2VcIiwgXCJtYWtlXCJdLFxufTtcbmNvbnN0IGJyb3dzZXJQYWNrYWdlcyA9IFtcbiAgXCJsaWJnbGliMi4wLTB0NjRcIixcbiAgXCJsaWJuc3ByNFwiLFxuICBcImxpYm5zczNcIixcbiAgXCJsaWJhdGsxLjAtMHQ2NFwiLFxuICBcImxpYmF0ay1icmlkZ2UyLjAtMHQ2NFwiLFxuICBcImxpYmRidXMtMS0zXCIsXG4gIFwibGlieDExLTZcIixcbiAgXCJsaWJ4Y29tcG9zaXRlMVwiLFxuICBcImxpYnhkYW1hZ2UxXCIsXG4gIFwibGlieGV4dDZcIixcbiAgXCJsaWJ4Zml4ZXMzXCIsXG4gIFwibGlieHJhbmRyMlwiLFxuICBcImxpYmdibTFcIixcbiAgXCJsaWJleHBhdDFcIixcbiAgXCJsaWJ4Y2IxXCIsXG4gIFwibGlieGtiY29tbW9uMFwiLFxuICBcImxpYnVkZXYxXCIsXG4gIFwibGliYXNvdW5kMnQ2NFwiLFxuICBcImxpYmF0c3BpMi4wLTB0NjRcIixcbiAgXCJmb250cy1saWJlcmF0aW9uXCIsXG5dO1xuXG4vKiogQ0kgZGlzY292ZXJzIHRoZSBzYW1lIGxhbmd1YWdlIGlkZW50aXRpZXMgdXNlZCBieSBjaGVjayBlbnZpcm9ubWVudCBjb25zdHJ1Y3Rpb24uICovXG5leHBvcnQgZnVuY3Rpb24gbmF0aXZlSG9zdExhbmd1YWdlcyhyb290czogcmVhZG9ubHkgc3RyaW5nW10sIHJ1bnRpbWUgPSBcIlwiKTogc3RyaW5nW10ge1xuICBjb25zdCBsYW5ndWFnZXMgPSBPYmplY3QuZW50cmllcyhtYXJrZXJzKVxuICAgIC5maWx0ZXIoXG4gICAgICAoW2xhbmd1YWdlLCBtYXJrZXJdKSA9PlxuICAgICAgICByb290cy5zb21lKChyb290KSA9PiBleGlzdHNTeW5jKGpvaW4ocm9vdCwgbWFya2VyKSkpIHx8XG4gICAgICAgIChbXCJydWJ5XCIsIFwicGhwXCIsIFwicGVybFwiXS5pbmNsdWRlcyhsYW5ndWFnZSkgJiYgcnVudGltZSA9PT0gbGFuZ3VhZ2UpLFxuICAgIClcbiAgICAubWFwKChbbGFuZ3VhZ2VdKSA9PiBsYW5ndWFnZSk7XG4gIGlmIChcbiAgICBydW50aW1lID09PSBcInJha3Vkb1wiIHx8XG4gICAgcm9vdHMuc29tZSgocm9vdCkgPT4ge1xuICAgICAgY29uc3QgcGF0aCA9IGpvaW4ocm9vdCwgXCIudG9vbC12ZXJzaW9uc1wiKTtcbiAgICAgIHJldHVybiBleGlzdHNTeW5jKHBhdGgpICYmIC9eW1xcdCBdKnJha3Vkb1tcXHQgXS9tLnRlc3QocmVhZEZpbGVTeW5jKHBhdGgsIFwidXRmOFwiKSk7XG4gICAgfSlcbiAgKVxuICAgIGxhbmd1YWdlcy5wdXNoKFwicmFrdVwiKTtcbiAgaWYgKFxuICAgIHJ1bnRpbWUgPT09IFwiZXJsYW5nXCIgfHxcbiAgICByb290cy5zb21lKChyb290KSA9PiB7XG4gICAgICBjb25zdCBwYXRoID0gam9pbihyb290LCBcIi50b29sLXZlcnNpb25zXCIpO1xuICAgICAgcmV0dXJuIGV4aXN0c1N5bmMocGF0aCkgJiYgL15bXFx0IF0qZXJsYW5nW1xcdCBdL20udGVzdChyZWFkRmlsZVN5bmMocGF0aCwgXCJ1dGY4XCIpKTtcbiAgICB9KVxuICApXG4gICAgbGFuZ3VhZ2VzLnB1c2goXCJlbGl4aXJcIik7XG4gIGlmIChcbiAgICByb290cy5zb21lKChyb290KSA9PiB7XG4gICAgICBjb25zdCBwYXRoID0gam9pbihyb290LCBcIi50b29sLXZlcnNpb25zXCIpO1xuICAgICAgcmV0dXJuIGV4aXN0c1N5bmMocGF0aCkgJiYgL15bXFx0IF0qY2hyb21pdW0taGVhZGxlc3Mtc2hlbGxbXFx0IF0vbS50ZXN0KHJlYWRGaWxlU3luYyhwYXRoLCBcInV0ZjhcIikpO1xuICAgIH0pXG4gIClcbiAgICBsYW5ndWFnZXMucHVzaChcImJyb3dzZXJcIik7XG4gIHJldHVybiBsYW5ndWFnZXM7XG59XG5cbi8qKiBJbnRlcm5hbCBob3N0IFNESyByZXF1aXJlbWVudHM7IHNlbGVjdGVkIGxhbmd1YWdlL3Rvb2wgcGlucyByZW1haW4gdGhlaXIgb3duIGF1dGhvcml0aWVzLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIG5hdGl2ZUhvc3RSZXF1aXJlbWVudHMoXG4gIGxhbmd1YWdlczogcmVhZG9ubHkgc3RyaW5nW10sXG4gIHBsYXRmb3JtOiBOb2RlSlMuUGxhdGZvcm0gPSBwcm9jZXNzLnBsYXRmb3JtLFxuICBhcmNoaXRlY3R1cmU6IHN0cmluZyA9IHByb2Nlc3MuYXJjaCxcbikge1xuICBjb25zdCBnb0NvbXBpbGVyID0gcGxhdGZvcm0gPT09IFwid2luMzJcIiAmJiBsYW5ndWFnZXMuaW5jbHVkZXMoXCJnb1wiKTtcbiAgY29uc3QgYnVpbGRUb29scyA9IGxhbmd1YWdlcy5zb21lKChsYW5ndWFnZSkgPT4gbGFuZ3VhZ2UgPT09IFwicnVieVwiIHx8IGxhbmd1YWdlID09PSBcInBocFwiKSB8fCBnb0NvbXBpbGVyO1xuICByZXR1cm4ge1xuICAgIGNvbW1hbmRzOiBnb0NvbXBpbGVyID8gW1wiZ2NjXCJdIDogcGxhdGZvcm0gPT09IFwiZGFyd2luXCIgJiYgYnVpbGRUb29scyA/IFtcImJyZXdcIl0gOiBbXSxcbiAgICBwYWNrYWdlczogW1xuICAgICAgLi4ubmV3IFNldChbXG4gICAgICAgIC4uLihidWlsZFRvb2xzICYmIChwbGF0Zm9ybSA9PT0gXCJsaW51eFwiIHx8IHBsYXRmb3JtID09PSBcImRhcndpblwiIHx8IHBsYXRmb3JtID09PSBcIndpbjMyXCIpXG4gICAgICAgICAgPyBwYWNrYWdlc1twbGF0Zm9ybV1cbiAgICAgICAgICA6IFtdKSxcbiAgICAgICAgLi4uKHBsYXRmb3JtID09PSBcImxpbnV4XCIgJiYgYXJjaGl0ZWN0dXJlID09PSBcImFybTY0XCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwicmFrdVwiKVxuICAgICAgICAgID8gW1wiYnVpbGQtZXNzZW50aWFsXCIsIFwicGVybFwiXVxuICAgICAgICAgIDogW10pLFxuICAgICAgICAuLi4ocGxhdGZvcm0gPT09IFwibGludXhcIiAmJiBsYW5ndWFnZXMuaW5jbHVkZXMoXCJwZXJsXCIpID8gW1wiYnVpbGQtZXNzZW50aWFsXCIsIFwiemxpYjFnLWRldlwiXSA6IFtdKSxcbiAgICAgICAgLi4uKHBsYXRmb3JtID09PSBcImxpbnV4XCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwiZWxpeGlyXCIpXG4gICAgICAgICAgPyBbXCJidWlsZC1lc3NlbnRpYWxcIiwgXCJsaWJuY3Vyc2VzLWRldlwiLCBcImxpYnNzbC1kZXZcIl1cbiAgICAgICAgICA6IFtdKSxcbiAgICAgICAgLi4uKHBsYXRmb3JtID09PSBcImxpbnV4XCIgJiYgbGFuZ3VhZ2VzLmluY2x1ZGVzKFwiYnJvd3NlclwiKSA/IGJyb3dzZXJQYWNrYWdlcyA6IFtdKSxcbiAgICAgIF0pLFxuICAgIF0sXG4gICAgcGtnQ29uZmlnUGFja2FnZXM6XG4gICAgICBidWlsZFRvb2xzICYmIHBsYXRmb3JtID09PSBcImRhcndpblwiID8gW1wib3BlbnNzbEAzXCIsIFwibGlieWFtbFwiLCBcImxpYmZmaVwiLCBcIm9uaWd1cnVtYVwiLCBcImxpYnhtbDJcIiwgXCJjdXJsXCJdIDogW10sXG4gICAgbXN2Y0xpbmtlcjogcGxhdGZvcm0gPT09IFwid2luMzJcIiAmJiBsYW5ndWFnZXMuaW5jbHVkZXMoXCJydXN0XCIpLFxuICB9O1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyxZQUFZLG9CQUFvQjtBQUN6QyxTQUFTLFlBQVk7QUFFckIsTUFBTSxVQUFVO0FBQUEsRUFDZCxNQUFNO0FBQUEsRUFDTixNQUFNO0FBQUEsRUFDTixLQUFLO0FBQUEsRUFDTCxNQUFNO0FBQUEsRUFDTixJQUFJO0FBQ047QUFDQSxNQUFNLFdBQVc7QUFBQSxFQUNmLE9BQU87QUFBQSxJQUNMO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsRUFDRjtBQUFBLEVBQ0EsUUFBUSxDQUFDLGNBQWMsYUFBYSxXQUFXLFVBQVUsYUFBYSxZQUFZLFdBQVcsWUFBWSxNQUFNO0FBQUEsRUFDL0csT0FBTyxDQUFDLDZCQUE2Qiw4QkFBOEIsTUFBTTtBQUMzRTtBQUNBLE1BQU0sa0JBQWtCO0FBQUEsRUFDdEI7QUFBQSxFQUNBO0FBQUEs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
