# Racket reference

## Starter checks

`workbench-count` counts whitespace-delimited words and prints one JSON result.
The Racket CS version is pinned in `.tool-versions`. The library uses
`threading-lib` from the Racket package catalog.

```sh
workbench tools install
workbench prepare
workbench check
workbench check --role format-write
workbench check --role release
```

`info.rkt` declares the package requirements. `racket.lock.json` records the
resolved external package revisions, catalog checksums, and exact archive
SHA-256 digests. The lock records `unavailable` for archives without a verified
publisher signature or attestation. Workbench prepares a project-specific
package scope. The toolchain supplies `base` and `racket-lib`.

The checks run `raco fmt`, `raco review` on Racket modules, `raco make`, and
RackUnit through `raco test`. The linter's package analysis needs Typed Racket
in the development scope. Cover measures source under `lib/` and `bin/`,
including source that no test loads and the command exercised in a separate
process. The reference requires 90% line coverage.

Run the distributed executable on a compatible OS and architecture. Keep the
files produced by `raco distribute` together when moving the command.

```sh
dist/racket/bin/workbench-count "one two three"
# {"words":3}
```

The Windows distribution places the executable at
`dist\racket\workbench-count.exe`. The Nix closure and Guix portable release
profiles target Linux x64 and ARM64.

To adopt a package with `info.rkt`, run
`workbench init --adopt --language racket`. Pass `--root app` when the package
is below the repository root. Select the bundled suite in
`workbench/automation.toml` when its roles fit the project. The check script
and lock belong to the selected package root. Adapt the reference scripts to
your source layout, command, and coverage scope.

```toml
[[check_suite]]
language = "racket"
path = "."
```
