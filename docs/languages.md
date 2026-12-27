# Language definitions and examples

[Workbench overview](../README.md). Commands assume your project root; `workbench` denotes the executable in your pinned
distribution.

## Supported languages and platforms

This table describes configured support. The CI workflow coverage summary reports observed checks by reference
root and execution target. Its JSON artifact records the revision, job attempt, target IDs and resolved image
input digests where applicable. An unobserved target has no matching result for that run.

✅ indicates configured support for development and reference checks. ❌ indicates an unsupported target.
For results on a specific revision, open the hosted CI report artifact and read `check-qualification.json`. It identifies
the checks' environment and platform and records whether each selected target actually ran and passed. CI package jobs
report their results separately for each configured package and format. See the [profile guide](profiles.md).

| Language                                                 | Native Linux x64 | Native Linux ARM64 | Native macOS ARM64 | Native Windows x64 | Nix Linux x64 | Nix Linux ARM64 | Guix Linux x64 | Guix Linux ARM64 |
| -------------------------------------------------------- | ---------------- | ------------------ | ------------------ | ------------------ | ------------- | --------------- | -------------- | ---------------- |
| [C](../examples/languages/c/README.md)                   | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [C++](../examples/languages/cpp/README.md)               | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Elixir](../examples/languages/elixir/README.md)         | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Go](../examples/languages/go/README.md)                 | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Haskell](../examples/languages/haskell/README.md)       | ✅                | ✅                  | ✅                  | ✅                  | ✅             | ✅               | ✅              | ✅                |
| [Java](../examples/languages/java/README.md)             | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [JavaScript](../examples/languages/javascript/README.md) | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Kotlin](../examples/languages/kotlin/README.md)         | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Lua](../examples/languages/lua/README.md)               | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Nim](../examples/languages/nim/README.md)               | ✅                | ✅                  | ✅                  | ✅                  | ✅             | ✅               | ✅              | ✅                |
| [OCaml](../examples/languages/ocaml/README.md)           | ✅                | ✅                  | ✅                  | ✅                  | ✅             | ✅               | ✅              | ✅                |
| [Perl](../examples/languages/perl/README.md)             | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [PHP](../examples/languages/php/README.md)               | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Python](../examples/languages/python/README.md)         | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Racket](../examples/languages/racket/README.md)         | ✅                | ✅                  | ✅                  | ✅                  | ✅             | ✅               | ✅              | ✅                |
| [Raku](../examples/languages/raku/README.md)             | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Ruby](../examples/languages/ruby/README.md)             | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Rust](../examples/languages/rust/README.md)             | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [TypeScript](../examples/languages/typescript/README.md) | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| [Zig](../examples/languages/zig/README.md)               | ✅                | ✅                  | ✅                  | ✅                  | ✅             | ✅               | ✅              | ✅                |

### Check availability

A supported example runs behavioral checks. The following exceptions describe the configured starters and targets.
A coverage entry names the targets with an instrumented check. Missing coverage never counts as a passing percentage.

- C: no advisory; coverage on Native Linux x64.
- C++: no advisory; coverage on Native Linux x64.
- Elixir: coverage on Native Linux x64.
- Go: coverage on Native Linux x64.
- Haskell: coverage on Native Linux x64, Nix Linux x64, Guix Linux x64.
- Java: coverage on Native Linux x64.
- JavaScript: coverage on Native Linux x64.
- Kotlin: no format; coverage on Native Linux x64.
- Lua: no advisory; coverage on Native Linux x64.
- Nim: no coverage; no advisory.
- OCaml: coverage on Guix Linux x64.
- Perl: coverage on Native Linux x64.
- PHP: coverage on Native Linux x64.
- Python: coverage on Native Linux x64.
- Racket: no advisory.
- Raku: no format; no coverage; no advisory.
- Ruby: coverage on Native Linux x64.
- Rust: coverage on Native Linux x64.
- TypeScript: coverage on Native Linux x64.
- Zig: no coverage; no advisory.

Perl uses Devel::Cover on native Linux x64. Its other targets run the behavioral and installed-command checks.

The Racket, Nim, and Zig examples omit dependency advisory checks. Workbench has no configured feed that matches
Racket catalog entries, Nimble packages, or Zig package hashes. An integrity check cannot identify known vulnerabilities.

Zig runs its library and command tests without a coverage percentage. Uncalled functions can disappear from the test
binary, leaving no executable lines for a tracing tool to count as missed.

The Kotlin row describes the Maven/JVM reference. Select the [Gradle Multiplatform starter](../examples/languages/kotlin/gradle/README.md)
with `workbench init --language kotlin --build-system gradle`.

| Gradle output | Build host | Runtime verification | Additional prerequisite |
| --- | --- | --- | --- |
| JVM, JavaScript, WebAssembly | All eight targets above | JVM, Node.js, Chromium, and WASI on the build host | Pinned development tools |
| Linux x64 desktop | Native Linux x64 | Linux x64 | Pinned Kotlin/Native compiler |
| Linux ARM64 desktop | Native Linux x64 | Native Linux ARM64 | Pinned cross compiler |
| Windows x64 desktop | Native Linux x64 | Native Windows x64 | Pinned cross compiler |
| macOS ARM64 desktop | Native macOS ARM64 | macOS ARM64 | Xcode |
| Android APK | Native Linux x64 | Android Emulator | Android SDK and KVM |
| iOS framework | Native macOS ARM64 | iOS Simulator app linked against the simulator framework | Xcode and an installed iOS simulator runtime |

A local language replacement supplies the entire definition and the corresponding Workbench definition is ignored. There
is no field-by-field or command-by-command merge with the inherited language. A complete local definition may add a
language that Workbench does not supply. Updating Workbench changes inherited definitions; local replacements and
starter copies retain their ownership. Agents can compare them with upstream before making explicit changes.

Shared language definitions live in `languages/<id>/`: `config.toml` declares identity, manifest detection, and the
reference location and optional `starter` file list; `automation.toml` declares reusable `[[command]]` entries.
`languages/index.toml` lists the bundled identities. Language-specific assets, such as C and C++ LLVM filters, belong to
the selected definition directory.

A consumer references these files through its independently pinned executable distribution. An optional
`workbench/languages/<id>/` directory selects a complete local definition with both configuration files and any required
assets. Use lowercase identities containing letters, digits, and hyphens, beginning with a letter. A local definition
may add a language absent from the distribution. The resolver opens the selected definition only; missing local files
fail instead of falling back to the ignored shared definition. Inspection reports its source and location. `reference`
is relative to the distribution root for shared definitions, or the consuming repository root for local ones;
`manifests` lists paths relative to a language check root. Custom command suites do not automatically add native
installer or compatibility-matrix adapters for a new runtime.

`workbench/projects.toml` binds definitions to project directories and selects project-specific compatibility and
compiler options. `[[check_suite]]` in `workbench/automation.toml` selects the complete command suite for a registered
root; additional project commands remain independent. Starter initialization copies project-owned native files and adds
a suite selection rather than copying the shared commands.

Runnable projects remain under `examples/languages/` and `examples/frameworks/`. The
[React example](../examples/frameworks/react/README.md) uses the TypeScript command suite with project-owned React
dependencies, JSX, Hooks linting, component tests, and an esbuild static build. Framework examples do not require
framework ADRs or a separate framework configuration mechanism. React shares the language examples' native coverage:
Linux x64/ARM64, macOS ARM64, and Windows x64. Linux managed and container checks use the same project-wide profiles,
without a separate React runtime matrix. Direct Nix uses the same locked flake as Nix Docker.

Reference examples include an Apache-2.0 license. When initializing a starter in a project with an existing `LICENSE`,
Workbench preserves it and retains the example license as `LICENSE.workbench-example`.

The native lint configuration is project-owned. Shared language automation invokes it; initialization copies starter
rules into a new project, and updating Workbench does not rewrite existing copies.

## Refresh Perl and Raku dependencies

Resolve the proposed lock in a separate directory using Carton or Zef. Supply Perl's `cpanfile`,
`cpanfile.snapshot`, and `cpan-archives.json`, or Raku's `META6.json` and `raku.lock.json`.
Keep the package identity, archive checksum, and publisher evidence required by the corresponding lock format.

In the Workbench repository, using the pinned Node environment, prepare a proposal for the registered language root:

```sh
node scripts/maintenance/main.mjs language-lock prepare --path examples/languages/raku \
  --from /path/to/candidate --output /path/to/proposal.json
```

Review the native lock and the derived Nix and Guix inputs together. Apply the exact reviewed proposal by passing the
printed SHA-256 to `node scripts/maintenance/main.mjs language-lock apply /path/to/proposal.json --expected <sha256>`.
Both commands verify the proposed inputs through the native package preparation path. Apply also checks the baseline
before updating the checkout.

### Raku coverage

On MoarVM, `MVM_COVERAGE_LOG` records lines that execute. A local Rakudo 2026.11 probe used `--target=mbc` and
`moar --dump` to find line annotations for a module the test never loaded. Compiling that bytecode can run project
`BEGIN` blocks. A coverage runner would need the same isolated inputs and dependency environment as the tests, plus a
verified way to identify executable lines across modules, scripts, and precompiled dependencies. Until then, Raku's
test results remain separate from percentage coverage reports.

## Upstream support references

Consult the upstream compatibility and release policies when choosing or updating language targets:

| Language | Reference                                                                                       |
| -------- | ----------------------------------------------------------------------------------------------- |
| Rust     | [Cargo's `rust-version` contract](https://doc.rust-lang.org/cargo/reference/rust-version.html). |
| Python   | [Status of Python versions](https://devguide.python.org/versions/).                             |
| Node.js  | [Release lifecycle and supported versions](https://nodejs.org/en/about/previous-releases).      |
| Go       | [Release support policy](https://go.dev/doc/devel/release#policy).                              |

## Strict checks for agentic development

[ADR-A](../workbench/decisions/ADR-0A.md) favors broad, coherent checks beyond basic presets: agents can resolve
mechanical findings cheaply, and these checks constrain and guide generated changes. Use applicable compiler
diagnostics, type checks, linters, formatters, and behavioral tests, with warnings treated as errors where supported.
Fix findings rather than disabling checks for convenience. Justify narrow exclusions for conflicting rules, unsupported
checks, or demonstrated false positives; let the formatter own layout. Review newly available rules when upgrading
tools.

The reference configurations implement that policy with language-specific rule sets:

| Reference                                                        | Lint and type baseline                                                                                                                                      |
| ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [TypeScript](../examples/languages/typescript/eslint.config.mjs) | Strict typed ESLint presets, additional correctness rules, exhaustive switches, and zero warnings; strict compiler options.                                 |
| [JavaScript](../examples/languages/javascript/eslint.config.mjs) | Strict typed ESLint plus checked JSDoc through `allowJs`/`checkJs`; source-preserving builds.                                                               |
| [Java](../examples/languages/java/pom.xml)                       | All compiler lint warnings as errors, SpotBugs at maximum effort and low threshold, Google Java Format through fmt, and an explicit `--release` API target. |
| [Ruby](../examples/languages/ruby/.rubocop.yml)                  | Broad RuboCop rules, Ruby 3.3 syntax targeting, explicit RBS signatures and strict Steep diagnostics.                                                       |
| [PHP](../examples/languages/php/phpstan.neon)                    | Strict types, maximum-level PHPStan with an explicit API baseline, broad PHP CS Fixer rules and verified Composer distributions.                            |
| [React](../examples/frameworks/react/eslint.config.mjs)          | TypeScript baseline plus React Hooks checks; both `.ts` and `.tsx` files are covered.                                                                       |
| [Python](../examples/languages/python/pyproject.toml)            | All stable Ruff rules with documented exclusions; strict mypy, unreachable code, and exhaustive matches.                                                    |
| [Rust](../examples/languages/rust/Cargo.toml)                    | Clippy default, pedantic, nursery, and selected restriction rules; all workspace members and targets, with warnings denied.                                 |
| [C](../examples/languages/c/.clang-tidy)                         | Broad clang-tidy groups and strict compiler warnings, treated as errors; configuration validated before analysis.                                           |
| [C++](../examples/languages/cpp/.clang-tidy)                     | C baseline plus modernization and C++ Core Guidelines, with documented style exclusions.                                                                    |
| [Go](../examples/languages/go/scripts/check.mjs)                 | Module integrity and tidy checks, go vet, and all Staticcheck checks.                                                                                       |

Rust uses Nextest for ordinary tests, with separate documentation tests, API documentation with warnings denied, and
source-based coverage. Supported Cargo manifest checks treat findings as errors. Its exact tool pins and release recipes
remain in the reference project.

The [reference CI coverage](ci.md#reference-coverage) uses each example's selected development release on the native
platforms and independently pinned Nix/Guix tools. Workbench's own Node profiles test the CLI's runtime compatibility;
they do not add a runtime matrix to every Node example. Projects can configure additional compatibility profiles.

Named development and release profiles implement [ADR-S](../workbench/decisions/ADR-0S.md). See the
[profile guide](profiles.md) for local selection, managed Dev Containers, verified packaging, and completion
installation. Local preparation does not establish hosted publication or native platform support.

## Language targets and C/C++ compiler selection

Projects configure supported runtime releases in native declarations, separately from exact development pins. Python's
`requires-python` and Ruff/mypy targets, Node's `engines.node`, TypeScript output/libraries and `@types/node`, Go's
`go.mod` directive, and Rust's `rust-version` describe their respective baselines. Select a higher baseline by changing
these declarations together. Where enabled, the registry's `ci_versions` chooses exact runtime compatibility checks. The
reference disables automatic per-root compatibility matrices with `ci_compatibility = false` and uses named toolchain
profiles instead.

C/C++ roots configure language standards and compiler support in `workbench/projects.toml`:

```toml
[[language_root]]
language = "cpp"
path = "native"
standard = "20"
compiler = "clang"
lto = "full"
compilers.clang = { minimum = "21.1.8", ci_versions = ["21.1.8", "22.1.8", "23.1.4"] }
compilers.gcc = { minimum = "14.4.0", ci_versions = ["14.4.0", "15.3.0", "16.2.0"], ci_architectures = ["x64", "arm64"] }
```

`compiler` selects development builds; `compilers` declares supported families, minimum versions, and CI versions.
Declare the compiler families the project supports. Upstream-maintained GCC majors and the latest three stable Clang
majors guide support selection; use the latest patch in each selected line. Projects choose the compatibility profiles
they promise to test. Clang's older majors are a project compatibility promise beyond the upstream patch cycle; retire
them as new stable majors move the window. Review GCC retirement when upstream closes its branch. Scoped exceptions
document any older required compiler. Compiler compatibility jobs select Linux `x64` by default; `ci_architectures` can
select `x64`, `arm64`, or both per family. `standard` selects C or C++ syntax independently of the compiler version; the
shared adapter passes it to the reference CMake configuration. `.llvm-version` is always required for clang-format,
clang-tidy, and LLVM coverage, and also selects Clang development builds. `.gcc-version` selects GCC development when
`compiler = "gcc"`; its presence alone never installs or requires GCC. LLVM remains required when selecting GCC. Native
GCC installation and compiler compatibility coverage support Linux x64 and arm64 only. Managed GCC development needs GCC
added to the selected Guix/Nix environment alongside LLVM; its environment pin owns that compiler version.

On Windows x64, `compiler = "msvc"` selects Microsoft's MSVC `cl.exe`. `.msvc-version` pins the installed **MSVC toolset
directory version** (for example `14.44.35207`), which differs from the compiler's `19.44` banner.
`.windows-sdk-version` independently pins the Windows SDK (for example `10.0.26100.0`). Install these components with
Visual Studio Installer or Visual Studio Build Tools; `workbench tools install` verifies the existing installation and
reports missing components. The Visual Studio IDE is optional. Workbench constructs the selected include, library,
compiler, and SDK paths rather than relying on an active developer shell. Servicing can replace binaries without
changing these directory identifiers. Apply Windows servicing through Visual Studio Installer; Workbench fingerprints
the selected contents and does not infer a directory-pin update from a package release number. Serviced compiler and SDK
identities participate in build and dependency caches.

The initial Microsoft compiler selection accepts C11/C17 and C++14/C++17/C++20 standards and off/full LTO. Projects must
also declare the family in `compilers.msvc`; the reference application itself requires C17 or C++20. Clang still
provides formatting, analysis, and source-based coverage. Microsoft builds run their own tests and ASan checks; release
checks exercise `/GL` and `/LTCG`. AVX2 code is isolated from the CPU-dispatch code and checks OS support before
execution. Nix and Guix keep their own compiler selections.

```toml
compilers.msvc = { minimum = "14.44.35207", ci_versions = ["14.44.35207"], ci_architectures = ["x64"] }
```

For a Windows-only development profile (add `"msvc"` to `ci.toolchains` to exercise it in CI):

```toml
[[toolchains.profiles]]
name = "msvc"
paths = ["."]
compiler = "msvc"
platforms = ["windows-x64"]
```

```sh
workbench tools install --path . --toolchain msvc
workbench check --path . --environment native --toolchain msvc
```

Languages sharing a check root must agree on compiler selection and support policy; C and C++ retain separate `standard`
values. The adapter exposes `WORKBENCH_C_STANDARD` and `WORKBENCH_CXX_STANDARD` for both declarations.

Use an explicit selection for compatibility checks without changing development pins:

```sh
./bin/workbench tools install --path examples/languages/cpp --compiler gcc --compiler-version 16.2.0
./bin/workbench check --path examples/languages/cpp --environment native --compiler gcc --compiler-version 16.2.0
```

Project code and vcpkg dependencies use the selected compiler. Compiler family, version, standard, and environment
separate build caches, including local storage. GCC and Microsoft compiler linting use a separate Clang compilation
database and dependency build; LLVM coverage also uses Clang and retains ordinary tests on the selected compiler.

`lto` selects release link-time optimization and defaults to `"off"`. Clang supports `"off"`, `"full"`, and `"thin"`;
GCC and `msvc` support `"off"` and `"full"`. Unsupported modes fail. The native references keep optimized modes separate
from debug, coverage, and sanitizer builds and require compatible archive and linker tools. The `lto` check executes
each supported mode's behavioral suite and a copied standalone binary in CI and explicit manual runs. Commit gates use
ordinary tests or their coverage variant. Release preparation verifies the configured mode before copying artifacts to
`dist/`. See the [C](../examples/languages/c/README.md) and [C++](../examples/languages/cpp/README.md) references and
[ADR-O](../workbench/decisions/ADR-0O.md).

## Adapting reference contracts

Shared automation is a starting build contract. Several adapters currently assume reference-specific source paths,
artifact names, or test runners: C/C++ and Go package `count`, Java packages `count.jar`, Ruby and PHP packaging retain
sample identities, and compatibility adapters invoke fixed ecosystem runners. Complete local language replacements can
change ordinary checks, but do not replace those compatibility adapters. Review those adapters before reusing shared
roles in a consuming project.

`workbench init --language LANGUAGE` and `workbench language init LANGUAGE [PATH]` supply starters for the bundled
languages, including separate C and C++ starters. The public initializer can create the project and register its checks
in one operation. Starters include native pins, dependency locks, and instructions for their own files and commands.
The reference projects document additional Workbench repository and managed-environment workflows.

For an existing application, use `workbench init --adopt --language LANGUAGE --check COMMAND` with the project's
current test command. Adoption preserves the project's manifests and layout. Use `workbench check --list` to see
the selected commands. Add individual roles to `workbench/automation.toml` as needed, keeping rules in the language's
own configuration. For example, a Rust workspace that already uses rustfmt can set up the formatting action with

```toml
[[check]]
name = "Format Rust sources"
role = "format-write"
command = ["cargo", "fmt", "--all"]
stages = []
```

Run `workbench check --role format-write` to apply it. A project can explicitly opt in to a complete shared
`[[check_suite]]` when it has the files and settings that suite expects. Keep existing test runners and preparation
commands when adding a coverage variant. Check that it measures the same suite, retain a compact report Workbench can
compare, and measure a baseline before setting project-specific floors.

Use the language's structured errors or status types for decisions such as retrying a write. For operations that
persist state, exercise interruption at the command boundary and verify what a fresh invocation can recover.

Starter asset mappings use neutral source names so npm installation cannot rename their destination templates.
`pnpm run tooling:build` mirrors reference ignore files to the bundled `starter.gitignore` assets.
The README copies the reference guide's Native build and run, Native use, Starter checks, and Starter examples
sections. Its Workbench commands use the actual subproject path. `starter_root` carries compiler and language
settings. Local language replacements may
declare their own complete starter file list and asset mappings.
