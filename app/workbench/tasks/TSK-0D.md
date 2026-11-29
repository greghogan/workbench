---
status: Accepted
---

# TSK-D: Split the server worker bundle

## Review summary

Reduce browser server memory by shipping a dedicated bundle for workspace, review, and cache workers. Capture the worker
bundle and deferred modules with the listener's runtime generation. Subprocesses continue to use the captured CLI.

## Delivery checklist

- [x] Ship a dedicated worker bundle for workspace refresh.

## Implementation account

The server captures its CLI, workers, and deferred modules from one verified build. Collection actions, the
demonstration, and automatic finalization use that CLI. The dedicated worker sends per-checkout totals to Projects and
loads the detailed inventory only when Caches opens.

In paired Linux runs with separate views of the same repository, the dedicated bundle reduced idle proportional resident
memory by about 18 MiB with one view open and 45 MiB with three. The combined bundles grew by 0.82 MiB. Warm CLI startup
and edited refresh times stayed within measured variation.
