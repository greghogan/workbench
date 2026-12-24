# Nim reference

The reference includes a word-count library and a compiled command that emits JSON. The Nimble manifest declares
dependencies and `nimble.lock` records the selected versions and Git revisions. `managed-extra-inputs.json` binds the
manifest and lock to the exact package archives used by the checks.

## Workbench workflow

From the Nim root, install the selected native tools and prepare the locked sources.

```sh
workbench tools install
workbench prepare
workbench check
workbench check --role release
workbench check --role release-verify
```

The native release contains `workbench-count` (`workbench-count.exe` on Windows). Pass one text argument.

```sh
./dist/workbench-count "one two three"
```

Expected output is `{"words":3}`. The program uses the host's C runtime. The relocated verification runs the executable
from a temporary directory with spaces in its name. Nix and Guix use their pinned compiler and C runtime packages,
with the same locked Nimble input. A native compiler already installed globally and packages in a user's Nimble
directory are outside the selected Workbench tool and dependency paths.

## Checks

`workbench check --role format-write` applies bundled nimpretty. The lint and test roles use the selected Nim C backend.
Tests exercise the library and launch the compiled command as a subprocess. Routine checks consume a verified prepared
source tree offline. Prepare after changing the Nimble inputs or selecting a different compiler, target, or runtime.

Nim source coverage remains unavailable. LLVM attributed hits to generated C, and gcov attributed hits to nonexistent Nim
lines. Both omitted an unimported shipped module. Workbench reports a coverage metric only after the source attribution
is qualified. OSV and GitHub do not list Nimble as a supported package ecosystem.

## Adopt a project or update its lock

Keep the project's `.nimble` file and add the compiler pins before registering the root with
`workbench init --adopt --language nim`. Add `--root PATH` for a nested package. Adapt the reference
`scripts/check.mjs` to the project's module, test, and executable names, then select the bundled checks in
`workbench/automation.toml`. Use the registered root as the suite path.

```toml
[[check_suite]]
language = "nim"
path = "."
```

For a new source inventory, create `managed-extra-inputs.json` with `"schema_version": 1` and an
`inputs` array matching the reference shape. List one reviewed GitHub revision and archive SHA-256 for each
direct or transitive dependency, together with the package name, source directory, and archive destination.

```sh
workbench check --role dependency-lock --environment native
workbench prepare
workbench check
```

The explicit lock role reads the root manifest and verified dependency manifests without executing package scripts. It
resolves literal top-level `requires` against the reviewed archive candidates, checks their declared version ranges
and dependency graph, and rewrites `nimble.lock` and the source inventory. If `managed-check-inputs.json` exists, the
role regenerates it with the proposed Nim inputs and the other locked inputs at that root. Projects with dynamic
requirements or alternative repositories need a project-owned lock workflow. Review the lock and source inventory
together before preparing the new dependency tree. Run these commands from the registered project root and pass
`--path PATH` when the Nim package is nested.
