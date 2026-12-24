---
summary: Signed GHC and Cabal tools, frozen Hackage inputs, and compiled releases.
---

# ADR-1I: Haskell

Pin GHC and Cabal for native development and verify their signed release catalogs before installation. Use Ormolu for
formatting and HLint for linting. When building a check tool from source, select its compiler independently of the
application's compiler. HLint can require a different version of the GHC parser API.

Commit the Cabal freeze file and Hackage index state. Lock the archive digests and Cabal metadata revisions as well as
the package versions because a Hackage revision can change dependency constraints without changing the version.
Authenticate the repository metadata during connected preparation. Resolve offline against the verified repository and
compare Cabal's plan with the lock before compilation. Check locked package versions against OSV separately online.

Compile with strict diagnostics and test both the library and the executable. Combine HPC results from separate
processes and count uncalled shipped modules as missed so coverage includes code exercised only by the command and code
that no test loads. Run the relocated command with the runtime dependencies declared for its release target.
