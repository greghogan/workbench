---
status: Accepted
---

# TSK-U: Add Zig language support

## Review summary

Add a Zig starter and support existing projects that use the Zig build system. The example should expose a library
function and a command that calls it. A developer can prepare a pinned compiler and package inputs once, run checks
offline on Linux, and unpack and run the release on a compatible host without installing Zig.

### Toolchain and packages

Evaluate Zig 0.17.1 from the [official download index](https://ziglang.org/download/index.json). Verify the publisher's
signature and archive digest before installation. Keep the standard library with the compiler. Use Zig's own build steps
so projects can adopt the checks without introducing CMake or duplicating their build definitions.

Use a dependency-free starter. Exercise a pinned external package in a separate fixture so the first build stays small
and the managed environments still prove that acquisition works. Treat package identity and archive integrity as
separate checks. Zig hashes the unpacked package contents. Preserve that check when serving an archive from cache.

### Platform support

Qualify native Linux x64 and ARM64, macOS ARM64, and Windows x64. Qualify Nix and Guix separately on each Linux
architecture. Record which compiler each environment supplies and test the same sources with it. A cross-compiled binary
alone cannot establish that a developer can build and run tests on that host.

## Delivery checklist

- [x] Prepare verified Zig distributions and frozen package inputs for native and managed builds.
- [x] Ship the Zig example, starter, adoption defaults, checks, release packaging, documentation, and platform evidence.

## Implementing-agent detail

Use the shared toolchain cache and a project-owned build cache. Keep package acquisition separate from executing project
build scripts. Resolve the complete dependency graph declared by the fixture, including transitive inputs. Check that an
offline build cannot silently obtain missing inputs from the developer's Zig cache.

Make the default build install the command and expose a test step for the library and command. Wire formatting and
format repair to the same source selection. Run safety-checked tests and verify the optimized executable independently.
Determine whether available instrumentation identifies executable lines in uncalled shipped code before reporting
coverage. Document any unsupported check and its reason in the language decision.

Use the installed output for packaging. Publish the starter and platform matrix through the existing language registry,
documentation, and CI selection paths. Use the managed release profiles where qualified.

## Verification

Initialize a project and adopt an existing nested project with a different executable name. Put another Zig version on
PATH and verify the selected compiler and standard library. Exercise a cold install, warm reuse, and an offline build
with isolated user state. Check failure for a corrupted archive, a wrong package hash, and a missing transitive
dependency.

Introduce formatting drift, a compiler diagnostic, and a failing assertion separately. Verify that each reaches the
owning check. Move the installed command outside the source and cache trees, then check its output and exit status.
Record results per target and distinguish hosted execution from emulation.

## Implementation account

The native installer verifies the Zig 0.17.1 distribution and selects its bundled standard library. Nix supplies 0.17.1
and Guix supplies 0.16.0. Both build the same example. Workbench checks that the compiler and manifest are unchanged
before publishing the fetched tree, then uses Zig's system mode with private caches. The starter has no dependencies.

The relocated safety-optimized command and the native Linux x64 tests passed. Workbench selected the pinned compiler and
standard library with Guix's compiler first on the search path. Initialization and nested adoption preserved a renamed
command. Formatting, compilation, and behavior checks rejected their respective faults. An uncalled function had no
entry in the executable line table, so the example reports test results without a coverage percentage.

After the fixture's source server stopped, Zig 0.16.0 and 0.17.1 built it offline using only the prepared packages.
Removing a transitive dependency made the build fail even with a warm developer cache. This catches incomplete
preparation before another developer encounters it on a clean machine. Separate checks rejected a bad package hash, a
damaged archive, and a modified cache entry.

Nix and Guix built the example and ran its tests on local Linux x64 and hosted Linux ARM64. Each installed command
handled valid and invalid calls from a separate directory. The native gate passed setup, formatting, and offline tests
on both architectures. The hosted ARM64 run used the project's Ubuntu 26.04 runner and standard Linux prerequisites.

Hosted macOS ARM64 and Windows x64 passed setup, formatting, and tests. Workbench built, unpacked, and ran the native
archives for Linux x64, Linux ARM64, macOS ARM64, and Windows x64.
