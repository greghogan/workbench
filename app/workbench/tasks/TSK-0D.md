---
status: Accepted
added_at: 2026-11-28T12:34:37.431Z
---

# TSK-D: Split the server worker bundle

## Review summary

Reduce browser server memory by shipping a dedicated bundle for workspace, review, and cache workers. Capture the worker
bundle and deferred modules with the listener's runtime generation. Subprocesses continue to use the captured CLI.

## Implementation account

The server verifies that its captured CLI, workers, and deferred modules belong to one build. Collection actions, the
demonstration, and automatic finalization use the captured CLI.

The cache worker sends per-checkout totals to the centered Projects overview. The Caches page loads the detailed
inventory on demand.

In paired Linux runs with separate views of the same repository, the dedicated bundle reduced idle proportional resident
memory by about 18 MiB with one view open and 45 MiB with three. The combined CLI and worker bundles grew by 0.82 MiB.
Warm CLI startup and edited refresh times stayed within measured variation.
