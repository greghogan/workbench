// Docker imports this file directly. Only Linux package choices belong in this build input.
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
  "autoconf",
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
  "fonts-liberation",
];

export function linuxPackages(languages: readonly string[], architecture: string) {
  const has = (name: string) => languages.includes(name);
  return [
    ...new Set([
      ...(has("ruby") || has("php") ? buildTools : []),
      ...(architecture === "arm64" && has("raku") ? ["build-essential", "perl"] : []),
      ...(has("perl") ? ["build-essential", "zlib1g-dev"] : []),
      ...(has("elixir") ? ["build-essential", "libncurses-dev", "libssl-dev"] : []),
      ...(has("ocaml") ? ["build-essential"] : []),
      ...(has("haskell") ? ["build-essential", "libgmp-dev", "libffi-dev", "libncurses-dev"] : []),
      ...(has("browser") ? browserPackages : []),
    ]),
  ];
}

export function linuxImageSdkPackages(architecture: string, browser = false): string[] {
  return linuxPackages(
    ["ruby", "php", "perl", "raku", "elixir", "ocaml", "haskell", ...(browser ? ["browser"] : [])],
    architecture,
  );
}
