---
status: Accepted
---

# TSK-S: Add Nim language support

## Review summary

Add a Nim C-backend starter and adoption for projects using Nimble. The reference should exercise a small compiled
command, a tested library, and a locked external Nimble package. Use the same Workbench workflow for dependency
preparation, local checks, and release verification.

### Compiler and dependencies

Select an exact native compiler and a separately qualified language floor from the
[maintained Nim releases](https://nim-lang.org/install.html). Evaluate 2.4 for development and 2.2 for compatibility.
Upstream publishes compiler archives with digests for Linux x64 and ARM64, macOS ARM64, and Windows x64. Match each
archive to the host and its ABI. Select the C compiler through Workbench's native compiler profiles and verify that the
toolchain also works for release linking.

Use Nim, Nimble, and the C compiler from the pinned environments. The pinned Nix package set uses Nim 2.2, and the
pinned Guix package uses Nim 2.4. Realize and check each managed profile on x64 and ARM64.

Use a project Nimble manifest and `nimble.lock` for dependency selection. Verify source revisions and archive digests
before invoking package scripts. Keep a Workbench-owned prepared package tree for regular checks. See
[Nimble's lock and package workflow](https://github.com/nim-lang/nimble).

### Checks and releases

Choose one canonical formatter with check and write modes across the selected compiler versions. Evaluate
[nph](https://github.com/arnetheduck/nph) and the bundled Nim formatter on the same reference source. Enable strict
usable Nim diagnostics, use `std/unittest` for behavior, and test the compiled command in a separate process. Qualify
source coverage through the C backend using
[Nim source line directives](https://nim-lang.org/docs/nimc.html#additional-features-linedir-option) and the selected
coverage compiler. Publish coverage only when it measures executed and unexecuted Nim source accurately.

Build the release with the pinned compiler and declared host runtime libraries. Verify native archives outside the
checkout and build cache. Use the existing Nix closure and Guix portable profile workflows. Check advisory coverage for
locked Nimble packages before enabling an online advisory gate. Document any gap in the Nim ADR.

## Delivery checklist

- [x] Deliver the Nim starter, verified Nimble preparation, native checks and managed checks, and release profiles.
      Qualify the target and compiler combinations and document their supported checks.

## Implementing-agent detail

Detect Nimble manifests without executing them. Resolve and record the dependency graph with a dedicated lock operation.
Verify actual source bytes during preparation and build from owned local inputs. Keep the package and compiler output
identities bound to the Nim version, selected C compiler and runtime, target, and lock. Ensure check execution uses the
selected compiler and prepared packages without acquiring a compiler through Nimble. Reuse existing language, compiler,
check, and artifact infrastructure. Document the compiler and package authorities in a Nim ADR.

## Verification

- Initialize and adopt standalone and nested roots. Confirm a different compiler on `PATH` and user Nimble packages
  leave tool and dependency selection unchanged.
- Verify frozen offline use after preparation, separate reuse across distinct compiler and target inputs, and rejection
  of missing or changed dependency sources.
- Exercise formatting, diagnostics, library tests, and command behavior. Assess coverage against a shipped file that
  ordinary tests never load. Confirm routine checks report no coverage metric when source attribution fails.
- Run the relocated release on each supported target with the declared runtime prerequisites. Exercise Windows paths
  with spaces and verify the Linux artifacts offline.
- Record target evidence before updating the language support matrix. Bring any unsupported target or required check
  back for review with the qualification result.

## Implementation account

Workbench creates and adopts Nimble projects that use Nim's C backend. The starter formats with the selected release's
bundled nimpretty and compiles with the project's C toolchain for both checks and releases. The lock command resolves
literal manifest requirements from reviewed archive declarations. Preparation verifies the archive bytes and Nimble
source-tree checksum so routine checks can use the locked sources offline without relying on a user's Nimble directory.

Tests exercise the library and launch the compiled command. The coverage probes included a shipped module that the tests
never imported. LLVM reported execution against generated C, gcov assigned hits to nonexistent Nim lines, and both
omitted the untouched module. The untouched module would contribute no missed lines, inflating the result. Workbench
omits the coverage figure and floor until it can measure all shipped Nim source reliably. No configured advisory feed
matches Nimble packages.

The installed Workbench package passed starter creation and nested adoption on Linux x64.

On Linux x64, the native and Guix prepared checks and the Nix checks in Docker passed. The native archive ran after
relocation. The Nix closure and Guix archive ran offline in clean containers. On ARM64, preparation, formatting,
linting, and tests passed under emulation in Guix and Nix. Both ARM64 releases ran offline on a native Linux host.

Native checks passed on Linux ARM64, macOS ARM64, and Windows x64. Each host ran the relocated command outside the
checkout and build directory.
