---
status: Accepted
---

# TSK-R: Add OCaml language support

## Review summary

Add a Dune starter and adoption for projects that declare their package requirements in opam metadata. The reference
should contain a library, a command, tests, and one locked external dependency. Developers use Workbench to prepare the
compiler and dependencies, check the project, and verify a relocated release.

### Runtime and dependency selection

Use [OCaml's maintained release lines](https://ocaml.org/releases) to select an exact native development pin and a
separate compatibility floor. Evaluate 5.5 for development and the maintained 4.14 patch line for compatibility. Acquire
[verified opam binaries](https://opam.ocaml.org/doc/Install.html) and use isolated switches and native compilers.
Qualify Linux x64 and ARM64, macOS ARM64, and the Windows x64
[MinGW-w64 compiler port](https://opam.ocaml.org/blog/opam-2-2-0-windows/).

Use the corresponding OCaml package sets in the pinned Nix and Guix environments on both Linux architectures. Check that
compiler, Dune, formatter, and libraries can be selected together. In particular, qualify the coherent 4.14-based Guix
package set before depending on a newer compiler feature or formatter option.

Use project opam manifests and a locked dependency solution for each distinct compiler and target where the solution
differs. Freeze it against a pinned repository snapshot and verified source archives. Use Dune for builds, checks, and
installation staging.

### Checks and releases

Use Dune format check and write paths with OCamlFormat. Compile with a broad, consistent warning policy, lint opam
metadata, and run Dune tests. Use [Bisect_ppx](https://ocaml-ppx.github.io/bisect_ppx/) to measure instrumentation
points. Qualify source-line attribution before applying a line floor. Check the locked packages against the
[OCaml security advisories](https://github.com/ocaml/security-advisories) in a separate connected check.

Verify the installed native command in a relocated archive. Use the existing closure or portable profile for managed
packages.

## Delivery checklist

- [x] Deliver the OCaml starter, verified opam preparation, Dune checks, and release profiles. Qualify the native and
      managed targets and document their runtime and coverage requirements.

## Implementing-agent detail

Recognize Dune projects with opam metadata and use explicit adoption when a repository contains ambiguous package roots.
Check that strict opam installation has a complete lock before resolution. Verify the resolved versions, source
archives, opam recipes, and package patches before executing them. Run Dune from the Workbench-owned switch and build
directory. Keep the switch identity tied to the compiler, target, system toolchain, and lock. Give managed builds their
declared package definitions and verified inputs. Add an OCaml ADR for these authorities and checks.

## Verification

- Initialize and adopt Dune roots, including one below the repository root. Confirm tool and switch selection with
  another opam installation on `PATH`.
- Check cold and warm preparation, lock preservation, rejection of missing or altered sources, and offline Linux builds.
  Confirm distinct compiler or target inputs cannot reuse an incompatible switch.
- Exercise a format error, compiler warning, and failing test. Check that coverage includes missed and untouched shipped
  code and tests that execute the command in a separate process.
- Verify the installed executable outside the switch and source tree on every supported target. Exercise Windows paths
  with spaces and check any declared system DLL requirements on a compatible host.
- Record target evidence before updating the language support matrix. Bring any unsupported target or required check
  back for review with the qualification result.

## Implementation account

Workbench creates Dune projects and adopts existing projects from their opam manifests. Nix and Guix use their pinned
OCaml package sets. Each native build selects a frozen opam solution for its compiler and platform. Workbench verifies
the repository snapshot and source archives before creating the switch. A change to the compiler, host toolchain,
target, or lock selects a separate switch so compiled dependencies cannot leak between incompatible builds.

The Windows locks select the MinGW64 environment from MSYS2. Workbench keeps a stable, short switch path because opam
embeds that path in the compiler installation. The verified repository copy and Dune install prefix also leave space for
nested package sources and temporary files.

The primary OCaml 5.5 profile runs Dune tests without instrumentation. Bisect_ppx needs a version of ppxlib that is
incompatible with this compiler. Developers can select the native 4.14.5 profile for coverage. The Guix coverage gate
combines results from the library tests and the command they launch, including missed lines in shipped code.

The installed Workbench package passed starter creation and nested adoption on Linux x64.

On Linux x64, checks passed in the native environment, in Guix, and in Docker with Nix. The native archive ran after
relocation. The Nix closure and Guix archive ran offline in clean containers. On ARM64, preparation, formatting,
linting, compilation, and behavioral checks passed under emulation in Guix and Nix. Both ARM64 releases ran offline on a
native Linux host. The connected advisory check passed.

Native checks passed on Linux ARM64, macOS ARM64, and Windows x64. Each host ran the packaged command after relocation.
A fresh Linux x64 switch built from cached sources offline and passed compilation and tests.
