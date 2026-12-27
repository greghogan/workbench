# OCaml reference

## Starter checks

The Dune library counts words separated by ASCII whitespace. The native command
uses Yojson to emit the result as JSON.

```sh
workbench tools install
workbench prepare
workbench check
workbench check --role release
workbench check --role release-verify
```

Run the installed command with one text argument, for example
`dist/ocaml/bin/workbench-count "one two three"`. A native release needs a
compatible host OS and CPU and the system libraries used by its compiler.
Managed release packages use the environment's closure.

The reference pins opam in `.tool-versions` and the development compiler in
`.ocaml-version`.
`opam-repository.json` selects the complete lock for the compiler and target.
Workbench verifies the pinned repository snapshot and the source archives that
its recipes declare before installing the switch. The opam executable has an
upstream detached signature. The repository snapshot uses its recorded SHA-256
because GitHub provides that source archive without a detached signature.
Native source builds require the platform C toolchain, make, and a POSIX shell.
On Windows, put MSYS2's MinGW64 GCC, GNU make, sh, patch, diffutils, unzip, and rsync ahead of
Git Bash on PATH before preparation. For a default installation, use
`C:\msys64\mingw64\bin` and `C:\msys64\usr\bin`. Workbench selects the MSYS2
installation containing make for both lock refresh and switch preparation.

Use `workbench check --role format-write` to format the checkout. The unit tests
exercise the library, and the integration tests invoke the command as a
separate process. The managed Guix coverage check reports Bisect_ppx
instrumentation points and enforces a 90% floor on instrumented source lines in
the library and command. The native 4.14.5 lock includes Bisect_ppx. The current
Bisect_ppx release requires a version of ppxlib that is incompatible with the
primary native 5.5 compiler, so the 5.5 profile runs ordinary tests.

Select the compatibility profile explicitly to run native coverage.

```sh
WORKBENCH_OCAML_COMPILER=4.14.5 workbench prepare --environment native
WORKBENCH_OCAML_COMPILER=4.14.5 workbench check --environment native --role coverage
```

With a compatible compiler, Dune, and the project's dependencies already
installed, run `dune runtest` directly. Run `dune build @fmt --disable-promotion`
to check formatting without modifying the checkout. The managed Guix and Nix
definitions select their own OCaml package sets.

Use `workbench init --adopt --language ocaml` for an existing root with
`dune-project` and an opam manifest. Supply `--root PATH` for a nested root.
If one Dune root contains several opam manifests, set the `manifest` field in
its [opam repository declaration](opam-repository.json) before adopting it.

Declare the opam binary in `.tool-versions` and the compiler in
`.ocaml-version`. Install the pinned opam and resolve a lock for the current
native target. For an initial lock, supply the reviewed opam repository commit
and the SHA-256 of its GitHub source archive.

```sh
workbench tools install --path PATH
workbench tools ocaml-lock --path PATH --snapshot COMMIT --sha256 SHA256
```

For routine refreshes, run `workbench tools ocaml-lock --path PATH` with the
existing repository pin. The command verifies the snapshot and resolves
metadata without running package builds. It writes the selected compiler's
lock for the current host target. Use `--compiler 4.14.5 --with-coverage` for
the example's compatibility lock. Refresh each affected target after changing
the opam manifest or repository pin.

Select the bundled checks in `workbench/automation.toml`:

```toml
[[check_suite]]
language = "ocaml"
path = "."
```

Use the selected root for both commands. Adapt the example coverage and release
verification scripts to the files and executables shipped by your project.
