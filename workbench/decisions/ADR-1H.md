---
summary: Pinned Nim and C toolchains, frozen Nimble sources, and native releases.
---

# ADR-1H: Nim

Use Nim's C backend. The C compiler compiles and links the generated code, so select it for the declared target
alongside Nim. Pin the native development compiler separately from the oldest supported release and test both to verify
the compatibility promised by the Nimble manifest.

Resolve the full Nimble dependency graph during preparation. Record each resolved revision with its archive SHA-256 and
Nimble tree checksum. Verify both against the locked inputs. Keep the verified sources read-only and write compiler
output separately so builds can share sources without sharing target-specific products. Run checks with the selected
compiler and disable implicit downloads of tools and packages.

Use nimpretty, strict compilation, and unit and executable tests. Nim's C backend can map a single Nim expression to
several generated C statements. Report coverage or enforce a floor only when execution maps reliably to Nim source and
uncalled shipped modules count as missed. Test the relocated release with its complete runtime directory on a compatible
host.
