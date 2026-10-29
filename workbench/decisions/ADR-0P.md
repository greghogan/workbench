---
summary:
  Local selection, managed tool authority, package-derived environments, development tools, and human-led updates.
agent_instruction:
  Prefer configured Workbench runners for builds and checks. Direct tool commands are appropriate within an already
  prepared environment. Change Nix or Guix package versions or environment pins only at a human's explicit request.
---

# ADR-P: Development environments

Native, Nix, and Guix independently determine tool versions; Nix and Guix are managed environments. A workspace runs the
selected environment on the host or in a Dev Container. One local development profile is active; CI selects coverage
separately. Development and CI use the same committed definitions. Missing definitions or failed setup never permit
native fallback.

Select the builder and host or container workspace independently within a development profile. Local development and CI
may use different workspaces while sharing the same environment definitions.

Prefer configured Workbench runners for builds and checks. Direct tool commands are appropriate within an already
prepared environment. Explicit development shells use selected tools and the working checkout. Managed shells retain one
root's environment; changing it requires leaving the shell. Native workspaces may select pins per root. Setup and
dependent checks share a session; never activate an environment in the user's existing shell automatically.

Report actual tools: native versions match native pins, while managed versions come from pinned definitions
independently of native support floors. All environments share application dependency declarations. Never silently
substitute another environment's tools or download a replacement interpreter. Equal upstream versions do not promise
identical recipes or builds.

Native host builds use a compatible OS, system SDK, and distribution libraries. Declare prerequisites for the operations
that use them. Workbench caches verified tools and locked project dependencies, including libraries distributed as part
of those tools or dependencies. Use Dev Containers, Nix, or Guix when a build needs a prepared set of system libraries.

For Nix and Guix, derive release packages and development build inputs from one package definition, adding check,
debugging, interactive, and IDE tools only for development. Release packages retain only application and runtime
requirements. Copied definitions remain project-owned without implicit Workbench updates. Keep development-tool
inventories and shell recipes in the environment guide.

Humans initiate changes to Guix/Nix package versions, channels, flake inputs, and the Nix container image digest. Agents
may prepare and verify requested updates; verification failures do not authorize pin changes.

Rationale: Explicit selection and shared package definitions preserve provenance without duplicating build inputs or
changing the user's shell. Human-led updates keep repairs from silently changing the environment under evaluation.
