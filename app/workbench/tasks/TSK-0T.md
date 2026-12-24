---
status: Approved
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
- [ ] Deliver the Haskell starter, frozen Hackage preparation, checks, and native and managed release profiles.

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

Workbench uses the pinned GHC and Cabal executables from their verified release archives. Native preparation installs
the compiler at its final prefix, and the required host tools are checked before installation.
