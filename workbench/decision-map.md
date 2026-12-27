# Decision map

Scope charter: [CHARTER.md](CHARTER.md).

- [workbench:ADR-0: Improving Workbench through use](decisions/ADR-00.md) — Feedback from developers and agents using
  Workbench.
- [workbench:ADR-1: Decision records and authority](decisions/ADR-01.md) — Charter authority, human review, draft
  authority, and decision acceptance.
- [workbench:ADR-2: Project scopes and adopted material](decisions/ADR-02.md) — Project ownership, collection adoption,
  complete definition replacement, and scoped references.
- [workbench:ADR-3: Independent adoption of records and tools](decisions/ADR-03.md) — Independent adoption of records
  and tools, consumer ownership, and self-contained guidance.
- [workbench:ADR-4: Record contracts](decisions/ADR-04.md) — Scoped identities, references, supporting files, schemas,
  migrations, and canonical formatting.
- [workbench:ADR-5: Maps and agent context](decisions/ADR-05.md) — Generated record routing and instructions, curated
  source maps, and local context discovery.
- [workbench:ADR-6: Skills and policy boundaries](decisions/ADR-06.md) — Concise workflows, policy boundaries,
  consistent invocation, skill ownership, and behavioral evaluation.
- [workbench:ADR-7: Tasks and feedback](decisions/ADR-07.md) — Adaptive plans, task accounts across commits, human
  decisions, relationships, and completion evidence.
- [workbench:ADR-8: Experiments and measurement evidence](decisions/ADR-08.md) — Approved experiment protocols,
  assessable comparisons, proportionate evidence, and human review of results.
- [workbench:ADR-9: Citation records and source acquisition](decisions/ADR-09.md) — Preserved sources, bibliographic
  metadata, acquisition provenance, and document storage.
- [workbench:ADR-A: Toolchains and engineering constraints](decisions/ADR-0A.md) — Authoritative pins, maintained
  support boundaries, complete language definitions, comprehensive checks, and shipped-code coverage.
- [workbench:ADR-B: Test evidence and isolation](decisions/ADR-0B.md) — Behavioral assertions, isolated execution,
  coverage deltas and floors, and advisory timing.
- [workbench:ADR-C: Review and coherent changes](decisions/ADR-0C.md) — Whole-changeset review, cause and recurrence,
  semantic boundaries, and coherent commits.
- [workbench:ADR-D: Compatibility and existing data](decisions/ADR-0D.md) — Independent human choices for backward
  compatibility and migration or deletion of existing data.
- [workbench:ADR-E: Errors, diagnostics, and observability](decisions/ADR-0E.md) — Failure causes, safe bounded retries,
  explicit outcomes, purposeful logs and metrics, and diagnostic limits.
- [workbench:ADR-F: Documentation sources and verification](decisions/ADR-0F.md) — Purposeful documentation,
  authoritative definitions, and verified examples.
- [workbench:ADR-G: Durable state and recovery](decisions/ADR-0G.md) — Atomic visibility, explicit conflict resolution,
  durability guarantees, and interruption recovery.
- [workbench:ADR-H: Concurrency and resource ownership](decisions/ADR-0H.md) — Operation ownership, shutdown, stale
  results, capacity limits, and responsiveness.
- [workbench:ADR-I: Configuration and filesystem ownership](decisions/ADR-0I.md) — Storage classes, native platform
  locations, configuration ownership, and safe cleanup.
- [workbench:ADR-J: Trust and privilege boundaries](decisions/ADR-0J.md) — Authorization, helpers, plugins, caller-owned
  paths.
- [workbench:ADR-K: Dependencies, credentials, and supply-chain evidence](decisions/ADR-0K.md) — Verified acquisition,
  upgrades, credentials.
- [workbench:ADR-L: Adopted record collections](decisions/ADR-0L.md) — Self-contained collections, editable adopted
  copies, reconciliation, and reviewed local activation and compatibility.
- [workbench:ADR-M: Architecture-specific optimization](decisions/ADR-0M.md) — CPU baseline, safe dispatch,
  verification.
- [workbench:ADR-N: Native artifact acquisition and installation](decisions/ADR-0N.md) — Delegated installation,
  selective native archive acquisition, verified activation, and cache reuse.
- [workbench:ADR-O: Build optimization](decisions/ADR-0O.md) — Optional LTO and profile-guided optimization, compatible
  tools, representative training, and verified artifacts.
- [workbench:ADR-P: Development environments](decisions/ADR-0P.md) — Local selection, managed tool authority,
  package-derived environments, development tools, and human-led updates.
- [workbench:ADR-Q: Nix development environments](decisions/ADR-0Q.md) — Locked flakes, package-derived development
  shells, and disposable containers.
- [workbench:ADR-R: Guix development environments](decisions/ADR-0R.md) — Authenticated channels, package-derived
  development manifests, compiler variants, and working-tree builds.
- [workbench:ADR-S: Builds and deployment artifacts](decisions/ADR-0S.md) — Artifact profiles, separate toolchain and
  dependency inputs, verified transfer, and retention.
- [workbench:ADR-T: Dev Container workspaces](decisions/ADR-0T.md) — Standard Linux workspaces, selected tool authority,
  checkout preservation, and independent native evidence.
- [workbench:ADR-U: Quality gates](decisions/ADR-0U.md) — Configured checks and complete proposed-tree gates.
- [workbench:ADR-V: Live service operations](decisions/ADR-0V.md) — Activation, migration, recovery, live tests.
- [workbench:ADR-W: Terminal user interfaces](decisions/ADR-0W.md) — Keyboard access, plain presentation, independent
  color control, safe rendering, cancellation, and restoration.
- [workbench:ADR-X: Release records and verified artifacts](decisions/ADR-0X.md) — Immutable artifacts, digests,
  yanking.
- [workbench:ADR-Y: Continuous integration](decisions/ADR-0Y.md) — Configured CI coverage, focused hosted diagnostics,
  prepared environments, and publication authorization.
- [workbench:ADR-Z: Rust](decisions/ADR-0Z.md) — Error and unsafe-code contracts, stable and Miri toolchains, compiler
  support, and Linux portability.
- [workbench:ADR-10: Python](decisions/ADR-10.md) — Supported interpreters and strict tools.
- [workbench:ADR-11: Node, TypeScript, and JavaScript](decisions/ADR-11.md) — Node release policy, independent API
  targets, strict authoring, distinct language definitions, and portable releases.
- [workbench:ADR-12: C and C++](decisions/ADR-12.md) — Compiler and language targets, required LLVM checks,
  platform-specific compilers, and dependency ABI ownership.
- [workbench:ADR-13: Go](decisions/ADR-13.md) — Module/tool pins, analysis, race detection, and portable executable
  releases.
- [workbench:ADR-14: Java](decisions/ADR-14.md) — Maintained JDKs, project-owned release targets, verified build
  dependencies, strict checks, and portable JARs.
- [workbench:ADR-15: Ruby](decisions/ADR-15.md) — Gem-declared support, frozen checksummed dependencies, strict Ruby
  analysis, and portable gems.
- [workbench:ADR-16: PHP](decisions/ADR-16.md) — Independent application and tool locks, verified Composer
  distributions, strict analysis, and portable packages.
- [workbench:ADR-17: AWS boundaries](decisions/ADR-17.md) — Accounts, SDK credentials, live-test limits.
- [workbench:ADR-18: Section 508 conformance](decisions/ADR-18.md) — Section 508 accessibility requirements, conformance
  scope, and supporting evidence.
- [workbench:ADR-19: Web interfaces and stable URLs](decisions/ADR-19.md) — Stable resource identities, direct
  navigation, hypermedia controls, and explicit view choices.
- [workbench:ADR-1A: Perl](decisions/ADR-1A.md) — Perl runtime support, verified CPAN deployment, and checks with native
  modules.
- [workbench:ADR-1B: Raku](decisions/ADR-1B.md) — Pinned Rakudo, verified and frozen Raku distributions, and portable
  reference checks.
- [workbench:ADR-1C: Lua](decisions/ADR-1C.md) — Lua runtime declarations, verified LuaRocks locks, and portable checks
  and packages.
- [workbench:ADR-1D: Kotlin](decisions/ADR-1D.md) — Kotlin build systems, verified inputs, runtime targets, and portable
  verification.
- [workbench:ADR-1E: Elixir](decisions/ADR-1E.md) — Compatible Elixir and Erlang/OTP runtimes, frozen Hex inputs, and
  portable Mix checks.
- [workbench:ADR-1F: Racket](decisions/ADR-1F.md) — Racket CS, locked package archives, and headless checks and
  releases.
- [workbench:ADR-1G: OCaml](decisions/ADR-1G.md) — Verified opam switches, frozen source inputs, and Dune checks and
  releases.
- [workbench:ADR-1H: Nim](decisions/ADR-1H.md) — Pinned Nim and C toolchains, frozen Nimble sources, and native
  releases.
- [workbench:ADR-1I: Haskell](decisions/ADR-1I.md) — Signed GHC and Cabal tools, frozen Hackage inputs, and compiled
  releases.
- [workbench:ADR-1J: Zig](decisions/ADR-1J.md) — Signed Zig distributions, offline package trees, and safety-checked
  installed commands.

## Subproject decisions maps

- [workbench-app](../app/workbench/decision-map.md)
- [workbench-c](../examples/languages/c/workbench/decision-map.md)
- [workbench-cpp](../examples/languages/cpp/workbench/decision-map.md)
- [workbench-go](../examples/languages/go/workbench/decision-map.md)
- [workbench-java](../examples/languages/java/workbench/decision-map.md)
- [workbench-javascript](../examples/languages/javascript/workbench/decision-map.md)
- [workbench-perl](../examples/languages/perl/workbench/decision-map.md)
- [workbench-php](../examples/languages/php/workbench/decision-map.md)
- [workbench-python](../examples/languages/python/workbench/decision-map.md)
- [workbench-raku](../examples/languages/raku/workbench/decision-map.md)
- [workbench-react](../examples/frameworks/react/workbench/decision-map.md)
- [workbench-ruby](../examples/languages/ruby/workbench/decision-map.md)
- [workbench-rust](../examples/languages/rust/workbench/decision-map.md)
- [workbench-typescript](../examples/languages/typescript/workbench/decision-map.md)
- [workbench-lua](../examples/languages/lua/workbench/decision-map.md)
- [workbench-kotlin](../examples/languages/kotlin/workbench/decision-map.md)
- [workbench-elixir](../examples/languages/elixir/workbench/decision-map.md)
- [workbench-racket](../examples/languages/racket/workbench/decision-map.md)
- [workbench-ocaml](../examples/languages/ocaml/workbench/decision-map.md)
- [workbench-nim](../examples/languages/nim/workbench/decision-map.md)
- [workbench-haskell](../examples/languages/haskell/workbench/decision-map.md)
- [workbench-zig](../examples/languages/zig/workbench/decision-map.md)
