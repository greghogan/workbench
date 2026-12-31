---
status: Accepted
---

# TSK-V: Run checks and prepare images on other hosts

## Review summary

A developer on Linux, macOS or Windows can run checks on another machine that matches the target. The worker prepares
the environment, runs the checks and returns the results. A developer can also ask a Linux worker to prepare, verify,
publish or export an image without installing a container engine on the coordinator.

The project declares its supported targets and recipes. Register a worker once in the developer’s Workbench
`config.toml` using an SSH alias and target platform. By default the developer can use that worker across projects.
Limit a worker to selected projects when needed. A checkout override can narrow the user’s choices. A repository cannot
authorize a destination or grant access to a worker.

### Choosing where checks run

On a Linux x64 host, assign the SSH alias `build-arm` to a Linux ARM64 worker. Leave x64 checks local. Select
`build-arm` for ARM64 preparation and checks. Inspect both routes with `workbench ci --plan` and run the ARM64 target
with `workbench ci --target ID`. Both machines run natively. The worker sends back the results and keeps the environment
for the next run.

Select workers by operating system and CPU, independently of hosted runner availability. Support native Linux, macOS and
Windows workers for x64 and ARM64 where the project and toolchain support the target. Prepare Linux images on Linux. Run
matching targets locally by default. A worker assigned to a target handles both preparation and checks unless the
developer selects separate hosts. Choose which targets run routinely and which run only on demand.

A developer can explicitly select local emulation for compatible Linux container checks without an SSH worker. Preparing
an image under emulation does not opt checks into emulation. Label emulated results and keep required native coverage
outstanding.

Show the execution host, preparation host, expected transfers and reasons for exclusions before connecting. Omit
unconfigured foreign targets from routine runs. Reject an explicitly requested target or operation the selected route
cannot perform. Keep hosted job selection independent of personal settings.

### Preparing the environment

Send the captured source over SSH or read the same snapshot from a shared filesystem. Run host checks with the worker's
own tools and package stores. Require an image only when the selected operation uses one. Preparing a toolchain image
for hosted CI leaves the developer's ordinary check environment unchanged.

Return reports and verification evidence automatically. Keep prepared environments where they are used. Transfer missing
image content when preparation and execution happen on different hosts. A shared cache can supply that content directly.
A warm worker reuses matching inputs. A replacement worker can start empty and acquire or rebuild missing inputs within
the developer's policy.

### Publishing and exporting images

An authorized worker can publish a verified Linux toolchain or development image directly to a configured container
registry. Return the published reference, immutable digest and verification evidence. Publication requires separate
authorization and transfers no image to the coordinator.

A developer can also export a verified image from the worker to a directory on the coordinator. Neither operation
requires a container engine on the coordinator. The developer owns the exported files. Importing them leaves the
originals in place.

Report which publications and exports completed before the developer shuts down the worker. An unpublished output kept
only on that machine disappears with its storage. Use the same configuration for temporary and long-lived workers.

### Cache management

Use the Caches page or `workbench cache` to see storage on the coordinator and the project’s authorized workers. Group
results by host and cache type. Show available space, measured usage, reclaimable space, protected items and measurement
time. Count shared storage once. Show saved measurements on page load and refresh the selected hosts on demand.

Use the same selection for inspection and pruning:

- With no selector, include this project on the coordinator and its authorized workers.
- `--all` includes all local checkouts and all configured workers within each worker’s authorized scope.
- `--local` limits the selection to the coordinator. Combine it with `--all` for all local checkouts.
- `--worker build-arm` limits the selection to one authorized SSH alias.

Preview cleanup with `workbench cache prune` or the Caches page. Review one selection grouped by host and confirm it
once. Use the same eligibility rules everywhere, including for unpublished images. Report removals, skipped items and
the change in free space for each host. If a worker is unavailable, finish cleanup on the others and leave no pending
deletion.

## Delivery checklist

- [x] Configure workers once per user with optional project restrictions and checkout overrides.
- [x] Resolve preparation and check routes separately and show where each target will run in the local CI plan.
- [x] Run eligible Linux container checks under explicitly selected local emulation and distinguish their results.
- [x] Route checks from Linux, macOS and Windows to trusted workers and verify the requested platform and capabilities.
- [x] Run checks from transferred or shared snapshots and recover results by request ID.
- [x] Run host checks in worker-local environments and verify offline execution with Nix and Guix.
- [x] Prepare and verify native, Nix and Guix images on the worker.
- [x] Transfer images only to execution hosts that need them or to explicitly requested destinations.
- [x] Publish a qualified image from an explicitly authorized worker and confirm its registry digest.
- [x] Export a verified worker image to a coordinator directory without requiring a local container engine.
- [x] Inspect and prune idle transfer blocks while protecting active work.
- [x] Unify local and remote measurements, selection and pruning in the Caches page and cache CLI.

## Implementing-agent detail

The developer provisions and terminates machines. Resolve preparation and execution from the user's settings. Use the
same SSH alias for both unless the developer chooses separate hosts. An invocation may narrow the configured
permissions.

Use the same user configuration on the serving account to authorize operations and map optional shared storage. Separate
the worker’s runtime checkout from each incoming project. Isolate snapshots and cache ownership by project. Restrict
operations on both ends, including independent grants for publication and pruning. A project restriction on either end
must be satisfied. Keep the remote host’s filesystem paths private to that host.

Resolve routes from the project's targets and profiles. Apply hosted runner labels only when generating hosted jobs.
Show the coordinator, preparation and execution hosts, mode, reuse source, expected transfers and exclusions. Reject
unsupported operations on selected routes before opening SSH or running project code. Use the same scheduling, snapshot
capture and reporting for local and remote checks.

Reuse the image preparation path's emulator detection and target platform selection. Check that the selected environment
can preserve the job's isolation and offline requirements. Explain missing emulator support or a native-only requirement
before execution. Record the actual execution mode in diagnostics and results. Preserve it on reuse so an emulated pass
cannot satisfy native coverage or qualify a release that requires native verification under workbench:ADR-Y.

Verify the SSH host and the worker's pinned Workbench runtime. Check the worker's OS, native CPU, protocol, required
tools, isolation, storage and capacity before transferring large inputs. Detect translated processes on ARM64 hosts so
an x64 process cannot supply native ARM64 evidence. Report bootstrap requirements. Never silently change hosts,
substitute emulation or switch environments.

Capture source once with the local command's existing snapshot semantics. Include the files and Git metadata required
for that operation, including relevant uncommitted inputs. Exclude unrelated files, local configuration and credentials.
For a shared mount, map the snapshot root explicitly on both hosts and verify its identity before use. Give the worker
read-only access to the snapshot for the duration of the job. Fail if the mapping is stale or incomplete.

Verify the snapshot and recipe on the worker. Treat repository code as executable. Keep each request in a private
workspace, respect the worker's own resource scheduler and protect active stores during cleanup. Keep dependency
acquisition separate from isolated offline execution.

Give each request an identity independent of its cache keys. After a disconnect, query that identity before retrying. A
reconnect can retrieve a completed result or resume transfer without launching a second build. If the host was lost,
report an incomplete request and allow fresh execution on an authorized replacement.

Return progress, diagnostics, check results and requested outputs with their snapshot, target and environment.
Distinguish an unreachable worker from one with an empty cache. Require the same evidence for reuse as for local
execution.

For host checks, realize the selected environment where the checks execute. Let Nix and Guix resolve the pinned
development environment, transfer missing store paths and reuse returned outputs through their configured daemons. Keep
builder configuration, trust and mutable store management with the operator. When only the package build is offloaded,
the requesting store still needs the output closure. When execution is remote, leave that closure there.

Look for verified content at the execution host, in shared storage, at the coordinator and in the configured registry
before rebuilding. Transfer missing layers and verification evidence by content identity. Rebuild only when permitted.
Verify imports on each new execution host. Estimate transfer size and peak temporary storage, resume large transfers and
publish receipts atomically. Preserve existing good copies on failure.

Keep preparation, publication and export independently authorized. Bind publication to the requested destination,
repository, tag, target and qualified image. Use registry access scoped to the worker’s destination. Keep signing keys
with the authorized signer and credentials out of project commands. Apply the same signature, replacement and
verification rules as local publication. Confirm the registry digest and required evidence before reporting success. On
reconnect, reconcile the destination with the original request before repeating a push.

Use the existing artifact export format. Resolve the destination on the coordinator and receive only the selected
artifact into private staging. Verify the complete export before making it visible. Preserve existing files on failure.
A filesystem export does not populate the coordinator’s image cache. During import, assemble verified worker blocks once
in importer-owned scratch. Copy externally supplied archives into private scratch before verification and loading.
Release scratch on success or failure.

A returned image must include the matching configuration, layers and references needed to verify and run it with the
worker disconnected. A receipt alone cannot restore the image. If the developer also requests intermediate toolchain
inputs, transfer only independently verifiable artifacts supported by the importer. Report outstanding acquisition
requirements. Leave provisioning, automatic shutdown and migration of mutable stores to the operator.

Coordinate concurrent writes and pruning under each storage owner's locks. Report unavailable workers separately so
cleanup on other machines can finish. Reclaim only job-owned scratch after cancellation or disconnect.

Use one inventory, retention policy and cleanup path for the CLI and browser. Move transfer block inspection and pruning
from `ci workers` into the ordinary cache commands. Keep resume and cancellation under `ci workers`. Use worker-owned
authorization for inspection and pruning separately. Keep `--fresh`, `--json`, interactive confirmation and
noninteractive preview with `--apply` for execution. Show the resolved host list before applying a combined selection.

Include Workbench-owned transfer blocks, build caches, tools and prepared images. Apply existing protections for active
work, retained results, current images and referenced layers consistently on every host. Keep registry deletion
separate. Exclude system package stores, unrelated containers and user exports. Identify shared objects by storage
identity and measure them once. Report unknown sizes separately. Recheck host identity, ownership, leases and selected
objects under the worker’s locks. Skip stale selections and report failures per host. Remeasure affected filesystems and
distinguish removed cache bytes from free space gained.

## Verification

Use a single host registration from two projects. Restrict one project, then verify that a checkout override cannot
widen either host’s permissions. Confirm a plan opens no SSH connection and matches execution. Reject unsupported
operations before dispatch.

Run the same snapshot on native Linux x64 and ARM64 in both directions with emulation disabled. Verify that both reports
identify their respective native targets. Exercise macOS and Windows coordinators and native macOS and Windows workers.
Run an ARM64 Windows check on a native worker with no hosted runner configured. Verify that a wrong OS, a translated
binary or a missing toolchain cannot satisfy a native request. Compare hosted job selection before and after local
configuration.

Run a compatible container check under explicit emulation with no worker configured and again with the preparation
worker offline. Verify the target architecture inside the container and the execution mode in the plan and report. Test
missing emulation support, a native-only job and an unavailable worker. Verify that no route changes silently and that a
cached emulated pass leaves native coverage outstanding.

Verify that on-demand checks run only when selected. Compare transferred and shared snapshots, including uncommitted
changes. Retrieve results by request ID after a disconnect and confirm that execution ran once. Cancel an active request
and verify its workspace is released.

Before acceptance, run the C example to completion with both Nix and Guix on a fresh Linux x64 worker. Exercise each
managed image from the captured source. Prepare the checkout runtime and pinned package inputs during acquisition, then
run all selected checks offline. Require passing reports from both environments. Verifying the image or building a
sample derivation alone cannot satisfy this check.

Run the pinned environment twice, then change one dependency. Check which store paths move and confirm that a remote
host check transfers no container archive. Exercise Nix and Guix with configured builder offload and verify offline
reuse of returned outputs without editing daemon settings.

Compare cold and warm image preparation, a changed pin and a source-only change. Exercise both host caches together,
either alone and a shared cache. Verify that preparing and checking on one worker transfers no image back to the
coordinator. Select a separate execution host and verify it receives only missing content. Confirm a warm check
transfers no cached layers. Check toolchain images with separately acquired dependencies.

Publish from an authorized worker to a test registry without a coordinator engine. Verify the digest and signature. Deny
unauthorized destinations and stale replacements. Disconnect during publication and verify a retry recognizes a
completed push.

Export to the coordinator without a container engine. Interrupt and resume delivery, preserving existing files until
verification succeeds. Disconnect the worker, import the export on a fresh host and run offline checks from the
development image. Repeat with an empty replacement worker and a missing unpublished output.

Compare UI, terminal and JSON previews for a project and for all checkouts across multiple workers. Confirm one combined
selection with shared storage, active jobs and both published and unpublished images. Verify the same defaults and
protections on each host. Confirm a local-only request never contacts a worker and a named worker request leaves local
caches intact. Prune during an active job. Test inspection-only access, changed contents, a dropped connection and a
replacement host using the same alias. Verify other hosts finish, new or busy objects survive, and reconnecting does not
replay a deletion. Check the post-prune measurements.

Test a wrong host, unavailable worker, insufficient space, interrupted transfer, corrupt archive, stale result,
concurrent requests and cancellation. Verify that a check failure reaches the caller, an omitted target cannot satisfy
required coverage, and the coordinator's checkout, keys and existing caches stay intact.

## Implementation account

The personal worker tables in `config.toml` authorize SSH aliases independently of the project's hosted CI jobs. Local
CI resolves the builder and execution host for each target before connecting. It captures one source snapshot, runs
independent hosts concurrently and serializes routes that share a host. Requests bind the source, target, execution mode
and actual Workbench CLI bundle. The coordinator can reconnect by request ID without starting another build.

Checks reuse a qualified image on the execution host before contacting a builder. Preparing and checking on the same
worker leaves the image in its engine. Separate hosts exchange missing content by digest. A shared directory can supply
the same blocks. Each importer verifies its own private copy and qualifies the image locally.

Publication and export require separate permissions. Both ends restrict publication to named repositories. The worker
returns an immutable registry reference or delivers a verified archive to the requested directory. Tests exercised
publication against a simulated registry, interrupted export and preservation of an existing destination.

The cache CLI and Caches page use the same host inventory and cleanup preview. A confirmation applies only to the
reviewed objects on the same host. Protocol tests exercised changed previews, active storage, inspection-only access and
repeated requests. A local worker process returned measurements for builds, tools, builders, images and transfer blocks.

On Linux x64, the native C example passed all eight checks. An ARM64 worker qualified a transferred image and ran the
Zig example twice. The second run reused the image. Cancellation, a mismatched architecture and recovery of a compiler
error after a disconnect were also exercised. Under QEMU, ARM64 Lua reused an existing image with preparation disabled
and Zig prepared its own image. Both examples passed. Their emulated results leave native coverage separate.

Nix and Guix each offloaded a derivation to a separate x64 builder. The coordinator reused the returned outputs offline.
The rehearsal used isolated stores and temporary builder settings.

With a local SSH substitute on Linux x64, separate worker processes reused existing Nix and Guix toolchain images. Each
acquired the C project's dependencies over the Docker bridge, then passed all six checks with networking disabled. The
runs took 15.7 seconds with Nix and 13.8 seconds with Guix.
