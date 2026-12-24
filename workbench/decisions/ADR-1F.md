---
summary: Racket CS, locked package archives, and headless checks and releases.
---

# ADR-1F: Racket

Use Racket CS and pin the native release. Declare package requirements in `info.rkt`. The Racket distribution supplies
some packages, so lock external packages by exact revision, catalog checksum, and archive SHA-256. Reuse a prepared
package scope only when the runtime and package declarations match.

Verify publisher evidence where available and record gaps. Use a private package scope built from a verified local
catalog for both application dependencies and check tools. Check the declared dependencies in isolation so packages
installed by the developer cannot hide missing declarations. Keep compiled output separate from the shared package
scope.

Use `raco fmt`, the applicable `raco review` rules, strict compilation, and RackUnit. Measure shipped code with Cover,
including unloaded modules and command subprocesses. Move the entire `raco distribute` directory when testing a release
on its target host because the executable depends on files alongside it.
