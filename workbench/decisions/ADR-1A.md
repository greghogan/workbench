---
summary: Perl runtime support, verified CPAN deployment, and checks with native modules.
---

# ADR-1A: Perl

Declare the application's minimum Perl release in its distribution metadata and pin the native development interpreter
independently. On Windows, use the Strawberry Perl compiler and runtime together for XS. Nix and Guix own their
interpreter and compiler selections through their environment pins.

Keep CPAN requirements, a Carton snapshot, and SHA-256 digests for the locked distribution archives in the project.
Verify the PAUSE signing authority, author path, and digest when acquiring CPAN archives. Install from the verified
archive set with Carton deployment. Include the installer and development tools in the same verification boundary.
Retain compiled dependencies only for the interpreter and build environment that produced them.

Check formatting with Perl::Tidy, analyze source with Perl::Critic and `perl -c`, and test with Test::More. Check the
locked releases against CPAN advisories and verify the installed distribution in a fresh directory. Exercise compiled
extensions in the reference and collect Devel::Cover evidence in native Linux x64 CI.

Rationale: The interpreter and compiler together determine whether a prepared XS extension can be loaded. Verified
archives and a frozen deployment keep source selection independent of the local CPAN installation.
