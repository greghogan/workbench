# Haskell reference

## Starter checks

`workbench-count` counts whitespace-delimited words in one argument and writes a
JSON object. The library uses `split` from Hackage. The test suite checks the
library and starts the compiled executable for success, empty input, and incorrect
argument counts.

```sh
workbench tools install
workbench prepare
workbench check --role format --role lint --role type --role test
```

Native GHC installation on Linux and macOS uses the host C toolchain and Make. The prebuilt Linux compiler uses
distribution libraries. In particular, the GMP development package supplies `libgmp.so` for linking the application,
and `libgmp.so.10` is used at runtime. On Debian and Ubuntu, install `build-essential`, `libgmp-dev`, `libffi-dev`, and
`libncurses-dev`. The Windows bindist supplies its own MinGW linker.

The native declarations select GHC 9.14.2, Cabal 3.16.1.0, Ormolu 0.8.1.1, and HLint 3.10. The package uses GHC2021
and declares `base >=4.20 && <4.23`. GHC 9.10.2 is the compatibility floor candidate. The locked managed
environments select their own GHC, Cabal, Ormolu, and HLint packages.

`workbench tools install` verifies the pinned upstream Ormolu and HLint archives on Linux x64 and Windows x64.
It also uses the upstream Ormolu archive on macOS ARM64. Workbench builds both tools from authenticated Hackage
sources on Linux ARM64 and builds HLint from the same lock on macOS ARM64. HLint uses an isolated GHC 9.12.4
build because its parser targets the GHC 9.12 API. The first source installation needs network access and builds
the locked Cabal dependencies. Subsequent checks use the cached executable.

Cabal's freeze file fixes the dependency versions and Hackage index state.
`hackage-lock.json` records the authenticated archive and package-description
revision identities. On native preparation, Cabal validates the Hackage Security
index before Workbench compares the resolved plan with the lock. Managed
environments supply the same digests from their fixed-output package definitions.
Checks resolve against a local repository containing only those verified inputs.
The selected GHC provides its own boot packages. Workbench keeps the Cabal state,
compiled dependency store, and build products under its configured storage.

Cabal builds all local components with strict GHC warnings and runs the behavior tests.
The connected advisory role queries OSV for the locked Hackage package versions.
Run `workbench check --role format-write` to apply formatting. The same format, lint, and format-write roles
run in the environments selected with `--environment native`, `--environment nix`, or `--environment guix`.

The coverage runner collects separate HPC counters for each executable
invocation and the Cabal test suite. It reports a source line as covered when an
HPC expression that starts on the line executes. It includes the instrumented
lines of shipped modules with zero runs. This denominator measures distinct
source lines that begin an instrumented expression. Workbench runs the HPC gate
on Linux x64.

The release contains `bin/workbench-count` (`bin/workbench-count.exe` on Windows).
Run it on the platform and architecture for which it was built. Linux native
releases require a compatible glibc and the system shared libraries selected by
GHC, including GMP and libffi where dynamically linked. macOS uses the system
SDK and runtime libraries. Windows GHC uses the linker bundled with its
distribution. Managed releases use the Nix closure and Guix portable-profile
formats.

For a direct local build with GHC and Cabal installed, run `cabal update`,
`cabal test all`, then `cabal run workbench-count -- 'one two'`. To adopt an existing
project, run `workbench init --adopt --language haskell`. Use `--root app` when
that Cabal project lives under `app/`. Adopted projects declare strict GHC warnings
in their Cabal files and supply a project-owned `scripts/coverage.mjs` for
instrumentation of their library and executable.

## Author or refresh a Hackage lock

Generate the plan from the project directory with the selected GHC and Cabal.
Choose a UTC Hackage index timestamp, substituting it for `index_state` below.
Open the selected native shell with `workbench shell --environment native`. In
that shell, use a private Cabal home with Hackage Security enabled so the plan
has authenticated package metadata.

```sh
lock_home=$(mktemp -d)
export CABAL_DIR="$lock_home"
export CABAL_CONFIG="$lock_home/config"
unset GHC_PACKAGE_PATH
export GHC_ENVIRONMENT=-
cat > "$CABAL_CONFIG" <<'CONFIG'
repository hackage.haskell.org
  url: https://hackage-content.haskell.org/
  secure: True
CONFIG
index_state=2026-02-01T00:00:00Z
cabal update
cabal freeze --project-dir="$PWD" --enable-tests --index-state="$index_state"
cabal build all --project-dir="$PWD" --enable-tests --dry-run --builddir="$lock_home/build"
```

Keep matching `cabal.project.freeze` and `hackage-lock.json` files beside the package
descriptions. In `$lock_home/build/cache/plan.json`, inspect every configured
`repo-tar` package, including transitive and test dependencies. Record its
`pkg-name` and `pkg-version` as `name` and `version`, its two SHA-256 values as
`archive_sha256` and `cabal_sha256`, and any resolved `flags`. Find the source
revision number whose SHA-256 matches `pkg-cabal-sha256` in the Hackage
`/package/NAME-VERSION/revisions/` catalog and record it as `revision`. Use that
same index timestamp for the lock's `index_state`.

Check both files with a fresh connected `workbench prepare` and then run
`workbench check --role type --role test`. The compiler supplies the boot
packages. For a lock shared across compilers, keep exact Hackage constraints
and let each pinned compiler choose its boot packages. If the Hackage solution
differs, keep matching freeze and lock files for each solution.

For this reference, regenerate the fixed-output declarations from the updated
lock before rebuilding Nix and Guix. Run both commands from the Workbench
repository root.

```sh
node examples/languages/haskell/scripts/managed-inputs.mjs
node scripts/managed-inputs.mjs --path examples/languages/haskell
```
