---
summary: Verified opam switches, frozen source inputs, and Dune checks and releases.
---

# ADR-1G: OCaml

Pin opam and the OCaml compiler independently for native builds. Verify the opam publisher signature before
installation. On Windows, use the MinGW-w64 tools from MSYS2 so opam and native dependencies agree on the Windows ABI.

Pin an immutable opam repository snapshot and an exact solution for each supported platform. Verify source digests and
check that the installation plan satisfies the manifest and matches the complete lock before building. Reuse an opam
switch only when the compiler, host toolchain, target, and locked inputs match. Install the switch at its final path
because the compiler embeds that path.

Check Dune formatting, strict compiler warnings, opam metadata, and behavior with Dune tests. Use Bisect_ppx with a
compatible compiler and count uncalled modules as missed so the coverage denominator includes all shipped code. Check
locked package versions against OSV in a separate connected check. Run the installed executable outside the switch to
detect dependencies on the development environment.
