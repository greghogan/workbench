---
summary: Racket CS, locked package archives, and headless checks and releases.
---

# ADR-1F: Racket

Use Racket CS and pin a native release. Use the selected package from the pinned Nix or Guix environment for managed
development. The Guix Racket package must support the target system before enrolling it in the check and release matrix.

Declare package requirements in `info.rkt`. Record exact external package revisions, catalog checksums, and SHA-256
digests of acquired archives. Establish publisher evidence where available and record gaps. Prepare a private package
scope from a verified local catalog, including the packages needed to run checks. Validate the project's declared
dependencies against that scope before publishing it to the cache. Keep each prepared scope tied to its declarations and
selected runtime, and place compiled output in the check workspace.

Use applicable formatter and review rules, strict package compilation, and RackUnit. Measure shipped code with Cover,
including unloaded modules and command subprocesses. Racket catalog packages have no matching advisory feed in the
configured scanner. Verify packaged commands after relocating the complete distribution on the intended target.
