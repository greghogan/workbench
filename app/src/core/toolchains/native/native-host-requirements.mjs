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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5hdGl2ZS1ob3N0LXJlcXVpcmVtZW50cy5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5cbmNvbnN0IG1hcmtlcnMgPSB7XG4gIHJ1c3Q6IFwicnVzdC10b29sY2hhaW4udG9tbFwiLFxuICBydWJ5OiBcIi5ydWJ5LXZlcnNpb25cIixcbiAgcGhwOiBcIi5waHAtdmVyc2lvblwiLFxuICBwZXJsOiBcIi5wZXJsLXZlcnNpb25cIixcbiAgZ286IFwiLmdvLXZlcnNpb25cIixcbn07XG5jb25zdCBwYWNrYWdlcyA9IHtcbiAgbGludXg6IFtcbiAgICBcImJ1aWxkLWVzc2VudGlhbFwiLFxuICAgIFwicGtnLWNvbmZpZ1wiLFxuICAgIFwibGlic3NsLWRldlwiLFxuICAgIFwibGlieWFtbC1kZXZcIixcbiAgICBcImxpYmZmaS1kZXZcIixcbiAgICBcInpsaWIxZy1kZXZcIixcbiAgICBcImxpYnhtbDItZGV2XCIsXG4gICAgXCJsaWJvbmlnLWRldlwiLFxuICAgIFwibGliY3VybDQtb3BlbnNzbC1kZXZcIixcbiAgICBcImF1dG9jb25mXCIsXG4gIF0sXG4gIGRhcndpbjogW1wicGtnLWNvbmZpZ1wiLCBcIm9wZW5zc2xAM1wiLCBcImxpYnlhbWxcIiwgXCJsaWJmZmlcIiwgXCJvbmlndXJ1bWFcIiwgXCJhdXRvY29uZlwiLCBcImxpYnhtbDJcIiwgXCJsaWJpY29udlwiLCBcImN1cmxcIl0sXG4gIHdpbjMyOiBbXCJtaW5ndy13NjQtdWNydC14ODZfNjQtZ2NjXCIsIFwibWluZ3ctdzY0LXVjcnQteDg2XzY0LW1ha2VcIiwgXCJtYWtlXCJdLFxufTtcbmNvbnN0IGJyb3dzZXJQYWNrYWdlcyA9IFtcbiAgXCJsaWJnbGliMi4wLTB0NjRcIixcbiAgXCJsaWJuc3ByNFwiLFxuICBcImxpYm5zczNcIixcbiAgXCJsaWJhdGsxLjAtMHQ2NFwiLFxuICBcImxpYmF0ay1icmlkZ2UyLjAtMHQ2NFwiLFxuICBcImxpYmRidXMtMS0zXCIsXG4gIFwibGlieDExLTZcIixcbiAgXCJsaWJ4Y29tcG9zaXRlMVwiLFxuICBcImxpYnhkYW1hZ2UxXCIsXG4gIFwibGlieGV4dDZcIixcbiAgXCJsaWJ4Zml4ZXMzXCIsXG4gIFwibGlieHJhbmRyMlwiLFxuICBcImxpYmdibTFcIixcbiAgXCJsaWJleHBhdDFcIixcbiAgXCJsaWJ4Y2IxXCIsXG4gIFwibGlieGtiY29tbW9uMFwiLFxuICBcImxpYnVkZXYxXCIsXG4gIFwibGliYXNvdW5kMnQ2NFwiLFxuICBcImxpYmF0c3BpMi4wLTB0NjRcIixcbiAgXCJmb250cy1saWJlcmF0aW9uXCIsXG5dO1xuXG4vKiogQ0kgZGlzY292ZXJzIHRoZSBzYW1lIGxhbmd1YWdlIGlkZW50aXRpZXMgdXNlZCBieSBjaGVjayBlbnZpcm9ubWVudCBjb25zdHJ1Y3Rpb24uICovXG5leHBvcnQgZnVuY3Rpb24gbmF0aXZlSG9zdExhbmd1YWdlcyhyb290czogcmVhZG9ubHkgc3RyaW5nW10sIHJ1bnRpbWUgPSBcIlwiKTogc3RyaW5nW10ge1xuICBjb25zdCBsYW5ndWFnZXMgPSBPYmplY3QuZW50cmllcyhtYXJrZXJzKVxuICAgIC5maWx0ZXIoXG4gICAgICAoW2xhbmd1YWdlLCBtYXJrZXJdKSA9PlxuICAgICAgICByb290cy5zb21lKChyb290KSA9PiBleGlzdHNTeW5jKGpvaW4ocm9vdCwgbWFya2VyKSkpIHx8XG4gICAgICAgIChbXCJydWJ5XCIsIFwicGhwXCIsIFwicGVybFwiXS5pbmNsdWRlcyhsYW5ndWFnZSkgJiYgcnVudGltZSA9PT0gbGFuZ3VhZ2UpLFxuICAgIClcbiAgICAubWFwKChbbGFuZ3VhZ2VdKSA9PiBsYW5ndWFnZSk7XG4gIGlmIChcbiAgICBydW50aW1lID09PSBcInJha3Vkb1wiIHx8XG4gICAgcm9vdHMuc29tZSgocm9vdCkgPT4ge1xuICAgICAgY29uc3QgcGF0aCA9IGpvaW4ocm9vdCwgXCIudG9vbC12ZXJzaW9uc1wiKTtcbiAgICAgIHJldHVybiBleGlzdHNTeW5jKHBhdGgpICYmIC9eW1xcdCBdKnJha3Vkb1tcXHQgXS9tLnRlc3QocmVhZEZpbGVTeW5jKHBhdGgsIFwidXRmOFwiKSk7XG4gICAgfSlcbiAgKVxuICAgIGxhbmd1YWdlcy5wdXNoKFwicmFrdVwiKTtcbiAgaWYgKFxuICAgIHJvb3RzLnNvbWUoKHJvb3QpID0+IHtcbiAgICAgIGNvbnN0IHBhdGggPSBqb2luKHJvb3QsIFwiLnRvb2wtdmVyc2lvbnNcIik7XG4gICAgICByZXR1cm4gZXhpc3RzU3luYyhwYXRoKSAmJiAvXltcXHQgXSpjaHJvbWl1bS1oZWFkbGVzcy1zaGVsbFtcXHQgXS9tLnRlc3QocmVhZEZpbGVTeW5jKHBhdGgsIFwidXRmOFwiKSk7XG4gICAgfSlcbiAgKVxuICAgIGxhbmd1YWdlcy5wdXNoKFwiYnJvd3NlclwiKTtcbiAgcmV0dXJuIGxhbmd1YWdlcztcbn1cblxuLyoqIEludGVybmFsIGhvc3QgU0RLIHJlcXVpcmVtZW50czsgc2VsZWN0ZWQgbGFuZ3VhZ2UvdG9vbCBwaW5zIHJlbWFpbiB0aGVpciBvd24gYXV0aG9yaXRpZXMuICovXG5leHBvcnQgZnVuY3Rpb24gbmF0aXZlSG9zdFJlcXVpcmVtZW50cyhcbiAgbGFuZ3VhZ2VzOiByZWFkb25seSBzdHJpbmdbXSxcbiAgcGxhdGZvcm06IE5vZGVKUy5QbGF0Zm9ybSA9IHByb2Nlc3MucGxhdGZvcm0sXG4gIGFyY2hpdGVjdHVyZTogc3RyaW5nID0gcHJvY2Vzcy5hcmNoLFxuKSB7XG4gIGNvbnN0IGdvQ29tcGlsZXIgPSBwbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmIGxhbmd1YWdlcy5pbmNsdWRlcyhcImdvXCIpO1xuICBjb25zdCBidWlsZFRvb2xzID0gbGFuZ3VhZ2VzLnNvbWUoKGxhbmd1YWdlKSA9PiBsYW5ndWFnZSA9PT0gXCJydWJ5XCIgfHwgbGFuZ3VhZ2UgPT09IFwicGhwXCIpIHx8IGdvQ29tcGlsZXI7XG4gIHJldHVybiB7XG4gICAgY29tbWFuZHM6IGdvQ29tcGlsZXIgPyBbXCJnY2NcIl0gOiBwbGF0Zm9ybSA9PT0gXCJkYXJ3aW5cIiAmJiBidWlsZFRvb2xzID8gW1wiYnJld1wiXSA6IFtdLFxuICAgIHBhY2thZ2VzOiBbXG4gICAgICAuLi5uZXcgU2V0KFtcbiAgICAgICAgLi4uKGJ1aWxkVG9vbHMgJiYgKHBsYXRmb3JtID09PSBcImxpbnV4XCIgfHwgcGxhdGZvcm0gPT09IFwiZGFyd2luXCIgfHwgcGxhdGZvcm0gPT09IFwid2luMzJcIilcbiAgICAgICAgICA/IHBhY2thZ2VzW3BsYXRmb3JtXVxuICAgICAgICAgIDogW10pLFxuICAgICAgICAuLi4ocGxhdGZvcm0gPT09IFwibGludXhcIiAmJiBhcmNoaXRlY3R1cmUgPT09IFwiYXJtNjRcIiAmJiBsYW5ndWFnZXMuaW5jbHVkZXMoXCJyYWt1XCIpXG4gICAgICAgICAgPyBbXCJidWlsZC1lc3NlbnRpYWxcIiwgXCJwZXJsXCJdXG4gICAgICAgICAgOiBbXSksXG4gICAgICAgIC4uLihwbGF0Zm9ybSA9PT0gXCJsaW51eFwiICYmIGxhbmd1YWdlcy5pbmNsdWRlcyhcInBlcmxcIikgPyBbXCJidWlsZC1lc3NlbnRpYWxcIiwgXCJ6bGliMWctZGV2XCJdIDogW10pLFxuICAgICAgICAuLi4ocGxhdGZvcm0gPT09IFwibGludXhcIiAmJiBsYW5ndWFnZXMuaW5jbHVkZXMoXCJicm93c2VyXCIpID8gYnJvd3NlclBhY2thZ2VzIDogW10pLFxuICAgICAgXSksXG4gICAgXSxcbiAgICBwa2dDb25maWdQYWNrYWdlczpcbiAgICAgIGJ1aWxkVG9vbHMgJiYgcGxhdGZvcm0gPT09IFwiZGFyd2luXCIgPyBbXCJvcGVuc3NsQDNcIiwgXCJsaWJ5YW1sXCIsIFwibGliZmZpXCIsIFwib25pZ3VydW1hXCIsIFwibGlieG1sMlwiLCBcImN1cmxcIl0gOiBbXSxcbiAgICBtc3ZjTGlua2VyOiBwbGF0Zm9ybSA9PT0gXCJ3aW4zMlwiICYmIGxhbmd1YWdlcy5pbmNsdWRlcyhcInJ1c3RcIiksXG4gIH07XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLFlBQVksb0JBQW9CO0FBQ3pDLFNBQVMsWUFBWTtBQUVyQixNQUFNLFVBQVU7QUFBQSxFQUNkLE1BQU07QUFBQSxFQUNOLE1BQU07QUFBQSxFQUNOLEtBQUs7QUFBQSxFQUNMLE1BQU07QUFBQSxFQUNOLElBQUk7QUFDTjtBQUNBLE1BQU0sV0FBVztBQUFBLEVBQ2YsT0FBTztBQUFBLElBQ0w7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxJQUNBO0FBQUEsSUFDQTtBQUFBLElBQ0E7QUFBQSxFQUNGO0FBQUEsRUFDQSxRQUFRLENBQUMsY0FBYyxhQUFhLFdBQVcsVUFBVSxhQUFhLFlBQVksV0FBVyxZQUFZLE1BQU07QUFBQSxFQUMvRyxPQUFPLENBQUMsNkJBQTZCLDhCQUE4QixNQUFNO0FBQzNFO0FBQ0EsTUFBTSxrQkFBa0I7QUFBQSxFQUN0QjtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFDRjtBQUdPLFNBQVMsb0JBQW9CLE9BQTBCLFVBQVUsSUFBYztBQUNwRixRQUFNLFlBQVksT0FBTyxRQUFRLE9BQU8sRUFDckM7QUFBQSxJQUNDLENBQUMsQ0FBQyxVQUFVLE1BQU0sTUFDaEIsTUFBTSxLQUFLLENBQUMsU0FBUyxXQUFXLEtBQUssTUFBTSxNQUFNLENBQUMsQ0FBQyxLQUNsRCxDQUFDLFFBQVEsT0FBTyxNQUFNLEVBQUUsU0FBUyxRQUFRLEtBQUssWUFBWTtBQUFBLEVBQy9ELEVBQ0MsSUFBSSxDQUFDLENBQUMsUUFBUSxNQUFNLFFBQVE7QUFDL0IsTUFDRSxZQUFZLFlBQ1osTUFBTSxLQUFLLENBQUMsU0FBUztBQUNuQixVQUFNLE9BQU8sS0FBSyxNQUFNLGdCQUFnQjtBQUN4QyxXQUFPLFdBQVcsSUFBSSxLQUFLLHNCQUFzQixLQUFLLGFBQWEsTUFBTSxNQUFNLENBQUM7QUFBQSxFQUNsRixDQUFDO0FBRUQsY0FBVSxLQUFLLE1BQU07QUFDdkIsTUFDRSxNQUFNLEtBQUssQ0FBQyxTQUFTO0FBQ25CLFVBQU0sT0FBTyxLQUFLLE1BQU0sZ0JBQWdCO0FBQ3hDLFdBQU8sV0FBVyxJQUFJLEtBQUssdUNBQXVDLEtBQUssYUFBYSxNQUFNLE1BQU0sQ0FBQztBQUFBLEVBQ25HLENBQUM7QUFFRCxjQUFVLEtBQUssU0FBUztBQUMxQixTQUFPO0FBQ1Q7QUFHTyxTQUFTLHVCQUNkLFdBQ0EsV0FBNEIsUUFBUSxVQUNwQyxlQUF1QixRQUFRLE1BQy9CO0FBQ0EsUUFBTSxhQUFhLGFBQWEsV0FBVyxVQUFVLFNBQVMsSUFBSTtBQUNsRSxRQUFNLGFBQWEsVUFBVSxLQUFLLENBQUMsYUFBYSxhQUFhLFVBQVUsYUFBYSxLQUFLLEtBQUs7QUFDOUYsU0FBTztBQUFBLElBQ0wsVUFBVSxhQUFhLENBQUMsS0FBSyxJQUFJLGFBQWEsWUFBWSxhQUFhLENBQUMsTUFBTSxJQUFJLENBQUM7QUFBQSxJQUNuRixVQUFVO0FBQUEsTUFDUixHQUFHLG9CQUFJLElBQUk7QUFBQSxRQUNULEdBQUksZUFBZSxhQUFhLFdBQVcsYUFBYSxZQUFZLGFBQWEsV0FDN0UsU0FBUyxRQUFRLElBQ2pCLENBQUM7QUFBQSxRQUNMLEdBQUksYUFBYSxXQUFXLGlCQUFpQixXQUFXLFVBQVUsU0FBUyxNQUFNLElBQzdFLENBQUMsbUJBQW1CLE1BQU0sSUFDMUIsQ0FBQztBQUFBLFFBQ0wsR0FBSSxhQUFhLFdBQVcsVUFBVSxTQUFTLE1BQU0sSUFBSSxDQUFDLG1CQUFtQixZQUFZLElBQUksQ0FBQztBQUFBLFFBQzlGLEdBQUksYUFBYSxXQUFXLFVBQVUsU0FBUyxTQUFTLElBQUksa0JBQWtCLENBQUM7QUFBQSxNQUNqRixDQUFDO0FBQUEsSUFDSDtBQUFBLElBQ0EsbUJBQ0UsY0FBYyxhQUFhLFdBQVcsQ0FBQyxhQUFhLFdBQVcsVUFBVSxhQUFhLFdBQVcsTUFBTSxJQUFJLENBQUM7QUFBQSxJQUM5RyxZQUFZLGFBQWEsV0FBVyxVQUFVLFNBQVMsTUFBTTtBQUFBLEVBQy9EO0FBQ0Y7IiwibmFtZXMiOltdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL3Rvb2xjaGFpbnMvbmF0aXZlL25hdGl2ZS1ob3N0LXJlcXVpcmVtZW50cy5tanMifQ==
