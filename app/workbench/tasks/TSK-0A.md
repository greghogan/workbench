---
status: Accepted
---

# TSK-A: Scoped acquisition, builds, and checks

## Review summary

A change in one component can rerun checks and dependency preparation for unrelated components. Let projects declare the
inputs and outputs of acquisition, builds, and checks so each step can run and be reused independently. Use the same
planner and runner for the local CLI, commit hooks, CI, and development artifact verification.

| Step    | Uses                                                       | Produces              |
| ------- | ---------------------------------------------------------- | --------------------- |
| Acquire | Manifests, locks, resolver settings, toolchain, and target | Verified dependencies |
| Build   | Source, build settings, and prepared dependencies          | Build outputs         |
| Check   | Source, fixtures, and any prerequisite outputs             | Verification results  |

Editing source reruns the affected build and checks while reusing dependencies acquired for the same lockfile. Checks
such as formatting can run independently of a build.

Linux builds and ordinary checks use prepared inputs with external networking blocked and private loopback available. On
macOS, source scopes are enforced and networking remains available. Windows uses whole-project execution with networking
available. Live advisories run in a separate connected phase.

Run `workbench prepare` for local acquisition. Use `--staged` to prepare a pending commit. The local gate and commit
hook consume matching prepared inputs and show how to acquire any that are missing. CI acquires inputs before running
the selected checks fresh. A matching development artifact supplies the prepared inputs.

Check plans show the effective scope, and execution reports explain reuse or fallback. Record validation, required
reviews, policy compatibility, and fresh security checks still run independently of reusable code checks.

## Delivery checklist

- [x] Reuse independent native checks with declared inputs and retain evidence for fresh work.
- [x] Enforce declared inputs on Linux and macOS and share offline preparation across CLI, hooks, and CI.
- [x] Reuse verified build products as inputs to dependent scoped checks.
- [x] Integrate scoped checks and preparation across all Workbench runners and examples.

## Implementing-agent detail

### Input contract

- Reuse input groups in project automation for acquisition, builds, and checks. Resolve transitive groups and explicit
  prerequisite outputs. Use literal repository-relative files and directories. Existing `checks.inputs` remains additive
  for checks, including explicitly named ignored files.
- Resolve declarations and their source from the same snapshot. Reject invalid names, unsafe paths, and dependency
  cycles. An uncovered link target or incomplete inventory prevents scoped reuse.
- Include file identity, contents, modes, and presence in the fingerprint. A declared directory covers additions,
  removals, and renames beneath it. Keep global detection of unresolved index entries while limiting untracked-file
  discovery to the selected paths where possible.

### Scoped execution

- Schedule steps through the existing automation roles and their dependencies. Run any installation or linking from
  prepared caches as setup in the consuming workspace.
- Acquire into owned storage from the selected snapshot and verify the locked inputs before publishing the result. Bind
  the result to its recipe, input files, resolver policy, toolchain, and target. Prevent failed or canceled preparation
  from exposing incomplete results. Leave manifests and locks in the source snapshot unchanged.
- Give each consumer its declared prerequisite outputs, such as a prepared dependency store or a packaged application.
  Check presence and identity before reuse. Keep shared outputs read-only and give tools private writable state for
  setup. Missing or expired acquisition results require preparation again.
- Build the fingerprint and the source view from the same captured inventory. Expose declared source read-only,
  including explicitly declared ignored inputs and dependency locks. Supply pinned tools separately. Constrain the
  command and its children to that view, including when they try absolute paths or follow links.
- Use Workbench's existing build, dependency, and temporary directory paths for private writable state. For a required
  checkout-relative output, create its directory in the private workspace and ensure it leaves declared inputs visible
  and read-only. Tests that modify fixtures work on private copies.
- Resolve and fingerprint the committed coverage baseline outside the restricted workspace. Supply the baseline data
  directly and collect the new report through the existing reporting workflow. The captured source and Git index remain
  unchanged.
- Create the restricted view only when a step must execute. Reuse the captured snapshot, source views for identical
  input scopes, and verified toolchains. Include the isolation contract and backend identity in scoped receipts.
- Use mount namespaces on Linux and the signed App Sandbox launcher on macOS. Give each admitted macOS launcher access
  to its own jobserver FIFO. Run Windows checks on the whole project.
- Run Linux builds and ordinary checks with external networking blocked and private loopback available. Require that
  boundary even when source isolation falls back to the whole project. Keep networking available on macOS and Windows.
  Route live checks through their existing connected CI and pre-push gates.
- Use the same restricted view for fresh scoped runs, including `--no-cache` and CI on qualified backends. If source
  isolation is unavailable before launch, report the reason and use whole-project inputs. Fail if required network
  isolation cannot be established. Only verified restricted success can create scoped evidence. Release owned views and
  outputs when canceled.

### Workbench integration

- Declare complete inputs and prerequisite outputs across the application and examples. Use test-owned fixtures for
  application behavior and verify the shipped starters separately. Preserve the required checks, assertions, coverage
  scope, and floors.
- Provide a preparation entry point for working and staged snapshots using the same project and environment selection as
  the gate. Keep toolchain-only images independent of project dependencies. Preserve native, Nix, and Guix pin
  authorities through the shared preparation and execution paths.

### Reuse and reporting

- Bind reusable evidence to the effective input contract, source fingerprint, prerequisite output identities, Workbench
  distribution, tooling, network policy, and effective environment. Retain whole-gate reuse for unscoped checks. Share
  inventory and fingerprint work across groups.
- Reuse verified acquisition and build outputs independently of check results. If a prerequisite output is missing, a
  fresh consumer needs the output restored or rebuilt. Save successful check evidence after the full gate passes with
  stable inputs.
- Show resolved groups and paths in `workbench check --list` and its JSON output. Run reports identify the execution
  backend, fresh runs, reuse, and any fallback. Keep file contents and environment values out of diagnostics.
- Preserve source-stability checks for fresh scans that read beyond the scoped inputs. A source change during those
  scans must prevent reusable success evidence where the existing gate requires a stable whole-project snapshot. Online
  and CI checks run fresh. Keep test-runner filtering independent of the Workbench receipt.
- Record the execution guarantees in the application ADR and align shared artifact and quality gate decisions with
  explicit preparation and separate live checks.

## Verification

- Verify that a source-only edit reuses acquisition, while a lockfile or resolver change invalidates it. A missing
  prepared result reports the matching preparation command.
- Verify that a starter-only edit reruns its language and starter checks and reuses application coverage. An application
  fixture edit reruns application coverage.
- For the same snapshot, target, and stage, verify that local and CI plans resolve the same steps, prerequisite outputs,
  and network policy.
- Verify the full required Linux gate through plain `workbench check`, the hook, and CI. Block external networking for
  child processes and retain private loopback. Verify the connected gates on macOS and Windows, and run live advisories
  separately. Exercise the same dependency handoff from a toolchain-only CI image and a development artifact without
  relying on host caches.
- Compare end-to-end gate time for whole-gate and independent reuse after the same isolated source edit under the same
  allocation. Report which groups ran and which reused results.
- Run real checks in a synthetic multi-root repository. Reuse after an unrelated edit and rerun after a change within
  the selected root, a transitive dependency, or a declared shared fixture. Include a non-source file read directly by a
  test and a mode change in shared setup. Exercise a fallback group beside a reusable group. Remove the generated output
  of a previously successful prerequisite and verify that a fresh dependent still gets that output.
- Prepare and check different working and staged snapshots, including different locks and declarations. Verify that both
  source versions stay unchanged, including when a tool would rewrite a lock. Cover additions, deletions, renames,
  ignored inputs, unsafe links, and incomplete declarations.
- Exercise cancellation, failure, and explicit fresh execution in a gate with mixed fresh and reused groups. Failed,
  canceled, and unstable runs supply no new successes.
- On Linux and macOS, run the CLI and staged hook with representative native toolchains. Verify an omitted required file
  causes a failure under isolation and leaves no scoped receipt. Verify a scoped macOS build can share worker slots
  while neighboring FIFOs remain inaccessible. Cover relative and absolute paths, links, child processes, concurrent
  runs with distinct source views, read-only input, and writable outputs. Exercise fallback when a backend is
  unavailable. Confirm that isolated and full-source runs select the same required tests on the same snapshot, so a
  missing fixture cannot silently reduce the suite.
- Verify that a fresh scoped coverage run uses the committed baseline and writes its new report separately. Include
  creation and atomic replacement of files in an output directory.
- Verify that project-wide validation, review, and compatibility checks still run on reuse. Change an out-of-scope file
  during a fresh project-wide security check and verify that the gate rejects unstable evidence.

## Implementation account

### Resolve and reuse inputs

Acquisition, builds, and checks resolve their declared inputs from one source snapshot. A staged run inventories the Git
tree captured by the hook. Working checks include matching untracked files. Project configuration and explicit inputs
join that scope, as do Workbench runtime files in a self-hosted checkout. Incomplete or uncertain discovery uses the
whole project and retains declared inputs. Acquisition uses the configured dependency store from the start and verifies
the prepared graph. Workbench refreshes generated helpers before capture, so setup can validate the graph without
regenerating files while other checks run. Cold package-manager setup preserves machine-readable query output.

A warm gate prepares dependencies only as needed. Related groups share observations of tools, configuration, and the
committed coverage baseline within a verification phase. Only coverage checks read the baseline. File reads are bounded
and concurrent. On qualified local filesystems, Workbench reuses the digest of a verified tool after rechecking its
identity. A dependent check can read declared build products in the same execution root. If a saved product is missing
or damaged, Workbench rebuilds it. Reports identify the product verified by each run.

Independent checks can overlap within a root and across roots. Commands keep their configured dependencies and serial
boundaries, and active checks share the CPU budget. Run reports distinguish fresh execution, fallback, and reuse.
Credential scanning runs fresh once per selected snapshot. Its separate whole-project fingerprint rejects changes during
the scan without making unrelated changes invalidate other scoped results between invocations.

### Isolated execution and reporting

Linux uses one Bubblewrap launch to enforce both source and network isolation, and keeps network isolation for
whole-project work. With the system service running, the gate obtains admission before entering the sandbox and retains
the host identity needed for authentication. Compatible tools borrow worker slots inside the sandbox. Scoped macOS
checks likewise join their assigned FIFO without exposing other jobs' FIFOs or the service endpoint. Windows runs
whole-project checks with normal networking.

Linux commit checks mount verified staged source and matching tool bundles read-only. Generated inputs that differ are
copied. Overlapping scoped views can share verified copies through read-only mounts. Ruby checks mount the gem
installation for the selected lock and runtime while keeping Bundler's writable metadata private. Frozen installs verify
published RubyGems signatures against the locked archives and declared publishers.

Checks write private outputs outside captured source. Dependency launchers can resolve prepared stores even when the
original checkout is hidden. Coverage compares against the committed baseline and writes its report in the private
workspace. Comparisons derive totals and percentages from retained counts. Checks that need the ordinary project
registry or persistent build outputs use the whole project. The gate retains staged outputs through the last worker and
publishes tool protection for successful results together.

### Integration and verification

Workbench and its examples declare source and setup inputs and use prepared dependencies. Application tests own their Go
implementation fixture. The Go gate verifies that initialization copies the bundled starter, so editing the starter
changes its checks without invalidating application coverage. Documentation checks build the executables they need, even
from an empty build directory.

Native CI verifies package-manager bootstraps and restores locked dependencies before offline checks. Development images
carry those inputs with the toolchain. Verification uses fresh source and runs built programs with networking disabled.
Nix and Guix prepare required system libraries before offline checks. Managed workers receive the selected sources, and
the loopback registry serves npm metadata and verified archives. Separate native consumer integration exercises
acquisition and the offline gate on the host. Local advisory checks run independently of pre-push image availability.

Prepared image profiles identify which roots need package-manager dependencies. Containers with a different user
identity use private source and report locations, preserving host ownership. Setup, commands, and coverage resolve
Workbench paths in that workspace, and reports preserve each phase's checks and result under the target result.

Tests cover transitive groups, overrides, literal and ignored inputs, mode changes, and whole-project fallback. The
staged-hook test exercises differing working and staged inputs, narrow reuse alongside fresh whole-project checks, and
setup for a fresh dependent. A synthetic Go gate reused an independent launcher test while rerunning the credential
scan. Native checks verify macOS source visibility and private coverage output, Windows dependency preparation and
archive paths, and system-service admission for offline checks across user accounts.
