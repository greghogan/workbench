---
status: Accepted
---

# TSK-4: Share Nix and Guix preparation stores and prune superseded assets

## Review summary

Keep prepared development profiles available across Docker cleanup and share their packages across projects. Enable Nix
and Guix independently by selecting either the system daemon or a Workbench-managed Docker store.

| Manager | System preparation                                                                                   | Managed preparation                                        |
| ------- | ---------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| Nix     | Use the host Nix daemon and register the realized profiles as roots.                                 | Mount store data at `/nix`.                                |
| Guix    | Use the host Guix daemon and register the realized profiles, runtimes, and pinned managers as roots. | Mount the store at `/gnu` and daemon state at `/var/guix`. |

Each managed store has its own directory under the configured Workbench cache and one compatible daemon. Routine cache
cleanup preserves live profiles. The Docker engine must be able to bind the cache directory from its host.

Pin the realized environment for each project, profile, and requested architecture. When a project releases one of its
pins, the package manager can reclaim unreachable data while preserving other projects' profiles. Keep the previous
working profile and any active or explicitly retained outputs until their requirements are released. Remove staging
archives after successful import and verification when retained profiles can regenerate them.

Use the existing cache inventory and prune commands to show shared data, eligible assets, active use, and pending
recovery. Track older local images and BuildKit intermediates separately from profile pins. Clear intermediates
independently of prepared images. Published registry images retain their explicit cleanup workflow.

### Store selection

Choose a backend for each manager in the user's Workbench configuration. Both settings default to `"disabled"`.

```toml
[preparation]
nix_store = "disabled"
guix_store = "disabled"
```

- `disabled` leaves that manager's image preparation and store maintenance inactive.
- `system` uses the system daemon.
- `managed` uses a persistent Docker-backed store under the Workbench cache. `WORKBENCH_CACHE_HOME` controls its
  location through the existing cache-root override.

Check the selected store before building a Nix or Guix development image locally. This covers
`workbench development prepare PROFILE --build` and the local build path reached through interactive
`workbench development images` or a local `workbench ci` rehearsal. Pulling or verifying an existing prepared image does
not need a preparation store.

If the manager is disabled, fail with the configuration key and the two ways to enable it. If the selected daemon is
unavailable, fail with its name and the startup command where known. For Guix on systemd, if the unit is installed, show
`sudo systemctl start guix-daemon.service`. Also show how to choose the managed store, such as
`workbench config set --scope global preparation.guix_store managed`. Report the backend and location on local builds.

## Delivery checklist

- [x] Add Nix store reuse, durable profile pins, inventory, and pruning for system and managed stores.
- [x] Add Guix store reuse, durable profile pins, inventory, and pruning for system and managed stores.

## Implementing-agent detail

- Keep each manager's database, roots, and sandbox configuration together. Scope sharing to one user and a compatible
  local Docker engine. For an existing system daemon, release Workbench-owned roots only. The host operator controls
  global system-store collection.
- Revalidate current requirements, active preparations, explicitly retained profiles, and exact ownership just before
  releasing a pin or collecting a Workbench-owned store. Protect pending outputs through publication of their durable
  pins. Preserve the previous working state when a preparation or inventory fails. Publish recovery state before a move
  or removal.
- Retain durable project ownership across temporary checkouts. Identify interrupted builders using their own process and
  engine evidence. Show why an asset is protected and allow inspection of uncertain candidates.
- Keep existing prepared-image recipes and platform checks. Apply the same retention rules in CLI, automatic retention,
  and browser cache actions. Reuse fresh inventory results within one evaluated operation.

## Verification

- Check all three settings for each manager, including selection with the system daemon available and unavailable.
  Verify the managed location with a configured cache root, that disabled mode leaves both backends untouched, and that
  a backend failure preserves working profiles.
- Use two independent projects with overlapping packages. Verify cross-project and cross-architecture reuse, that
  pruning one project's pin preserves the other's closure, and that a concurrent prune preserves pending and explicitly
  retained outputs. Use configured emulation where needed.
- For each manager, prepare an image with a pinned profile from an empty managed store, then verify the image offline.
  Run container, image, builder, and volume cleanup against a disposable Docker engine. Recreate the builder and verify
  profile reuse. Prune the disposable test stores afterward.
- Report separately the shared-store bytes, BuildKit intermediates, and image layers. Exercise recovery of a stopped
  builder and preservation of a live or uncertain one. Verify that host-daemon cleanup only releases Workbench's own
  pins.

## Implementation account

Local image builds select a preparation store from user configuration. System mode probes the host daemon before
assembly. Managed mode uses Docker even if the manager is installed on the host. The CI image publication workflow
explicitly selects managed mode. Pulling or verifying an existing prepared image needs neither backend.

Managed builders bind a store under the Workbench cache. Matching bootstrap closures share its database across projects
and architectures. Profile roots use separate project namespaces, and a manager-wide lock covers changes through image
import. Assembly records the store before creating roots. Inventory can identify a protected preparation after an
interruption, using the architecture-specific lock and child-process evidence when recovering it.

The Builders inventory measures the host store directories separately from Docker's registrations and project totals. It
reports which checkouts and profiles keep shared data live. Maintained tests cover root ownership, interruption, and
preservation of neighboring and architecture-specific pins. BuildKit data can be pruned without removing its builder.
The BuildKit daemon reports its reclaimed bytes alongside a separate filesystem observation. The partial preparation
receipt tracks retirement through garbage collection and recovery. Published generations retain their own roots.

Native qualification reopened disposable Nix and Guix stores after Docker removed their volume registrations. For Nix,
two independent projects shared a managed store and verified their images offline. Removing owned BuildKit data, an
image, and the Docker mount left their profile roots on disk. A subsequent build reopened the store. Native x64 and
emulated ARM64 also shared a manager and store, with separate target pins. Both ran their packaged program offline.

Guix reused its authenticated bootstrap after the Docker mounts were removed and verified that the store and daemon
database survived. Two projects and a replacement built and ran offline from the managed store. For both Nix and Guix,
collection removed the superseded profile and verified staging archives while preserving the current profiles.

Host Guix qualification registered environment, runtime, and manager roots for two owners. Releasing one set preserved
the other closure and the host's existing roots. A disposable Nix daemon exercised the system backend's
`nix develop --profile` registrations. Both projects selected the same closure, and removing one dependency directory
preserved the other project's roots.
