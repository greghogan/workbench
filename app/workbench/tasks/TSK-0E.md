---
status: Accepted
added_at: 2026-11-29T14:47:32.633Z
---

# TSK-E: Set worker limits and prioritize long checks

## Review summary

Let developers and agents tune a named check without changing concurrency for the whole gate. A project can declare a
default worker limit. A checkout-local override lets the same project run with different limits on different machines.
Developers can try a temporary limit and compare the actual check and gate timings before saving it.

Use recent successful runs to start longer ready checks first. An unset limit preserves the tool's usual behavior. A
worker limit caps supported tool parallelism within the available CPU allocation. Independent checks can overlap, and
cooperative tools continue to borrow slots through the jobserver.

## Delivery checklist

- [x] Configure worker limits for named checks.
- [x] Measure fresh check runs with `workbench check --measure`.
- [x] Use timings from successful gates to start longer ready checks first while respecting prerequisites.

## Implementing-agent detail

- Use `max_workers` in check definitions and `execution.check_workers` in checkout-local configuration, keyed by the
  exact configured check name. A temporary limit on a named check takes precedence over the local setting and the
  project default. Show the source of the effective limit in check inspection. Move the TypeScript lint default into its
  check definition. Leave the coverage limit machine-derived.
- Keep actual elapsed time and worker information in check reports. Offer optional process-tree memory sampling for
  fresh runs. Retain a bounded local history of routine durations for ordering. Resolve reuse first, then prioritize
  measured ready work within existing dependency and concurrency constraints. Keep configured order for ties and checks
  without timings. Keep timing trials in their reports and derive scheduling history from ordinary gates.

## Implementation account

Named checks use the admitted worker limit for inspection, execution, and cache identity.

`workbench check --measure` runs the selected checks fresh and reports elapsed time, the available CPU budget, any
worker ceiling, and sampled peak process-tree memory where supported.

The scheduler uses timings from successful routine gates to prioritize ready checks with the longest remaining
dependency paths.

## Verification

Exercise project defaults, local and temporary overrides, and smaller inherited budgets. Check that setup and required
builds still run for a named selection. Confirm that longer ready work starts earlier when measured, ordering respects
prerequisites, reports distinguish fresh checks from reuse, and a full gate can run without manual settings. Vary one
checkout-local limit and confirm that unrelated checks retain their reusable results.
