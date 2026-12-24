---
summary: Pinned Nim and C toolchains, frozen Nimble sources, and native releases.
---

# ADR-1H: Nim

Pin Nim and select the C backend using the project's declared compiler and target. Use Nim 2.4 for native development
and qualify the maintained 2.2 line separately. Select Nim and a coherent C compiler from the pinned Nix or Guix
environment for managed development.

Prepare exact Nimble sources outside checks. Bind the resolved revision, archive SHA-256, Nimble tree checksum, and
dependency graph to the project manifest and lock. Use a private read-only package source tree and separate writable
compiler products. Use the selected Nim compiler without implicit toolchain or package acquisition during checks.

Use nimpretty, strict compilation, and unit and executable tests. Report a coverage metric or enable a floor only after
the tool attributes execution accurately to Nim source, including uncalled shipped modules. The C-backend tools
evaluated for this example did not meet that condition. Nimble has no matching configured advisory feed. Verify release
executables after relocating their complete runtime directory on a compatible host.
