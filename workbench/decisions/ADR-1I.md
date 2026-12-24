---
summary: Signed GHC and Cabal tools, frozen Hackage inputs, and compiled releases.
---

# ADR-1I: Haskell

Pin GHC and Cabal for native development and verify their signed release catalogs before installation. Use the pinned
Nix or Guix compiler and package definitions for managed targets.

Commit the Cabal freeze and Hackage index state with exact package versions, archive digests, and Cabal metadata
revisions. Authenticate Hackage metadata during connected preparation. Use the verified package repository offline and
verify Cabal's resolved plan before compilation.

Compile with strict diagnostics and test the library and executable. Run Ormolu and HLint in native and managed
environments. On native targets, verify pinned upstream binaries where available and build missing binaries from
authenticated, frozen Hackage inputs with a separately selected build compiler. Measure shipped source with HPC,
including uncalled modules and separate subprocess results. Check exact Hackage package versions through OSV in a
separate connected check. Verify relocated native and managed commands in their intended runtime environments.
