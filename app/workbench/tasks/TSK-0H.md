---
status: Accepted
added_at: 2026-12-05T22:23:37.607Z
---

# TSK-H: Focused native CI diagnostics

## Review summary

Run focused diagnostics on the same hosted environment as the full Checks workflow. Select a branch, one native target
(Linux x64, Linux ARM64, macOS ARM64, or Windows x64), one configured toolchain profile, and one group.

Select the CI checks for a registered project root or narrow them to an exact check name. Exercise the installed
candidate in one language's consuming-project workflow, qualify the native installed services, or verify one configured
native release package. Dedicated groups cover check scheduling, Windows process ownership, Rust tooling tests, browser
startup and integration, pinned and full consumer installation, and signed archive import. Full consumer installation
also initializes and validates each bundled language starter.

The full Checks workflow runs the application separately and groups example checks and installed-consumer scenarios by
language on each native target. Linux language jobs use the same verified toolchain image for their architecture, with
connected preparation and disconnected builds and tests. Shared installation and mixed-language scenarios run once per
target. Local CI uses the same consumer assignments for the targets it rehearses. Service and signed-import
qualification run alongside the hosted jobs where applicable.

The run reports its source revision, target, Node version, selected tests, and failures. Show preparation time
separately from test time. Keep diagnostic results separate from the full Checks gate.

## Implementation account

The workflow resolves runners and toolchains from tracked configuration. Project checks use the configured CI runner and
verified Linux images. Release diagnostics use the selected package's CI catalog recipe and verifier. Consumer and
service diagnostics use the installed-package test suites. Those groups and the Workbench release verifier can reuse a
candidate with a matching source revision, native target, and checksum. Signed archive diagnostics share the full import
qualification. The run retains check results and timings. Successful source dependency setup can be reused after a
failed check.

## Implementing-agent detail

- Resolve the target and toolchain profile from the existing hosted platform configuration. Share native setup and
  candidate verification with the full workflow. For cases exercised in a prepared Linux image, use the matching
  verified image. Prepare only the selected group's inputs.
- Resolve exact check names against the selected root's CI checks. Use the configured network partitions on Linux.
  Reject unsupported selections before native acquisition where possible. Source test groups use explicit files and the
  CI test configuration and must execute at least one test.
- Keep diagnostics in a separate workflow with its own status and concurrency group. Retain bounded logs and a test
  report on failure. Use read-only workflow permissions and keep publication outside this workflow. GitHub manual
  dispatch becomes available once the workflow file exists on the default branch.

## Verification

Verify that a dispatch runs the selected group, root, and profile on the declared native target. Check that failed or
unsupported selections fail with diagnostic evidence and that the full workflow retains its complete gate.
