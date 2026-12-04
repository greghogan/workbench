---
status: Accepted
depends_on:
  - workbench-app:TSK-3
  - workbench-app:TSK-C
---

# TSK-G: Compare toolchain pins and run exact Workbench revisions

## Review summary

Registered projects can use different Workbench releases. Compare their toolchain pins, then use each project’s exact
Workbench revision in the CLI and browser so updates can happen independently.

This comparison covers native toolchains and Workbench executable pins only. It excludes Nix and Guix environments in
both managed and system modes. Group native toolchains by tool and pinned version, and Workbench by Git revision. Show
which registered projects use each pin and the latest stable upstream release when available. Developers can identify
projects that can align their pins through the existing update workflows.

In the browser, the **Cache** column on the Projects page summarizes storage by checkout. **Caches → Toolchains** shows
version divergence and shared installations across checkouts. Each tool row shows counts of distinct pins and projects,
local installed size, and the latest stable upstream release. Expand a tool to see its pins, project roots, pin sources,
and installed sizes. For Workbench, show the application version, commit ID, and source commit date when available. The
upstream link opens the release page or version listing used for the comparison. Workbench release lookup uses the
repository of each pin on GitHub or GitLab.

List tools alphabetically in the CLI. In the browser, sorting by **Tool** groups them by language family. Sorting by pin
count, project count, or size compares all tools together. List native versions highest first using each tool's version
ordering where available. Use a stable natural sort for other pins. Group Workbench revisions by repository and show the
newest known commit dates first. Use dates already available locally, place undated pins last, and use the full revision
to break ties.

In the CLI, extend `workbench tools` with `--all` to compare registered checkouts and `--tool <name>` to select a tool.
Inside a Workbench project, the default is the current checkout. Outside a Workbench project, the default is the same
registered-project comparison as `--all`. Preserve existing explicit scope selectors and JSON fields.

Show local pins immediately in the browser and refresh missing or stale upstream results in the background. The CLI
comparison also checks upstream automatically when needed, with a bounded wait. Both show the last successful lookup and
keep local pins and cached upstream observations available offline.

![Toolchains grouped by language, with expanded Workbench pins showing versions, commits, dates, and pin sources.](TSK-0G/toolchain-pins.svg)

### Workbench installations and browser service

The npm package installs a thin launcher. The launcher runs the exact repository and commit in a project's `[tool]` pin.
Workbench stores verified revisions in its configurable user cache and shares each copy across that user's projects.
Install a matching signed release on first CLI use when available. A user can also import the archive and its signature
from local media or explicitly build an exact source-only pin. Outside pinned projects, the launcher uses its installed
default. Workbench development can run directly from its source checkout. Collection adoption remains independent.

Service installation, updates, and startup use the selected service release. Keep `workbench executable --selection`
read-only and report whether the selected pin is installed or needs acquisition.

The browser keeps one listener and uses the selected project's pinned revision for its pages, actions, and assets.
Projects sharing a revision can share a worker within the same OS account. If the pin is unavailable or lacks a
compatible worker protocol, the project page shows the required revision and the next step, while Projects and Caches
remain available. For a missing pin, the page directs the developer to install it from the terminal and reload. If the
protocol is incompatible, the page identifies the service or project release that needs updating. A project without an
executable pin uses the service release.

## Delivery checklist

- [x] Record the source commit date in packaged Workbench metadata and add cross-checkout pin summaries to the CLI.
- [x] Report latest stable releases and lookup status through the shared inventory.
- [x] Add the Toolchains view under Caches.
- [x] Install and reuse verified Workbench pins from managed storage and include them in inventory and pruning.
- [x] Run pinned project workers behind the existing browser listener.

## Implementing-agent detail

- Reuse project registration and native requirement discovery. Distinguish current declarations from compatibility
  requirements, previous working versions, and retained results. Keep worktrees with differing pins visible and flag
  unreadable checkouts as incomplete.
- Count a project once per tool and a physical installation once across consumers. Join verified installations by
  provider, platform, and identity. Flag incomplete size estimates and preserve existing prune authority. Show
  Workbench's repository, exact revision, application version, and source commit date when available. Record the commit
  timestamp in the packaged runtime metadata, using the same Git commit as the verified source identity. For a
  self-hosted checkout, read the timestamp from Git. Display available metadata for existing installations and
  uninstalled pins.
- Sort project names alphabetically in both interfaces. Show native versions from highest to lowest using the tool's
  version ordering where available. Use a stable text order for other pins. Group Workbench pins by repository, then
  show revisions by commit date, newest first, when dates are already available locally. Put undated revisions last and
  use the full revision to break ties.
- Reuse release lookups from maintenance providers where available. Use the native tool release sources and share cached
  observations across checkouts. For Workbench, use the pinned repository as the release source. Apply bounded lookups
  to the selected tools, respect offline mode, and show stale, unsupported, or unavailable upstream results. Display
  declared prerelease pins verbatim. Identify and label the stable release as a reference for those pins.
- Match published archives by repository, full commit, OS, and architecture. Use release metadata to locate candidates,
  then reuse detached-signature verification from workbench-app:TSK-C and check the archive's embedded source identity
  and platform. Use the configured publisher for automatic discovery and support explicit local archive import. User or
  administrator settings establish publisher trust. A failed signature or identity check stops acquisition. For an
  explicit source build, use an isolated checkout and verify its full commit before executing. Run build scripts only
  with user authorization for that repository and revision, using the declared toolchain and dependency locks.
- Verify and stage installations before making them visible. Serialize installation for a given identity, keep a receipt
  for provenance and size, and use existing recovery and cleanup rules. Protect the default installation, revisions
  needed by registered projects, and running commands or workers. Existing npm copies remain npm-owned. Record exact
  application selection in workbench-app:ADR-0.
- Keep the listener, authentication, and account isolation from workbench-app:TSK-3. Resolve project pins and start
  pinned code as the signed-in OS user. Use the same routing for private and shared listeners. The account hub serves
  Projects and Caches and connects privately to project workers. It negotiates the supported protocol and verifies the
  running revision before sending project requests. Re-resolve pins on project requests and drain an old worker when no
  project still uses it. Serve assets from the verified revision that rendered the page. If its pin changed, an old page
  must reload before a write can proceed. Record the listener and pinned-worker responsibilities in workbench-app:ADR-5.

## Verification

Exercise divergent pins for more than one tool, including different version formats, a declared pin without an
installation, and a former pin protected by a retained result. Verify named compatibility profiles, exact Workbench Git
pins, and missing checkouts. Use fixture releases to verify stable selection, automatic lookup, cached data on failure
or offline, and matching browser and CLI results. Check the CLI defaults inside and outside a Workbench project and the
explicit `--all` selection. Verify the packaged date against Git, check that rebuilding the same commit preserves it,
and check deterministic ordering for revisions with missing dates.

Exercise launcher dispatch for projects sharing a pin and projects using different pins. Cover signed online
acquisition, local import, offline reuse, explicit source builds, and refusal of incorrect identity, platform, or
signature. Verify that concurrent or interrupted installation leaves one usable copy and that inventory and pruning
protect revisions used by registered projects or active processes.

Exercise private and shared service routing with different revisions, matching assets, a missing pin, and an
incompatible protocol. Change a pin while a review page is open and verify writes from that page request a reload.
Extend the installed service tests on Linux, macOS, and Windows to verify that two OS accounts cannot share workers or
access each other's projects.

## Implementation account

The CLI and browser compare declared native pins across registered checkouts using verified local installation evidence.
Tool-specific inventory measures only matching installations. Workbench packages carry the source commit date in the
runtime manifest alongside the package version. The comparison identifies Workbench by repository and revision and can
also obtain the date from a local source checkout. Both interfaces share cached upstream observations and look up
Workbench releases in the repository supplied by each pin. If upstream metadata is unavailable, the installed version
and its source remain visible.

The Toolchains view opens from Caches and shows local pins and installation estimates before checking upstream. Sorting
by tool groups by language family. Sorting by pin count, project count, or installed size compares all tools together.
Expanded entries link to the registered checkouts using that pin.

The launcher shares verified releases by repository, revision, and host platform. It accepts signed archives from a
trusted publisher and supports explicit builds of exact source pins. Registered checkouts and active commands protect
the installations they use from pruning. Pin updates compare the selected releases' review defaults before changing the
pin. The preview identifies explicit project settings and reports when a previous value is unavailable.

The browser keeps its existing listener and routes requests to workers for the selected release. Projects under one
account share a worker when their pins match. Workers get a bounded shutdown period. Each page loads assets from the
release that rendered it, and stale forms request a reload after a pin change. Native service checks exercise two
accounts on the same pin and verify worker ownership, scoped asset URLs, and separate project access.
