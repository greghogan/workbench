---
summary: Configuration authority, personal preferences, environment selection, and local inspection.
---

# ADR-1: Workbench configuration and commands

Shared configuration and storage principles follow workbench:ADR-I; terminal interaction follows workbench:ADR-W.
Projects own their settings and subproject declarations. Workbench's repository settings do not become consuming-project
defaults.

When adopting a language, keep the project's existing commands and files. Let developers select individual checks or a
complete shared suite. Put lint policy in the language's native configuration. Starter instructions describe the files
and commands available in a newly initialized project.

When adding a language to Workbench, register the reference project, pin its tools, and add the corresponding native
download metadata and checks that depend on it in the same commit. The bundle builder prunes unused versions, so
rebuilding any retained commit must leave the download inventory unchanged.

Where an ecosystem supports coverage, measure the ordinary test suite over the same production source scope. Keep
compact reports comparable across runs and let the project set floors from its measured baseline, following
workbench:ADR-B.

Use structured outcomes where code decides how to handle a failure. For operations that change external state, exercise
interruption, retry, and recovery through the project's public entry points.

Keep resource and concurrency preferences personal, with Git-ignored checkout overrides. Optional shell integration
preserves existing customizations.

Local execution uses an explicit command selection, the active Workbench shell, or the ignored checkout selection in
that order. A per-user builder and workspace preference can select a matching project profile. Projects provide shared
defaults, with native host execution as the built-in fallback. Preferences cannot redefine commands, CI coverage, or
generated shared context. Staged checks retain local selection while reading commands and definitions from the proposed
tree.

Provide scoped configuration editing and show effective values with their sources. Each option declares what happens
when omitted. Show literal defaults, inheritance, automatic selection, and requirements in configuration inspection.
Keep automation declarations separate. Help, completion, and local configuration inspection work without project
initialization or network access.

Rationale: Explicit authority and inspectable commands let personal choices vary without changing shared policy or the
work being verified.
