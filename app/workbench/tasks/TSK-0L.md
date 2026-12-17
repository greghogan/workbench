---
status: Accepted
---

# TSK-L: Add Perl 5 support and document language coverage

## Review summary

Add Perl 5 to Workbench's bundled languages. Developers can initialize a Perl starter or adopt an existing Perl project,
select a pinned interpreter, prepare locked CPAN dependencies, and build and check the project through the usual
Workbench commands. Deliver a reference Perl distribution with a small JSON command-line tool that exercises a compiled
Perl extension.

Qualify the reference on native Linux x64 and ARM64, macOS ARM64, and Windows x64, plus Nix and Guix on both Linux
architectures. Add a **Supported languages and platforms** link near the top of the README. Put the matrix at the top of
the language guide so developers can see where each bundled language's development and checks are supported.

### Toolchains and dependencies

Use Perl 5.42 as the initial common native line. Select its latest maintained patch available for the four targets,
using upstream source on Linux and macOS and the stable Strawberry Perl portable archive on Windows. Use the pinned
Windows compiler and runtime from that distribution when building XS extensions. Nix and Guix select Perl and available
tooling from their independent pins. Keep the reference compatible with the Perl versions selected by those
environments. Use Workbench's existing tool cache, acquisition verification, and offline import and preparation paths.

Use a project-owned `cpanfile` and `cpanfile.snapshot` for native dependency resolution. Carton deployment installs from
the locked distribution set. Verify the exact archive bytes against committed SHA-256 values and applicable upstream
authentication before installation. Include the bootstrap installer and check tools in the verification boundary.
Missing or altered required inputs stop preparation before package build code runs.

Use package-manager-provided dependencies in managed environments when they satisfy the reference requirements. Supply
any missing check tools through verified, pinned inputs prepared in the matching environment. Keep compiled modules
bound to the interpreter, architecture, and compiler used to build them. Normal checks use the prepared environment and
report when it needs preparation.

Use Perl::Tidy for formatting, Perl::Critic and the interpreter for static checks, and Test::More with `prove` for
behavioral tests. Run Devel::Cover in the native Linux x64 coverage gate and run behavioral tests on every target. Audit
the locked CPAN distributions using CPAN advisory data. Verify that the reference distribution installs and runs in a
fresh directory with its prepared dependencies.

### Supported languages and platforms

Use one row per bundled language and eight columns in this order.

| Language                     | Native Linux x64 | Native Linux ARM64 | Native macOS ARM64 | Native Windows x64 | Nix Linux x64 | Nix Linux ARM64 | Guix Linux x64 | Guix Linux ARM64 |
| ---------------------------- | ---------------- | ------------------ | ------------------ | ------------------ | ------------- | --------------- | -------------- | ---------------- |
| Supported target             | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ✅               |
| Example with partial support | ✅               | ✅                 | ✅                 | ✅                 | ✅            | ✅              | ✅             | ❌               |

Explain that ✅ means supported for development and checks and ❌ means unsupported. Link each real row to its reference
project. Derive or validate the table against the bundled language registry and the resolved reference check matrix.
Preserve each exact environment and architecture pairing so a missing Guix ARM64 target can appear independently of Guix
x64 and native ARM64. Link to the profile guide for release packaging and record check-specific exceptions near the
affected language.

## Delivery checklist

- [x] Provide pinned Perl interpreters and verified, locked CPAN preparation.
- [x] Ship the Perl starter and reference checks, qualify the eight targets, and document support for all bundled
      languages.

## Implementing-agent detail

Reuse the existing language starter, tool catalog, installation receipts, scoped acquisition, and CI matrix paths. Treat
`cpanfile`, its snapshot, archive digests, and interpreter identity as acquisition inputs. Keep example build and test
commands project-owned. On Windows, invoke the portable interpreter and its tools directly from the selected
installation and verify the compiler and Perl ABI used for XS preparation.

Add a Perl language ADR covering the support floor, dependency authority, and expected checks. Retain the exact tool
pins in their executable configuration. Use the focused hosted package and check selections for qualification on
platforms unavailable locally.

[Perl version policy](https://metacpan.org/pod/perlpolicy) ·
[Strawberry Perl releases](https://github.com/StrawberryPerl/Perl-Dist-Strawberry/releases) ·
[Carton deployment](https://metacpan.org/pod/Carton::Doc::Install) ·
[CPAN advisory data](https://metacpan.org/pod/CPAN::Audit)

## Verification

- Install the pinned interpreter in a fresh cache and confirm it is selected even when the host has another Perl.
- Prepare locked dependencies, including a compiled XS module, on each of the four native targets. Exercise cold and
  warm preparation, missing and altered archives, and an interpreter or architecture change that invalidates a prepared
  module. Use JSON::XS in the reference to prove the selected compiled module actually loads.
- Initialize and adopt a Perl project through Workbench. Run format, lint, syntax, test, package installation, and
  installed command checks. On Linux, run the applicable build and checks with networking unavailable after preparation.
  Run the configured native macOS and Windows checks using their normal execution policy.
- Verify the reference with prepared Nix and Guix environments on x64 and ARM64, and verify that the documentation check
  detects a stale cell for one exact environment and architecture pairing.
- Show the failed target and reason for any qualification gap. Bring a proposed reduction in Perl's target coverage back
  for review before publishing it as supported.

## Implementation account

The Perl runtime, dependency verification, and check policy are recorded in
[workbench:ADR-1A](../../../workbench/decisions/ADR-1A.md). Native preparation verifies the locked archives once, using
one keyring to authenticate PAUSE's signed catalogs, including signatures made by retired subkeys during their validity.
Workbench builds Carton with MakeMaker and deploys the frozen snapshot from the verified local mirror. Nix and Guix
reuse the authenticated SHA-256 pins.

Carton builds and stages installations under a short, owned path on Windows, preferring the cache volume when it allows
enough room for compiler paths. Preparation verifies a replacement before activation and preserves the previous tree for
recovery until publication succeeds. It checks the installed inventory on reuse. The check session shares the
interpreter ABI and coverage selection across Perl commands and ignores inherited Perl library paths.

The Perl coverage gate measures shipped modules and the command-line entry point using the ordinary tests. The source
inventory and floor belong to the example project. The release stages files listed in its manifest, and verification
exercises the resulting installation with the locked dependencies.

The Perl starter and reference share the same check definitions and lock format. The reference passed on all eight
targets. The hosted Windows check installed the reference on a different drive from the checkout. The Linux x64 and
ARM64 consumer checks exercised initialization, adoption, and rejection of a broken application. Both Linux x64 managed
release packages ran offline outside the source tree and package stores.
