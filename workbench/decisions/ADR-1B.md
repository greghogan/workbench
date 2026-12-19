---
summary: Pinned Rakudo, verified and frozen Raku distributions, and portable reference checks.
---

# ADR-1B: Raku

Declare the minimum language level in the distribution's `META6.json`. Pin native Rakudo independently in
`.tool-versions` and use the compiler, MoarVM, and Zef from a signed Rakudo release. Native Linux ARM64 builds those
components from the signed Rakudo Star source bundle. Nix and Guix select tools through their existing environment pins.

Declare distribution dependencies in `META6.json` and record the complete external closure in `raku.lock.json`. Record
the exact version, authority, API, archive URL, digest, and available publisher authentication. Verify available
publisher evidence at native acquisition. Managed inputs stage the same archive digests in their fixed-output stores.
Validate archive metadata against the lock and install the graph in dependency order through Zef with only local path
services enabled. Keep prepared modules separate by target, toolchain and lock.

Run compiler checks, TAP tests with Raku's built-in `Test` module, and an installed-command check from outside the
checkout. Track platform qualification in the language support matrix. Treat MoarVM execution traces as diagnostic until
a coverage tool can account for executable lines in files that tests never load. A formatting check requires a
source-preserving formatter.

Raku dependency advisory coverage is unavailable because
[OSV's covered ecosystems](https://google.github.io/osv.dev/data/#covered-ecosystems) omit Raku.
