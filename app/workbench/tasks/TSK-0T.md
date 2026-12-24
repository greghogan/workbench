---
status: Accepted
---

# TSK-T: Add Haskell language support

## Review summary

Add a GHC and Cabal starter and adoption for existing Cabal projects. The reference should exercise a library, a
compiled command, and a locked Hackage dependency. Developers can prepare a Cabal build from frozen inputs, check the
library and executable, and verify a relocated release archive.

### Compiler and dependencies

Select a maintained GHC release for native development and qualify a separate compatibility floor with the reference's
explicit language and `base` bounds. Evaluate the GHC 9.14 LTS line with a compatible Cabal release using the
[upstream GHC distributions](https://www.haskell.org/ghc/download_ghc_9_14_2.html). Verify bindists and their publisher
evidence. Qualify native Linux x64 and ARM64, macOS ARM64, and Windows x64, including the compiler's system library and
Windows linker prerequisites.

Qualify coherent package sets from the pinned Nix and Guix environments on both Linux architectures. Match the project
bounds to the supported compiler and libraries in those sets. Check the formatter and linter for compatibility with the
selected language features before including them in the common gate.

Use
[Cabal freeze constraints and an index-state](https://cabal.readthedocs.io/en/latest/cabal-project-description-file.html)
for each distinct resolved plan. Verify the repository index and archive digests with
[Hackage Security](https://github.com/haskell/hackage-security). Prepare the package set before offline checks.

### Checks and releases

Use Ormolu and HLint in native and pinned managed environments. Compile the library, command, and tests with broad GHC
warnings and fail on warnings. Use Cabal tests for behavior and
[Haskell Program Coverage](https://ghc.gitlab.haskell.org/ghc/doc/users_guide/profiling.html) for the library and
command. Check locked package versions against the
[Haskell Security Advisory Database](https://github.com/haskell/security-advisories) in a separate connected check.

Package the Cabal executable with declared runtime requirements. Verify native archives after relocation and use the
existing Nix closure and Guix portable profile workflows for managed releases.

## Delivery checklist

- [x] Install and probe GHC and Cabal from their signed native release catalogs.
- [x] Deliver the Haskell starter, frozen Hackage preparation, checks, and native and managed release profiles.

## Implementing-agent detail

Detect `cabal.project` or standalone package descriptions and allow explicit adoption when roots overlap. Keep the
compiler and Cabal home under Workbench ownership. Use an isolated store and package database keyed by compiler, target,
and the locked dependency graph. Verify freeze constraints against the actual resolved plan, including transitive
packages and their source revisions. Keep compilation and coverage output separate from prepared sources. Use the
existing language registry and release profiles. Add a Haskell ADR for compiler selection, dependency authorities, and
the required checks.

## Verification

- Initialize and adopt Cabal projects, including a project below the repository root. Confirm that user Cabal state and
  a different compiler on `PATH` leave the selected tools and packages unchanged.
- Check cold preparation, warm reuse, and Linux offline builds. Reject a missing archive, an altered package input, or
  departure from the frozen plan.
- Exercise format drift, lint findings, strict compiler diagnostics, and test failure. Retain coverage from individual
  subprocesses and include unexecuted shipped modules. Report the measured HPC metric and qualify any conversion to a
  source-line floor.
- Run the installed executable outside the original checkout and package store on each supported target. Exercise
  Windows paths with spaces and verify the Linux releases offline.
- Record target evidence before updating the language support matrix. Bring any unsupported target or required check
  back for review with the qualification result.

## Implementation account

Workbench creates and adopts Cabal projects and installs GHC and Cabal from their signed release catalogs. Cabal's
freeze file fixes versions, but a Hackage revision can change a package's dependency constraints without changing its
version. Workbench authenticates the index and locks the metadata revisions and archive digests. Offline builds resolve
against the verified local repository and must reproduce the locked plan before compilation.

Workbench installs pinned Ormolu 0.8.1.1 and HLint 3.10 binaries where available. Linux ARM64 needs source builds for
both tools and macOS ARM64 needs one for HLint. The source builds use frozen Cabal plans and authenticated Hackage
inputs. HLint 3.10 requires the GHC 9.12 parser API. Building it with the signed GHC 9.12.4 distribution supplies those
libraries directly, shortens the build, and lets the application keep GHC 9.14.2.

HPC combines execution counts from the library tests and the command they launch. This captures code exercised only in
the child process and counts instrumented lines in uncalled modules as missed.

Linux x64 passed the native tool installation and the fresh prepared commit-stage checks for setup, format, lint, strict
compilation, and HPC. The packaged command ran from a separate working directory. HPC exercised all eight shipped lines
that start an instrumented expression. A separate fixture confirmed that Ormolu rejects formatting drift and repairs it,
and HLint reports a lint finding with a failing status. Both checker locks also built from verified local Hackage
sources on Linux x64. The relocated executables formatted or linted the reference after their Cabal stores were made
inaccessible. The HLint build used the bundled libyaml source and required no system libyaml. The installed Workbench
package passed starter creation and nested adoption on Linux x64.

On Linux x64, the Guix checks and the Nix checks in Docker passed, including HPC. The Nix closure and Guix archive ran
offline in clean containers. On ARM64, preparation, formatting, linting, compilation, and tests passed under emulation
in Guix and Nix. Both ARM64 releases ran offline on a native Linux host. The connected advisory check passed.

Native checks passed on Linux ARM64, macOS ARM64, and Windows x64. Each host ran the packaged command after relocation.
