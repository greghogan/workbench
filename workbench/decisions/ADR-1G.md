---
summary: Verified opam switches, frozen source inputs, and Dune checks and releases.
---

# ADR-1G: OCaml

Pin the native opam executable and the OCaml compiler release separately. Verify opam publisher evidence before
installation. Use pinned managed package sets for Nix and Guix. Select an explicit MinGW-w64 toolchain for native
Windows builds.

Freeze opam against an immutable repository snapshot and exact platform solutions. Verify the source bytes and resolve
the manifest's dependencies within the frozen lock. Check that the installation plan matches the complete lock. Execute
from a Workbench-owned switch at a stable prefix. Select a scope by compiler, host toolchain, target, and exact locked
inputs.

Check Dune formatting, strict compiler warnings, opam metadata, and behavioral tests. Use Bisect_ppx on a compatible
compiler and verify that wholly uncalled modules contribute missed lines. Check locked opam advisories online through
OSV. Validate the installed executable after relocating it outside of the switch.
