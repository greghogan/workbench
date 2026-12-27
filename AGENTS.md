<!-- workbench:context:start -->
## workbench

Applies to: Entire repository.

Decision map: [workbench](workbench/decision-map.md).

### Charter

Build a framework for organizing documents useful for agentic software development. Under this framework, collect best
practices into a shareable module which can be referenced from any project. Continuously innovate and refine to match
increasing agent intelligence and capabilities and project diversity and scope.

AI agents accelerate software creation causing human attention to increasingly bottleneck development. Delineate
documents which must be human-written and those requiring mandatory human review from the remainder of the project where
human review is optional at the discretion of the agent.

### Agent instructions

- [workbench:ADR-0](workbench/decisions/ADR-00.md): Record actionable feedback for the responsible project. When asked
  to review feedback, assess the reported need and any proposed solution and record the disposition.

- [workbench:ADR-1](workbench/decisions/ADR-01.md): Humans write charters and approve ADR additions, changes, and
  removals.

- [workbench:ADR-5](workbench/decisions/ADR-05.md): Read the applicable decision maps linked in AGENTS.md, then open the
  ADRs relevant to your task.

- [workbench:ADR-7](workbench/decisions/ADR-07.md): Use the default task-record outline. Obtain human approval of a
  concrete plan before implementing a major feature or materially expanding its approved scope. Use the local task queue
  to record when tracked work starts, pauses, and is verified. Record significant implementation decisions and their
  reasons. Update the owning task records in every retained commit delivering task work.

- [workbench:ADR-8](workbench/decisions/ADR-08.md): Obtain human approval of the experiment protocol before running it.
  Obtain human review of completed experiments, environment records, and their supporting files before commit. Evaluate
  plausible improvements before recommending rejection.

- [workbench:ADR-A](workbench/decisions/ADR-0A.md): Use the project's declared tool and dependency pins; enable broad
  applicable strict checks and do not weaken them to make changes pass.

- [workbench:ADR-B](workbench/decisions/ADR-0B.md): Obtain human approval before increasing advisory timing thresholds,
  lowering coverage floors, expanding exclusions, or reducing required test or coverage scope.

- [workbench:ADR-C](workbench/decisions/ADR-0C.md): Review the pending changeset before commit and the accumulated work
  before task completion, including affected user workflows; fix findings and repeat until no further in-scope changes
  are needed and record applicable review evidence. Keep implementation unpublished until human acceptance and
  publication authorization.

- [workbench:ADR-D](workbench/decisions/ADR-0D.md): Only humans change `compatibility.required` and
  `compatibility.data`; when compatibility is disabled, update project-owned callers without shims. Follow the selected
  data policy or explicit user instructions.

- [workbench:ADR-F](workbench/decisions/ADR-0F.md): Keep affected documentation and diagrams current with changes, using
  visuals where they clarify.

- [workbench:ADR-K](workbench/decisions/ADR-0K.md): Verify acquired dependencies and executables before execution or
  activation; preserve required authentication and keep credentials out of tracked files and logs.

- [workbench:ADR-L](workbench/decisions/ADR-0L.md): Obtain human approval before activating local policy changes;
  acknowledge project/local compatibility only after review, referring conflicts to the human.

- [workbench:ADR-P](workbench/decisions/ADR-0P.md): Prefer configured Workbench runners for builds and checks. Direct
  tool commands are appropriate within an already prepared environment. Change Nix or Guix package versions or
  environment pins only at a human's explicit request.

- [workbench:ADR-U](workbench/decisions/ADR-0U.md): Before reporting a change complete, run Workbench validation and the
  applicable configured checks.

- [workbench:ADR-V](workbench/decisions/ADR-0V.md): Preserve user data and active work; obtain explicit human
  authorization before destructive resets.

## workbench-app

Applies to: `app/` and descendants.

Decision map: [workbench-app](app/workbench/decision-map.md).

### Charter

Record, collection, and development-workflow management for humans and agents. The command-line and web interfaces
provide record review, task approval and acceptance, and management of the planned work queue.

## workbench-c

Applies to: `examples/languages/c/` and descendants.

Decision map: [workbench-c](examples/languages/c/workbench/decision-map.md).

### Charter

# Charter

Example C application.

## workbench-cpp

Applies to: `examples/languages/cpp/` and descendants.

Decision map: [workbench-cpp](examples/languages/cpp/workbench/decision-map.md).

### Charter

# Charter

Example C++ application.

## workbench-go

Applies to: `examples/languages/go/` and descendants.

Decision map: [workbench-go](examples/languages/go/workbench/decision-map.md).

### Charter

# Charter

Example Go application.

## workbench-java

Applies to: `examples/languages/java/` and descendants.

Decision map: [workbench-java](examples/languages/java/workbench/decision-map.md).

### Charter

# Charter

Example Java application.

## workbench-javascript

Applies to: `examples/languages/javascript/` and descendants.

Decision map: [workbench-javascript](examples/languages/javascript/workbench/decision-map.md).

### Charter

# Charter

Example JavaScript application.

## workbench-perl

Applies to: `examples/languages/perl/` and descendants.

Decision map: [workbench-perl](examples/languages/perl/workbench/decision-map.md).

### Charter

# Charter

Example Perl application.

## workbench-php

Applies to: `examples/languages/php/` and descendants.

Decision map: [workbench-php](examples/languages/php/workbench/decision-map.md).

### Charter

# Charter

Example PHP application.

## workbench-python

Applies to: `examples/languages/python/` and descendants.

Decision map: [workbench-python](examples/languages/python/workbench/decision-map.md).

### Charter

# Charter

Example Python application.

## workbench-raku

Applies to: `examples/languages/raku/` and descendants.

Decision map: [workbench-raku](examples/languages/raku/workbench/decision-map.md).

### Charter

# Charter

Example Raku application.

## workbench-react

Applies to: `examples/frameworks/react/` and descendants.

Decision map: [workbench-react](examples/frameworks/react/workbench/decision-map.md).

### Charter

# Charter

Example React application.

## workbench-ruby

Applies to: `examples/languages/ruby/` and descendants.

Decision map: [workbench-ruby](examples/languages/ruby/workbench/decision-map.md).

### Charter

# Charter

Example Ruby application.

## workbench-rust

Applies to: `examples/languages/rust/` and descendants.

Decision map: [workbench-rust](examples/languages/rust/workbench/decision-map.md).

### Charter

# Charter

Example Rust application.

## workbench-typescript

Applies to: `examples/languages/typescript/` and descendants.

Decision map: [workbench-typescript](examples/languages/typescript/workbench/decision-map.md).

### Charter

# Charter

Example TypeScript application.

## workbench-lua

Applies to: `examples/languages/lua/` and descendants.

Decision map: [workbench-lua](examples/languages/lua/workbench/decision-map.md).

### Charter

# Charter

Example Lua application.

## workbench-kotlin

Applies to: `examples/languages/kotlin/` and descendants.

Decision map: [workbench-kotlin](examples/languages/kotlin/workbench/decision-map.md).

### Charter

# Charter

Example Kotlin application.

## workbench-elixir

Applies to: `examples/languages/elixir/` and descendants.

Decision map: [workbench-elixir](examples/languages/elixir/workbench/decision-map.md).

### Charter

# Charter

Example Elixir application.

## workbench-racket

Applies to: `examples/languages/racket/` and descendants.

Decision map: [workbench-racket](examples/languages/racket/workbench/decision-map.md).

### Charter

# Charter

Example Racket application.

## workbench-ocaml

Applies to: `examples/languages/ocaml/` and descendants.

Decision map: [workbench-ocaml](examples/languages/ocaml/workbench/decision-map.md).

### Charter

# Charter

Example OCaml application.

## workbench-nim

Applies to: `examples/languages/nim/` and descendants.

Decision map: [workbench-nim](examples/languages/nim/workbench/decision-map.md).

### Charter

# Charter

Example Nim application.

## workbench-haskell

Applies to: `examples/languages/haskell/` and descendants.

Decision map: [workbench-haskell](examples/languages/haskell/workbench/decision-map.md).

### Charter

# Charter

Example Haskell application.

## workbench-zig

Applies to: `examples/languages/zig/` and descendants.

Decision map: [workbench-zig](examples/languages/zig/workbench/decision-map.md).

### Charter

# Charter

Example Zig application.

## Local collections

Before acting, run `./bin/workbench collection context` from the project root to load local instructions, then
`./bin/workbench collection compatibility check`. Without Workbench, read the agent's configured local collection entry
points and `workbench/.local-collections/AGENTS.md` when present.
<!-- workbench:context:end -->
