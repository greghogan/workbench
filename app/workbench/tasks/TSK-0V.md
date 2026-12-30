---
status: Approved
---

# TSK-V: Run checks and prepare images on other hosts

## Review summary

A developer on Linux, macOS or Windows can use a machine or VM that matches the target. For example, a Mac can direct
Linux x64 and ARM64 jobs to separate VMs and a Windows ARM64 check to a Windows ARM64 worker. A developer can keep a
verified image after shutting down the worker and run compatible checks under emulation where available.

The project declares its supported targets and recipes. Each developer chooses where to run them. Keep SSH aliases,
permissions, storage and routing in the user's settings. A developer can override those defaults for a single checkout
on their own machine. Neither setting travels with the repository.

### Running checks

Select a worker by the target operating system and architecture. Support native checks on Linux, macOS and Windows
workers for x64 and ARM64 where the project and toolchain support that combination. A developer can select a target even
when the project's hosted CI provider has no runner for it. Keep Linux toolchain and development image preparation on
Linux workers.

Choose where to prepare images and where to run local CI checks independently for each target. Run locally by default
when both the operating system and CPU match. Assigning a native worker enables preparation and routine checks there
unless the developer chooses a different route. Without a worker or explicit emulation, omit other platforms from
routine checks.

Allow developers to choose local emulation for compatible Linux container checks, even without an SSH worker. Select
routine or on-demand checks independently of the execution route. Preparing an image under emulation does not opt its
checks into emulation. Show exclusions and their reasons in the plan. If an explicitly requested check cannot run as
selected, report the reason and fail the request. Keep hosted coverage independent of local choices.

### Sharing inputs and retaining results

A worker can receive the captured source over SSH or read the same snapshot from a shared filesystem. Choose cache
storage independently. By default keep verified images on both hosts so a persistent worker can run checks without
another transfer and the developer can retain the result when the worker goes away. Also support keeping images on
either host alone or in a shared cache. Transfer only missing content. Let the developer inspect and prune a reachable
worker's cache.

### Example

On an ARM64 Mac, assign the SSH aliases `build-x64` and `build-arm` to Linux x64 and ARM64 VMs. Use
`workbench ci --plan` to inspect both routes. Select either target with `--target` or run both as part of routine local
CI. Each VM uses its own native tools. The Mac can collect results and retain verified images without running a Linux
container engine. The existing `ci --remote` selects the Git destination for registry settings.

## Delivery checklist

- [x] Resolve preparation and check routes separately and show where each target will run in the local CI plan.
- [ ] Run eligible Linux container checks under explicitly selected local emulation and distinguish their results.
- [ ] Route checks from Linux, macOS and Windows to trusted workers and verify the requested platform and capabilities.
- [ ] Prepare and verify native, Nix and Guix images on the worker, and reuse verified outputs across hosts.
- [x] Run checks from transferred or shared snapshots, retrieve results and support a replacement worker.
- [x] Inspect and prune local, remote and shared caches while protecting active work.

## Implementing-agent detail

Resolve execution in the local CI planner using the project's targets and profiles. Keep the operating system and
architecture independent of hosted runner labels. Apply the runner mapping only when generating hosted jobs. Show the
coordinator, intended execution platform, execution mode, reuse source and exclusions before starting. Planning must not
start a worker or execute project code. Keep scheduling, snapshot capture and reporting common to local and remote runs.

Reuse the image preparation path's emulator detection and target platform selection. Check that the selected environment
can preserve the job's isolation and offline requirements. Explain missing emulator support or a native-only requirement
before execution. Record the actual execution mode in diagnostics and results. Preserve it on reuse so an emulated pass
cannot satisfy native coverage or qualify a release that requires native verification under workbench:ADR-Y.

Start with one explicitly configured SSH destination per target. The user provisions and terminates hosts. An invocation
may narrow the user’s routing policy. Show the resolved alias, expected transfers and retention choices in the plan.

Use the existing platform, profile and CI job definitions. Configure the SSH destination, allowed projects and
operations, retention and local CI participation in user-owned settings. A checkout override can select only an
authorized host. Verify the SSH host and the worker's pinned Workbench runtime. Check the worker's OS, native CPU,
protocol, required tools, isolation, storage and capacity before transferring large inputs. Detect translated processes
on ARM64 hosts so an x64 process cannot supply native ARM64 evidence. Report bootstrap requirements. Never silently
change hosts, substitute emulation or switch environments.

Capture source once with the local command's existing snapshot semantics. Include the files and Git metadata required
for that operation, including relevant uncommitted inputs. Exclude unrelated files, local configuration and credentials.
For a shared mount, map the snapshot root explicitly on both hosts and verify its identity before use. Give the worker
read-only access to the snapshot for the duration of the job. Fail if the mapping is stale or incomplete.

Verify the snapshot and recipe on the worker. Treat repository code as executable. Keep each request in a private
workspace, respect the worker's own resource scheduler and protect active stores during cleanup. Keep dependency
acquisition separate from isolated offline execution.

Look for verified content at the execution host, in shared storage, at the coordinator and in the configured registry
before rebuilding. Transfer missing layers and verification evidence by content identity. Rebuild only when permitted.
Verify imports on each new execution host. Estimate transfer size and peak temporary storage, resume large transfers and
publish receipts atomically. Preserve existing good copies on failure.

Share immutable artifacts through the existing verified import paths. Coordinate concurrent writes and pruning on a
shared filesystem. Count shared objects once. Prune a remote cache through its worker under that host's retention and
locking rules. Report unreachable hosts separately so local cleanup can finish. Reclaim only job-owned scratch after
cancellation or disconnect.

Respect the configured Nix and Guix daemons' offload policies. Reuse package outputs they return to the requesting
store. Identify any inputs that still require acquisition or import on the image assembly host. Use the target worker
for native image verification and checks. Leave builder configuration, trust and mutable store management with the
operator.

A returned image must include the matching configuration, layers and references needed to verify and run it with the
worker disconnected. A receipt alone cannot restore the image. If the project also requests intermediate toolchain
inputs, transfer only independently verifiable artifacts the existing importer supports. Report which inputs must still
be acquired. Leave provisioning, automatic host shutdown and migration of mutable builder stores out of this delivery.

Give each request an identity independent of its cache keys. After a disconnect, query that identity before retrying. A
reconnect can retrieve a completed result or resume transfer without launching a second build. If the host was lost,
report an incomplete request and allow fresh execution on an authorized replacement.

Return live progress, diagnostics, check results and requested outputs with the snapshot, target and environment that
produced them. Require the same evidence for reuse and publication as local work. Remote preparation grants no authority
to sign, push or publish. Report evidence of successful transfer before declaring an ephemeral host disposable.

## Verification

From an ARM64 Mac, dispatch the same snapshot to Linux x64 and ARM64 VMs and verify both reports identify their
respective native targets. Exercise Linux and Windows coordinators and native macOS and Windows workers. Run an ARM64
Windows check on a native worker with no hosted runner configured. Verify that a wrong OS, a translated binary or a
missing toolchain cannot satisfy a native request. Compare hosted job selection before and after local configuration.

Exercise both directions between native Linux x64 and ARM64 with emulation disabled. Compare cold preparation, a warm
repeat, a changed pin and a source-only change. Verify a persistent worker reuses prepared inputs and a fresh worker can
run offline checks from a returned development image. Check toolchain-only images with separately acquired dependencies.
Inspect the result on the coordinator after the worker is gone.

Run a compatible container check under explicit emulation with no worker configured and again with the preparation
worker offline. Verify the target architecture inside the container and the execution mode in the plan and report. Test
missing emulation support, a native-only job and an unavailable worker. Verify that no route changes silently and that a
cached emulated pass leaves native coverage outstanding.

Verify that on-demand checks run only when selected and that local routing leaves hosted coverage intact. Compare
transferred and shared snapshots, including uncommitted changes. Exercise two local caches, either cache alone and a
shared cache. Confirm a warm check transfers no cached layers. Prune during an active check and with the worker
unreachable. Exercise Nix and Guix with configured offload and verify reuse of returned packages without editing daemon
settings.

Test a wrong host, unavailable worker, insufficient space, interrupted transfer, corrupt archive, stale result,
concurrent requests and cancellation. Verify that a check failure reaches the caller, an omitted target cannot satisfy
required coverage, and the coordinator's checkout, keys and existing caches stay intact.

## Implementation account

Local CI resolves each check independently of the hosted runner matrix. Personal routes select an execution host and,
for prepared Linux checks, an image provider. The coordinator and worker derive checks from the project's target
catalog. Each result identifies its request, snapshot, platform, execution mode, Workbench revision, targets and image
inputs. Hosted native coverage remains independent.

The SSH worker authorizes a registered checkout and operations, negotiates missing content and runs each request in a
private checkout. A durable request allows the coordinator to recover logs and reports after a disconnect. Shared mounts
carry verified blocks. The execution host qualifies imported images. Nix and Guix daemons retain control of builder
offload.

The Linux x64 rehearsal prepared the native toolchain image, ran all eight C example checks and retrieved the result by
request ID. Linux x64 was the only available hardware. Native execution on other platforms, explicit emulation, shared
mounts across machines and managed builder offload still require independent qualification.
