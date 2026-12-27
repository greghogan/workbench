import { compilerBaseline } from "./compiler-catalog.mjs";
import type { ToolProbe } from "./tool-probes.js";
import { mavenVersionInvocation } from "./maven/maven-environment.js";
export interface ProbeTool {
  name: string;
  version: string;
  source: string;
}
export interface ToolAdapter {
  installer: "artifact" | "rustup" | "uv" | "visual-studio";
  environment: "artifact" | "rustup" | "python" | "sdk";
  dependencies: readonly string[];
  artifactEnvironment?: "lua" | "php" | "perl" | "raku" | "go" | "java" | "llvm" | "compiler" | "libraries";
  probes: (tool: ProbeTool, purpose: "development" | "compatibility") => ToolProbe[];
}
const probeFor =
  (version: string) =>
  (executable: string, label = executable): ToolProbe => ({
    name: label,
    executable,
    args: ["--version"],
    expected: version,
    match: "word",
  });
const adapters: Record<string, ToolAdapter> = {
  "chromium-headless-shell": {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [probe("chrome-headless-shell")];
    },
  },
  php: {
    artifactEnvironment: "php",
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [{ ...probe("php", "PHP"), args: ["-r", "echo PHP_VERSION;"], match: "exact" }];
    },
  },
  ruby: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [
        {
          ...probe("ruby", "Ruby"),
          args: ["-rzlib", "-ropenssl", "-rpsych", "-e", "print RUBY_VERSION"],
          match: "exact",
        },
      ];
    },
  },
  lua: {
    artifactEnvironment: "lua",
    installer: "artifact",
    environment: "artifact",
    dependencies: ["llvm", "clang", "gcc", "msvc", "llvm-runtime", "llvm-xml-runtime", "cmake", "ninja"],
    probes: ({ version }) => [{ ...probeFor(version)("lua", "Lua"), args: ["-v"] }],
  },
  luarocks: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    // LuaRocks ships Lua scripts. Its entry points run through the selected interpreter.
    probes: () => [],
  },
  stylua: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [probeFor(version)("stylua", "StyLua")],
  },
  rakudo: {
    artifactEnvironment: "raku",
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [
      {
        ...probeFor(`v${version}`)("raku", "Rakudo"),
        args: ["-e", "say $*RAKU.compiler.version"],
        match: "exact",
      },
    ],
  },
  erlang: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [
      {
        ...probeFor(version)("erl", "Erlang/OTP"),
        args: [
          "-noshell",
          "-eval",
          '{ok, _} = application:ensure_all_started(ssl), {ok, V} = file:read_file(filename:join([code:root_dir(), "releases", erlang:system_info(otp_release), "OTP_VERSION"])), io:put_chars(string:trim(V)), halt().',
        ],
        match: "exact",
      },
    ],
  },
  ghc: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [
      { ...probeFor(version)("ghc", "GHC"), args: ["--numeric-version"], match: "exact", stdoutOnly: true },
    ],
  },
  cabal: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [{ ...probeFor(version)("cabal", "Cabal"), args: ["--numeric-version"], match: "exact" }],
  },
  ormolu: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [probeFor(version)("ormolu", "Ormolu")],
  },
  hlint: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [{ ...probeFor(`HLint v${version},`)("hlint", "HLint"), match: "prefix" }],
  },
  opam: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [{ ...probeFor(version)("opam"), match: "exact" }],
  },
  zig: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [{ ...probeFor(version)("zig", "Zig"), args: ["version"], match: "exact" }],
  },
  nim: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [probeFor(version)("nim", "Nim")],
  },
  racket: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [
      {
        ...probeFor(version)("racket", "Racket CS"),
        args: ["-e", "(begin (unless (eq? 'chez-scheme (system-type 'vm)) (exit 1)) (display (version)))"],
        match: "exact",
      },
    ],
  },
  elixir: {
    installer: "artifact",
    environment: "artifact",
    dependencies: ["erlang"],
    probes: ({ version }) => [
      {
        ...probeFor(version)("elixir", "Elixir"),
        args: ["-e", "IO.write(System.version())"],
        match: "exact",
        // Use the same upstream shell launcher the Mix runner uses on Windows.
        windowsSuffix: "",
      },
    ],
  },
  perl: {
    artifactEnvironment: "perl",
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => [
      { ...probeFor(version)("perl", "Perl"), args: ["-MConfig", "-e", "print $Config{version}"], match: "exact" },
    ],
  },
  java: {
    artifactEnvironment: "java",
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [
        { ...probe("java", "Java runtime"), expected: `build ${version}`, match: "llvm" },
        {
          ...probe("javac", "Java compiler"),
          expected: `javac ${version.split("+").shift() ?? version}`,
          match: "exact",
        },
      ];
    },
  },
  maven: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [
        {
          ...probe("mvn", "Maven"),
          expected: `Apache Maven ${version}`,
          match: "prefix",
          windowsSuffix: "",
          invocation: mavenVersionInvocation,
        },
      ];
    },
  },
  ktlint: {
    installer: "artifact",
    environment: "artifact",
    dependencies: ["java"],
    probes: ({ version }) => [
      {
        ...probeFor(version)("ktlint.jar", "ktlint"),
        windowsSuffix: "",
        invocation: ([file, ...args]) =>
          file === "ktlint.jar"
            ? [
                "sh",
                "-eu",
                "-c",
                'if [ -n "${WORKBENCH_KTLINT_JAR:-}" ]; then exec java --enable-native-access=ALL-UNNAMED -jar "$WORKBENCH_KTLINT_JAR" "$@"; fi; exec ktlint "$@"',
                "ktlint",
                ...args,
              ]
            : ["java", "--enable-native-access=ALL-UNNAMED", "-jar", file ?? "", ...args],
      },
    ],
  },
  gradle: {
    installer: "artifact",
    environment: "artifact",
    dependencies: ["java"],
    probes: ({ version }) => [
      { ...probeFor(version)("gradle", "Gradle"), match: "contains", expected: "Gradle " + version, windowsSuffix: "" },
    ],
  },
  node: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [{ ...probe("node", "Node.js"), expected: `v${version}`, match: "exact" }];
    },
  },
  go: {
    artifactEnvironment: "go",
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [{ ...probe("go", "Go"), args: ["version"], expected: `go version go${version} `, match: "prefix" }];
    },
  },
  python: {
    installer: "uv",
    environment: "python",
    dependencies: ["uv"],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [
        {
          ...probe("python3", "Python"),
          args: ["-B", "-c", "import platform; print(platform.python_implementation(), platform.python_version())"],
          expected: `CPython ${version}`,
          match: "exact",
          reportArgs: ["--version"],
        },
      ];
    },
  },
  rust: {
    installer: "rustup",
    environment: "rustup",
    dependencies: [],
    probes: ({ version }, purpose) => {
      const probe = probeFor(version);
      return [
        { ...probe("rustc", "Rust"), expected: `rustc ${version} `, match: "prefix" },
        { ...probe("cargo", "Cargo"), expected: `cargo ${version} `, match: "prefix" },
        ...(purpose === "development"
          ? [
              { name: "rustfmt", executable: "rustfmt", args: ["--version"] },
              { name: "cargo-clippy", executable: "cargo-clippy", args: ["--version"] },
            ]
          : []),
      ];
    },
  },
  miri: {
    installer: "rustup",
    environment: "rustup",
    dependencies: [],
    probes: () => {
      return [{ name: "Miri", executable: "cargo", args: ["miri", "--version"] }];
    },
  },
  llvm: {
    artifactEnvironment: "llvm",
    installer: "artifact",
    environment: "artifact",
    dependencies: ["llvm-runtime", "llvm-xml-runtime"],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return ["clang", "clang++", "clang-format", "clang-tidy", "llvm-cov", "llvm-profdata"].map((executable) => ({
        ...probe(executable),
        expected: `version ${version}`,
        match: "llvm",
      }));
    },
  },
  clang: {
    artifactEnvironment: "compiler",
    installer: "artifact",
    environment: "artifact",
    dependencies: ["llvm-runtime", "llvm-xml-runtime"],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return ["clang", "clang++"].map((executable, index) => ({
        ...probe(executable),
        expected: `version ${version}`,
        match: "llvm",
        compilerVariable: index === 0 ? "WORKBENCH_CC" : "WORKBENCH_CXX",
      }));
    },
  },
  msvc: {
    installer: "visual-studio",
    environment: "sdk",
    dependencies: [],
    probes: ({ version }) => {
      return [
        {
          name: `MSVC toolset ${version}`,
          executable: "cl",
          // The dash spelling avoids Git Bash/MSYS treating /? as a filesystem path.
          args: ["-?"],
          expected: `Version ${compilerBaseline("msvc", version)}.`,
          match: "contains",
          compilerVariable: "WORKBENCH_MSVC_CC",
          showOutput: false,
        },
      ];
    },
  },
  gcc: {
    artifactEnvironment: "compiler",
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return ["gcc", "g++"].map((executable, index) => ({
        ...probe(executable),
        args: ["-dumpfullversion"],
        match: "exact",
        reportArgs: ["--version"],
        compilerVariable: index === 0 ? "WORKBENCH_CC" : "WORKBENCH_CXX",
      }));
    },
  },
  uv: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [probe("uv")];
    },
  },
  cmake: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [probe("cmake")];
    },
  },
  ninja: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [{ ...probe("ninja"), match: "ninja" }];
    },
  },
  shellcheck: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [probe("shellcheck")];
    },
  },
  shfmt: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [probe("shfmt")];
    },
  },
  actionlint: {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [probe("actionlint")];
    },
  },
  "cargo-nextest": {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [probe("cargo-nextest")];
    },
  },
  "cargo-llvm-cov": {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [{ ...probe("cargo-llvm-cov"), args: ["llvm-cov", "--version"] }];
    },
  },
  "rustup-init": {
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: ({ version }) => {
      const probe = probeFor(version);
      return [probe("rustup-init")];
    },
  },
  "llvm-xml-runtime": {
    artifactEnvironment: "libraries",
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: () => {
      return [];
    },
  },
  "llvm-runtime": {
    artifactEnvironment: "libraries",
    installer: "artifact",
    environment: "artifact",
    dependencies: [],
    probes: () => {
      return [];
    },
  },
};
export function toolAdapter(tool: ProbeTool): ToolAdapter {
  const adapter = adapters[tool.name];
  if (!adapter) throw new Error(`${tool.source}: no explicit verification probes declared for ${tool.name}`);
  return adapter;
}
