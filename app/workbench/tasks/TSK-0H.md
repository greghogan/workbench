---
status: Approved
added_at: 2026-12-05T22:23:37.607Z
---

# TSK-H: Focused native CI diagnostics

## Review summary

Add a manual Native diagnostics workflow to rerun a small group of tests on the same hosted environment as the full
Checks workflow. Select a branch, one native target (Linux x64, Linux ARM64, macOS ARM64, or Windows x64), and one test
group. Offer the development pins and configured Node compatibility profiles. Each dispatch runs one target and one
profile.

Match the runner, Node version, checkout settings, and prerequisites used by the full gate for that selection. Start
with groups for check scheduling, Windows process ownership, and Rust release tests. Tests that install Workbench use a
verified candidate built from the selected revision for that target.

The run reports its source revision, target, Node version, selected tests, and failures. Show preparation time
separately from test time. Keep diagnostic results separate from the full Checks gate.

## Implementation account

The manual workflow resolves a single runner and Node profile from the CI catalog. It runs an allowlisted group of tests
through the native toolchain, using the configured prepared image on Linux. Diagnostic artifacts retain the exact
selection, test result, and preparation and test durations.

## Implementing-agent detail

- Resolve the target and Node profile from the existing hosted platform configuration. Share native setup and candidate
  verification with the full workflow. For cases exercised in a prepared Linux image, use the matching verified image.
  Prepare only the selected group's inputs.
- Map group names to explicit test files and supported targets. Reject unknown groups and unsupported target
  combinations before starting native tests. Fail if the run executes zero tests. Use the same test configuration as the
  full run, with repository-wide coverage disabled.
- Keep diagnostics in a separate workflow with its own status and concurrency group. Retain bounded logs and a test
  report on failure. Use read-only workflow permissions and keep publication outside this workflow. GitHub manual
  dispatch becomes available once the workflow file exists on the default branch.

## Verification

Check target, profile, and group selection locally, including unsupported combinations and empty selections. Run a
selected group on each configured hosted target and confirm that each dispatch runs only its selected target, profile,
and tests. Exercise a named Node compatibility profile and confirm the reported version matches the configured pin.
Check that a failing test produces a failed diagnostic run with its report and that the full workflow still plans its
complete gate.
