// Generated from linux-sdk.mts; edit the TypeScript source.
const buildTools = [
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
];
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
function linuxPackages(languages, architecture) {
  const has = (name) => languages.includes(name);
  return [
    .../* @__PURE__ */ new Set([
      ...has("ruby") || has("php") ? buildTools : [],
      ...architecture === "arm64" && has("raku") ? ["build-essential", "perl"] : [],
      ...has("perl") ? ["build-essential", "zlib1g-dev"] : [],
      ...has("elixir") ? ["build-essential", "libncurses-dev", "libssl-dev"] : [],
      ...has("ocaml") ? ["build-essential"] : [],
      ...has("haskell") ? ["build-essential", "libgmp-dev", "libffi-dev", "libncurses-dev"] : [],
      ...has("browser") ? browserPackages : []
    ])
  ];
}
function linuxImageSdkPackages(architecture, browser = false) {
  return linuxPackages(
    ["ruby", "php", "perl", "raku", "elixir", "ocaml", "haskell", ...browser ? ["browser"] : []],
    architecture
  );
}
export {
  linuxImageSdkPackages,
  linuxPackages
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbImxpbnV4LXNkay5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiLy8gRG9ja2VyIGltcG9ydHMgdGhpcyBmaWxlIGRpcmVjdGx5LiBPbmx5IExpbnV4IHBhY2thZ2UgY2hvaWNlcyBiZWxvbmcgaW4gdGhpcyBidWlsZCBpbnB1dC5cbmNvbnN0IGJ1aWxkVG9vbHMgPSBbXG4gIFwiYnVpbGQtZXNzZW50aWFsXCIsXG4gIFwicGtnLWNvbmZpZ1wiLFxuICBcImxpYnNzbC1kZXZcIixcbiAgXCJsaWJ5YW1sLWRldlwiLFxuICBcImxpYmZmaS1kZXZcIixcbiAgXCJ6bGliMWctZGV2XCIsXG4gIFwibGlieG1sMi1kZXZcIixcbiAgXCJsaWJvbmlnLWRldlwiLFxuICBcImxpYmN1cmw0LW9wZW5zc2wtZGV2XCIsXG4gIFwiYXV0b2NvbmZcIixcbl07XG5jb25zdCBicm93c2VyUGFja2FnZXMgPSBbXG4gIFwibGliZ2xpYjIuMC0wdDY0XCIsXG4gIFwibGlibnNwcjRcIixcbiAgXCJsaWJuc3MzXCIsXG4gIFwibGliYXRrMS4wLTB0NjRcIixcbiAgXCJsaWJhdGstYnJpZGdlMi4wLTB0NjRcIixcbiAgXCJsaWJkYnVzLTEtM1wiLFxuICBcImxpYngxMS02XCIsXG4gIFwibGlieGNvbXBvc2l0ZTFcIixcbiAgXCJsaWJ4ZGFtYWdlMVwiLFxuICBcImxpYnhleHQ2XCIsXG4gIFwibGlieGZpeGVzM1wiLFxuICBcImxpYnhyYW5kcjJcIixcbiAgXCJsaWJnYm0xXCIsXG4gIFwibGliZXhwYXQxXCIsXG4gIFwibGlieGNiMVwiLFxuICBcImxpYnhrYmNvbW1vbjBcIixcbiAgXCJsaWJ1ZGV2MVwiLFxuICBcImxpYmFzb3VuZDJ0NjRcIixcbiAgXCJsaWJhdHNwaTIuMC0wdDY0XCIsXG4gIFwiZm9udHMtbGliZXJhdGlvblwiLFxuXTtcblxuZXhwb3J0IGZ1bmN0aW9uIGxpbnV4UGFja2FnZXMobGFuZ3VhZ2VzOiByZWFkb25seSBzdHJpbmdbXSwgYXJjaGl0ZWN0dXJlOiBzdHJpbmcpIHtcbiAgY29uc3QgaGFzID0gKG5hbWU6IHN0cmluZykgPT4gbGFuZ3VhZ2VzLmluY2x1ZGVzKG5hbWUpO1xuICByZXR1cm4gW1xuICAgIC4uLm5ldyBTZXQoW1xuICAgICAgLi4uKGhhcyhcInJ1YnlcIikgfHwgaGFzKFwicGhwXCIpID8gYnVpbGRUb29scyA6IFtdKSxcbiAgICAgIC4uLihhcmNoaXRlY3R1cmUgPT09IFwiYXJtNjRcIiAmJiBoYXMoXCJyYWt1XCIpID8gW1wiYnVpbGQtZXNzZW50aWFsXCIsIFwicGVybFwiXSA6IFtdKSxcbiAgICAgIC4uLihoYXMoXCJwZXJsXCIpID8gW1wiYnVpbGQtZXNzZW50aWFsXCIsIFwiemxpYjFnLWRldlwiXSA6IFtdKSxcbiAgICAgIC4uLihoYXMoXCJlbGl4aXJcIikgPyBbXCJidWlsZC1lc3NlbnRpYWxcIiwgXCJsaWJuY3Vyc2VzLWRldlwiLCBcImxpYnNzbC1kZXZcIl0gOiBbXSksXG4gICAgICAuLi4oaGFzKFwib2NhbWxcIikgPyBbXCJidWlsZC1lc3NlbnRpYWxcIl0gOiBbXSksXG4gICAgICAuLi4oaGFzKFwiaGFza2VsbFwiKSA/IFtcImJ1aWxkLWVzc2VudGlhbFwiLCBcImxpYmdtcC1kZXZcIiwgXCJsaWJmZmktZGV2XCIsIFwibGlibmN1cnNlcy1kZXZcIl0gOiBbXSksXG4gICAgICAuLi4oaGFzKFwiYnJvd3NlclwiKSA/IGJyb3dzZXJQYWNrYWdlcyA6IFtdKSxcbiAgICBdKSxcbiAgXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGxpbnV4SW1hZ2VTZGtQYWNrYWdlcyhhcmNoaXRlY3R1cmU6IHN0cmluZywgYnJvd3NlciA9IGZhbHNlKTogc3RyaW5nW10ge1xuICByZXR1cm4gbGludXhQYWNrYWdlcyhcbiAgICBbXCJydWJ5XCIsIFwicGhwXCIsIFwicGVybFwiLCBcInJha3VcIiwgXCJlbGl4aXJcIiwgXCJvY2FtbFwiLCBcImhhc2tlbGxcIiwgLi4uKGJyb3dzZXIgPyBbXCJicm93c2VyXCJdIDogW10pXSxcbiAgICBhcmNoaXRlY3R1cmUsXG4gICk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFDQSxNQUFNLGFBQWE7QUFBQSxFQUNqQjtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUNGO0FBQ0EsTUFBTSxrQkFBa0I7QUFBQSxFQUN0QjtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFDRjtBQUVPLFNBQVMsY0FBYyxXQUE4QixjQUFzQjtBQUNoRixRQUFNLE1BQU0sQ0FBQyxTQUFpQixVQUFVLFNBQVMsSUFBSTtBQUNyRCxTQUFPO0FBQUEsSUFDTCxHQUFHLG9CQUFJLElBQUk7QUFBQSxNQUNULEdBQUksSUFBSSxNQUFNLEtBQUssSUFBSSxLQUFLLElBQUksYUFBYSxDQUFDO0FBQUEsTUFDOUMsR0FBSSxpQkFBaUIsV0FBVyxJQUFJLE1BQU0sSUFBSSxDQUFDLG1CQUFtQixNQUFNLElBQUksQ0FBQztBQUFBLE1BQzdFLEdBQUksSUFBSSxNQUFNLElBQUksQ0FBQyxtQkFBbUIsWUFBWSxJQUFJLENBQUM7QUFBQSxNQUN2RCxHQUFJLElBQUksUUFBUSxJQUFJLENBQUMsbUJBQW1CLGtCQUFrQixZQUFZLElBQUksQ0FBQztBQUFBLE1BQzNFLEdBQUksSUFBSSxPQUFPLElBQUksQ0FBQyxpQkFBaUIsSUFBSSxDQUFDO0FBQUEsTUFDMUMsR0FBSSxJQUFJLFNBQVMsSUFBSSxDQUFDLG1CQUFtQixjQUFjLGNBQWMsZ0JBQWdCLElBQUksQ0FBQztBQUFBLE1BQzFGLEdBQUksSUFBSSxTQUFTLElBQUksa0JBQWtCLENBQUM7QUFBQSxJQUMxQyxDQUFDO0FBQUEsRUFDSDtBQUNGO0FBRU8sU0FBUyxzQkFBc0IsY0FBc0IsVUFBVSxPQUFpQjtBQUNyRixTQUFPO0FBQUEsSUFDTCxDQUFDLFFBQVEsT0FBTyxRQUFRLFFBQVEsVUFBVSxTQUFTLFdBQVcsR0FBSSxVQUFVLENBQUMsU0FBUyxJQUFJLENBQUMsQ0FBRTtBQUFBLElBQzdGO0FBQUEsRUFDRjtBQUNGOyIsIm5hbWVzIjpbXSwiZmlsZSI6ImFwcC9zcmMvY29yZS90b29sY2hhaW5zL25hdGl2ZS9saW51eC1zZGsubWpzIn0=
