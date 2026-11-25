---
status: Accepted
---

# TSK-B: Process completed coverage reports during checks

## Review summary

Collect completed Node subprocess coverage reports while tests run. Removing raw reports as they are processed limits
temporary storage while preserving coverage summaries, test results, and diagnostics.

## Delivery checklist

- [x] Process coverage reports during the test run and merge them with bounded scratch space.

## Implementing-agent detail

The collector validates each complete V8 report, attributes its ranges to the measured source, and merges its execution
counts before deleting the raw file. Incomplete writes are retried. A final scan runs after producers exit and reports
corrupt or unreadable files using bounded diagnostics. Owned scratch is removed when the run ends. Other coverage
formats are read at their tool's reporting boundary.

## Verification

Exercise partial writes, corrupt final reports, bursts, per-file coverage attribution, and scratch cleanup. Verify that
the full suite still meets the configured coverage floors when reports are collected during the run.

## Implementation account

Node writes subprocess coverage at shutdown. One directory scan distributes completed files to bounded readers and skips
unchanged partial writes. Individual reads have a size limit, and malformed reports identify the producer and file
without exposing captured contents. The collector adds counts for matching V8 ranges directly and merges differing
layouts before attributing coverage to source. Files are removed as they are processed.

Coverage builds and copied executables embed a reference to the source map retained by the runner. The converter indexes
source paths and caches source lines while preserving detailed coverage. The runner builds measured bundles in the
private check output when available, reusing the check's source view. Coverage includes Workbench subprocesses.
Test-only child processes skip report generation.

Vitest schedules independent CLI and browser scenarios in separate files and uses the configured build cache for direct
runs. Task and commit review tests use ordinary HTTP requests and reconcile after direct fixture mutations.
Initialization and cached-check tests use application entry points for supporting scenarios and the public launcher for
CLI behavior.

Focused tests cover partial writes, corrupt reports, attribution, and scratch cleanup. A separate probe exercised
bursts. The aggregator matches the V8 merger for overlapping layouts and repeated ranges. A failed report write or unmet
floor preserves the existing baseline. The full suite met the configured floors. A Linux close-write probe shortened the
final drain with similar overall time to serial polling. Parallel readers shortened the overall run while keeping
collection portable.
