---
status: Approved
---

# TSK-I: Project readiness

## Review summary

After creating, cloning or adopting a project, developers and agents need to know which setup steps remain. Use
`workbench project status` for the current checkout and `--all` for registered checkouts. Provide the same findings and
next steps in JSON. Distinguish actions for the developer from commands an agent can run.

Inspect local registration, executable selection, Git hooks, the charter, collection reviews and Git references, tool
installations, dependency preparation and configured checks. Respect optional features and records-only projects.
Identify missing evidence explicitly. Inspection leaves the checkout and registration alone, uses no network, and never
runs project commands or makes decisions.

Initialization uses the same assessment. When the checkout or its workspace cannot open, show Project status as the
project home. Inspect the selected checkout when the page opens.

![Project status with repair steps for a checkout whose pinned Workbench executable is missing.](TSK-0I/projects.svg)

## Delivery checklist

- [x] Provide the local project assessment and CLI with machine-readable output.
- [x] Use the assessment in initialization, adoption, agent workflows and diagnostics.
- [ ] Show Project status when the workspace cannot open and verify the consumer lifecycle.

## Verification

Exercise new and adopted projects, a fresh clone, missing pins and unavailable checkouts. Compare next steps before and
after registration, local hook activation, collection staging and review. Verify that inspection performs no
installation and that Projects continues to show review counts and cache totals. Verify that the home of a registered
project shows Project status when its checkout is missing, its configuration is invalid, or its executable is
unavailable.

## Implementation account

The CLI and JSON report use local checkout, Git and installation evidence. Missing evidence remains explicit, including
the distinction between a cached dependency generation and a current environment.

Initialization and adoption use the same next steps. Starter guides include native commands so developers can build and
test with the language tools they already have.
