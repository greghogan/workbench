# Continuous integration

Workbench resolves CI coverage from `workbench/config.toml`, registered language roots in `workbench/projects.toml`, and
their commands. `workbench pre-commit` runs the commit gate; `workbench check matrix` prints CI coverage. Use
`--grouped` for hosted jobs or `--targets` for exact roots, tool selections, phases, and commands.

A language root can narrow the architectures for one managed environment. For example,
`ci_managed_architectures.guix = ["x64"]` selects Guix x64 while the root retains its configured native and Nix coverage.
Use `ci_environments` to select which managed environments the root supports.

The reference workflows use GitHub Actions and GHCR. Git hooks work independently of the Git host. Use
`workbench ci setup --remote REMOTE` to generate GitHub Actions or GitLab CI/CD workflows with paired registry defaults,
explicit registry overrides, and destination-specific push checks. See [hosts, adapters, and registries](ci-hosting.md)
for setup, runner requirements, capabilities, and multiple destinations. Release archive publication currently uses the
separate GitHub adapter. The provider-independent policy is defined in [ADR-Y](../workbench/decisions/ADR-0Y.md).

Use `workbench ci` for configured Linux x64 checks, including CI-stage advisories, tool profiles and managed images. Add
`--release` to prepare and verify release artifacts. Native release jobs run the configured verifier on a fresh
extraction of the archive that CI retains. Linux jobs retain tarballs, and macOS and Windows jobs retain ZIP files. A
passing commit gate or prepared image's offline verification does not establish that this complete CI gate passes.

The local `workbench ci --release` rehearsal, the reference workflow and generated workflows schedule configured release
packages on their target platforms. Aliases to one recipe share a packaging run. Distinct recipes and formats retain
their own results. The reference workflow groups packages by project, builder, and target. Nix and Guix CI packages
build inside the matching verified toolchain image selected by `ci.images.nix` or `ci.images.guix`. Nix uses the image's
daemon and store. Guix uses the retained channel runtime for the package's root. The package's pinned definitions supply
any additional release inputs through the disposable build store. Release verification runs independently on the target
runner. Local artifact builds outside CI use `preparation.nix_store` and `preparation.guix_store` from the user's
configuration. Prepared-image offline checks use the inputs already present in the image and its staged dependency
inputs. `workbench ci --plan --json` lists checks and exclusions. Add `--release` to include packages.

Hosted planning resolves each required toolchain image to a registry digest and its native image configuration. Check
and package jobs receive the same identities and verify the actual image before execution. Generated workflows key
their download and tool caches by platform and acquisition inputs so source-only edits can reuse the cache.

Each configured platform packages the shared JavaScript bundles and installs its own npm tarball offline. Linux
packages need no service helper. macOS and Windows packages include the helper built on their respective runners.
The release recipe checks the target, repository, source revision, and checksum before reusing the tested bytes.

On each native platform, the application runs separately from the language jobs. Each language job runs its example
checks and installed-consumer scenarios. Linux language jobs use one verified toolchain image per architecture. A
connected phase prepares the consumer fixtures, and a disconnected phase exercises their builds, tests, and hooks.
macOS and Windows language jobs run on the host and restore or acquire inputs for their own roots. The platform planner
assigns consumer journeys for hosted and local runs. Shared installation and mixed-language scenarios run separately on
each native platform, together with standalone consumer journeys without a language job. The platform result requires
recorded outcomes for applicable installed-service and signed ZIP-import checks.

Run `workbench pre-push` for the separate online checks, including dependency advisories. It uses fresh results and does
not repeat the offline test gate. CI includes these checks automatically; use `workbench ci --release` for the full
Linux rehearsal.

## Focused hosted diagnostics

Use the same loop as when fixing a local test failure. Run the failing test or smallest relevant group while working on
the fix, then run the full suite. When the failure requires a hosted runner, use the same OS, architecture, and
toolchain profile as the failed job.

1. Put the candidate fix on an authorized temporary CI branch. On GitHub, include `[skip ci]` in the message of
   each diagnostic branch tip you push. This suppresses automatic push and pull-request runs for that revision.
2. In Actions, run the repository's focused workflow manually. Select the temporary branch, the failing native target,
   toolchain profile, and the relevant test group. Use browser startup for launch and dashboard loading, or browser
   integration for the full browser suite. Pinned consumer installation runs the launcher and project-pin scenarios.
   Consumer installations also checks the system prefix. Confirm the run shows the pushed commit and expected
   toolchain. Diagnostic artifacts retain the selected inputs, setup and check timings, and the digest of any prepared
   image or native package used by the run. The source dependency cache can be reused after successful setup even when
   the selected check fails.
   Repeat on the same branch as the fix evolves.
3. Apply the verified fix to the intended delivery history with a normal commit message. Run the complete configured
   CI gate on that revision before merging or publishing it.

The focused workflow file must be present on the default branch before GitHub accepts manual dispatch. Repositories
that have yet to install a focused workflow can use the complete gate for hosted verification.
[GitHub manual runs](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) and
[skip instructions](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/skip-workflow-runs).

From the Workbench checkout, the equivalent dispatch for a Windows browser failure on Node 24 is:

```sh
gh workflow run native-diagnostics.yml --ref ci/browser-fix \
  -f target=windows-x64 -f profile=node-24 -f group=browser-startup
```

| Group                      | Selection                                                                                                                                                 | What runs                                                                                                                                                                                                 |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project-setup`            | `project` selects a registered root.                                                                                                                      | The preparation phase used by the full gate.                                                                                                                                                              |
| `macos-check-isolation`    | Select `macos-arm64`.                                                                                                                                     | Requires App Sandbox to read declared inputs, deny omitted inputs in a child process, and run a newly built executable. Ordinary check reports identify when the runner falls back to unscoped execution. |
| `windows-cache-recovery`   | Select `windows-x64`.                                                                                                                                     | Cache contention, recovery, cancellation, and archive extraction checks.                                                                                                                                  |
| `windows-java-replacement` | Select `windows-x64`.                                                                                                                                     | Java output replacement in a deep directory.                                                                                                                                                              |
| `windows-perl-preparation` | Select `windows-x64`.                                                                                                                                     | Cold and warm CPAN preparation followed by loading the compiled JSON::XS extension.                                                                                                                       |
| `windows-ruby-preparation` | Select `windows-x64`.                                                                                                                                     | Builds and checks Ruby native extensions with a deep installation destination.                                                                                                                            |
| `project-checks`           | `project` is a registered language root. Set `check` to an exact configured name to run one check.                                                        | The selected root's CI checks and their prerequisites. Linux uses the configured offline and online partitions.                                                                                           |
| `consumer-language`        | `language` is one bundled starter ID, such as `ruby` or `cpp`.                                                                                            | The installed candidate's consumer scenarios for that language, including real checks and rejection of an introduced test failure.                                                                        |
| `kotlin-android`           | Select `linux-x64` and the development profile.                                                                                                           | Prepare SDK inputs, assemble the debug APK, and run it on a disposable emulator.                                                                                                                          |
| `kotlin-native-cross`      | Select `linux-x64` and the development profile.                                                                                                           | Build the Linux and Windows desktop packages and run the cross-built executables on their native runners.                                                                                                 |
| `installed-services`       | Select the native target.                                                                                                                                 | The service installation and lifecycle suite on a disposable hosted runner.                                                                                                                               |
| `signed-archive-import`    | Select the native target.                                                                                                                                 | Builds and signs a native toolchain archive and verifies offline import into an empty cache. Linux uses the configured verified toolchain image.                                                          |
| `project-archive`          | Set `project` to a registered root and `package` to one of its release profiles, such as `racket-native`, `racket-nix-closure` or `racket-guix-portable`. | Build and verify the archive on the selected host, including Linux targets whose usual checks run in an image.                                                                                            |
| `release-package`          | `project` is a registered root with a native release package in the CI catalog. Set `package` to its exact CI package ID if more than one matches.        | The catalog recipe and verifier for the selected package.                                                                                                                                                 |

Omit `project` to select the repository root (`.`). For example, to run the C example's Linux ARM64 checks with GCC:

```sh
gh workflow run native-diagnostics.yml --ref ci/c-fix \
  -f target=linux-arm64 -f profile=gcc -f group=project-checks -f project=examples/languages/c
```

The consumer and service diagnostics and the Workbench root release can reuse a native package from a Checks run.
Set `candidate_run` to its run ID and `candidate_attempt` for a rerun. Workbench verifies the repository, revision,
native target, and package checksum before using it. Leave the run field empty to build the package on that runner.

### Interpreting a focused rerun

Inspect the runner assignment before spending time investigating source changes. A job with no runner and no
started step has no target evidence. Check the runner pool and workflow permissions, then retry once on the same
revision if capacity returns. If a phase started, use its first diagnostic and the retained log. Rerun only the affected
root, profile and target after fixing the cause. A successful setup does not qualify the archive. The hosted phase
table records the revision, target, runtime and duration of each operation independently.

A Windows opam switch is reusable only at its physical installation path. The hosted cache selects the same checkout
prefix, runner image revision, compiler, repository and lock inputs. Preparation verifies the restored tree before
using it and regenerates a damaged owned installation. Never move the installed switch between workspaces.

## Network acquisition and failures

Transient connection failures, rate limits, and upstream HTTP 5xx responses use up to eight attempts with exponential
backoff and jitter. Declared artifact mirrors are tried before waiting, and `Retry-After` is honored within a bounded
delay. SDK archives and their proofs retry complete private transfers; incomplete bytes never become installed inputs.
Authentication, certificate, checksum, signature, and malformed-content failures remain errors. Cancellation interrupts
waiting and prevents further attempts. Retries share the acquisition deadline; a prolonged outage fails with the
operation, attempt count, endpoint failure, and retained cause rather than reporting an unchecked input as verified.

CI acquisition commands use the same policy for host prerequisites, registry manifests and pulls, the pinned cross
driver, and release metadata and downloads. Commands have no implicit overall deadline; callers may select one, and CI
job limits and cancellation remain effective. HTTP acquisitions retain their scoped request and transfer limits. Retry
events identify attempts, delay, elapsed time, and exhaustion. Release downloads are private until complete; publication
writes are not retried automatically. Compilation and tests are not replayed as network recovery. Hosted adapters put
failure explanations in job annotations and summaries, with full output and operation reports retained for diagnosis.
Pinned third-party actions retain their own transport retry behavior.

## Reference coverage

The reference workflow runs all language and framework examples on Linux x64, Linux ARM64, macOS ARM64, and Windows x64.
Each native platform job includes Workbench's supported Node profiles. Linux also exercises the selected GCC profile;
Clang remains the default and LLVM supplies formatting and analysis in both cases. Examples otherwise use their selected
development release and static minimum API targets. Nix and Guix each run Workbench and every example in prepared
Linux x64 and ARM64 environments on their corresponding native runners.

Two additional native Linux jobs prepare the explicit Rust musl profiles, one on x64 and one on ARM64. They run target
tests and verify each static artifact in offline Ubuntu and Alpine containers. The same
`workbench artifact build rust-linux-ARCH-musl --kind release` command rehearses this check locally on its matching
architecture.

The full Checks workflow checks all configured roots on ordinary pushes, pull requests, and manual runs. Coverage
replaces the ordinary suite only where configured, and reports its difference from the recorded summary. Native release
artifacts are prepared and exercised outside their source checkout. Independent targets continue after a failure.

Native targets with manual `integration` checks (`stages = []`) run those checks after their ordinary CI gate and before
release preparation. Checks already assigned to the CI stage run within that gate, once. Workbench uses the separate
phase to exercise the installed package in consuming projects on each native platform. The phase is independent of release
selection and runs with `workbench ci`; named toolchain profiles and managed environments retain their own
configured checks. Run the suite directly with `workbench check --role integration --path . --environment native`. See
[consumer integration and release preparation](contributing.md#consumer-integration) for scenarios, reports and
candidate verification.

Workbench's `browser` role runs the shipped web interface in the pinned Headless Shell during each configured CI gate.
Native tools provide the platform binary; native Linux preparation also supplies system libraries and fonts. Nix and
Guix provide the engine with their own library closures in their development manifests and prepared images. Local commit
gates retain the HTTP and DOM suites; run the browser workflow explicitly with
`workbench check --path . --role browser`. Browser scenarios isolate project and local-collection state from their
caller. Default runs copy screenshots, diagnostic pages, and result summaries to `coverage/browser/` for CI retention;
fixture projects and tool caches use owned scratch and are removed after their processes drain, including failed runs.
Default local evidence is retained under the native Workbench cache's `browser-evidence` directory. Completed runs,
including failures, follow `logs.check_max_age_days` and `logs.check_max_bytes`; explicit cache keeps protect investigations.
Browser artifacts have their own run manifest and producer lock, separate from text logs. Retention runs after browser
completion and during ordinary automatic maintenance. `workbench cache prune --browser` previews expired evidence; add
`--apply` to delete it, `--all` to use each project's retention policy, or `--json` for a structured plan and result.
Deletion rechecks ownership and policy under a lock. Live or uncertain producers, explicit keeps, unavailable projects,
and the newest eligible run remain protected. Interrupted runs recover only when the producer and registered children
are proven gone. Exported `--output` evidence remains caller-owned. `--keep-fixtures` deliberately preserves fixture
state and prints its location for debugging.

Consumers own their copied workflow and may select fewer platforms or one builder. Native, Nix, and Guix remain separate
tool authorities. Missing definitions or unavailable tools fail; Workbench does not silently choose another builder.

Verify collection adoption and reconciliation in independent consuming repositories, including edited records and
retained originals. Verify executable acquisition and launcher selection separately from source-checkout execution.

## Runtime and compiler profiles

Native pins remain the default. Named tool profiles select alternate versions or compiler families for registered roots:

```toml
[[toolchains.profiles]]
name = "node-22"
paths = ["."]
tools.node = "22.23.3"

[[toolchains.profiles]]
name = "gcc"
paths = ["c", "cpp"]
compiler = "gcc"
platforms = ["linux-x64", "linux-arm64"]

[ci]
operating_systems = ["linux", "macos", "windows"]
toolchains = ["node-22", "gcc"]
environments = ["nix", "guix"]

[ci.architectures]
linux = ["x64", "arm64"]
macos = ["arm64"]
windows = ["x64"]
```

Use the same selection locally:

```sh
workbench tools profiles
workbench tools install --toolchain node-22
workbench shell --path . --toolchain node-22
workbench check --toolchain gcc
```

Profiles select complete roots, with exact tool versions where provided. Compiler families use the root's compiler pin
unless overridden in the profile. A named native development profile may select `toolchain = "node-22"`. Nix and Guix
own their own tool versions and reject native profile overrides. Existing per-root compatibility declarations can still
request focused runtime tests; the reference uses named profiles so selections are also useful in development.

## Host caches or prepared images

The cache summary records scan time and file and directory counts. Partial results identify unreadable or vanished entries.
A measurement failure leaves the operation result intact.

For native timings compare the same target, operation, runner and check set. The cache report records restore time
separately from the elapsed job interval. An exact key hit, a fallback restore and a miss describe different starting
conditions. An unreported restore supplies no evidence. Compare SDK and package preparation separately from the checks.
A job with several roots reports elapsed time per target. Targets can overlap, so their durations do not add up to wall
time. All restored content goes through the same verification as a fresh installation.

Native hosts install and verify declared tools. `[ci.cache.artifacts]` selects `"cache"` or `"download"` for artifact
groups such as `llvm`, `gcc`, `rust`, `node`, `java`, `go`, `cmake`, `ninja`, and `uv`. Downloads remain locally
reusable within a job. LLVM and GCC default to downloading authenticated, filtered binaries; GCC requires Linux with
glibc 2.28 or newer. Rust and costly source builds can be retained. Package download stores are cached; installed
project dependencies are recreated. Explicit Miri checks install their separate nightly only when requested.

Linux CI can select prepared toolchain images independently of local development:

```toml
[ci.images]
native = "native-toolchain"
nix = "nix-toolchain"
guix = "guix-toolchain"
```

Each value names a prepared profile with a `container_config` and an `offline` declaration. Once the artifact catalog
declares OCI recipes, the image must appear there with its declared kind for every Linux architecture CI exercises.
Its prepared roots must cover all the language roots selected for that builder. Qualify and publish toolchain-only
images for each required architecture before selecting them in `ci.images`. CI restores locked inputs for the
operation's selected roots and toolchains separately. The offline and online check partitions reuse that acquisition.
Set `offline.managed_profiles` on a Nix or Guix toolchain image for roots that need the manager to build their
project dependencies. Workbench uses this for its C and C++ examples to match the selected compiler and runtime.
The resulting profiles are available for the lifetime of the CI operation. Other locked downloads are restored
from the root's verified dependency declaration when present.
Guix needs mount namespaces while building managed profiles. The preparation container requests this access separately
from the offline check container. Guix and Nix may fetch missing store items from their configured binary caches during
acquisition. The toolchain images retain reusable build inputs, and development images also retain the locked project
inputs for offline use.
Each CI target has one overall result. Prepared Linux reports also retain the offline and online results with the
checks selected for each phase.

The local workspace can remain `host`. Omit `ci.images.native` to use verified tools and caches directly on Linux.
Local CI uses the Workbench cache for verified tools and downloads, and the configured external build storage for
build outputs and checkouts. Prepared containers can use that storage when their user and group match the host. The
operation reports when it uses private container storage.
The local rehearsal and shared hosted consumer scenarios run on the host. macOS and Windows always use native host
execution. Nix and Guix CI pull prepared toolchain images
from the configured registry. Their host shells remain available for local development. Build, verify, and publish
required images before pushing a change that affects them, using local preparation or the native preparation workflow.

On GitHub Actions, Nix and Guix share the locked dependency archives for each Linux architecture. Changing a managed
input declaration selects a new archive cache. Both architectures share a separate npm metadata cache keyed by the
registry pins. Workbench verifies the restored inputs before mounting them. On a cold run, each job can prepare its
own inputs without waiting for another runner to finish. The caches exclude builder stores and installed dependencies.

The pre-push gate checks registry manifests for every prepared image required by
the outgoing revision's CI checks and release packages, including other Linux architectures. It does not pull layers, build images, or
accept a local-only image as proof of publication. Missing images and registry access failures block the push with the
affected profiles and references. Combined checks perform the same availability check in their online phase. Registry
inspection uses the Docker CLI and its configured credentials, without requiring a running Docker daemon. These checks
use the repository's own declarations and registry locations, including GitLab Container Registry or other OCI
registries; no prepared images are required when that repository declares none.

Preparation uses the checked-in Dev Container recipe. Its builder, architecture, recipe, and locked inputs determine the
tag; the realized image and registry digest identify the exact environment that was verified. Native recipes let the
supported distribution's package manager select current OS packages, including security updates, while language tools
and application dependencies retain their pins and locks. The Ubuntu bootstrap around Guix follows the same OS package
policy; its authenticated Guix channel remains pinned. Ubuntu-based native images and fallback Guix builders retain
their resolved OS package inventory at `/usr/local/share/workbench/os-packages.tsv`. Local native recipe builds refresh
the OS layer while retaining tool and dependency download caches. Existing images remain unchanged until explicitly
rebuilt, qualified, and published; a recipe tag can then identify a new digest. Native check caching includes the OS
package database, so host package changes invalidate prior evidence.

During local preparation, Workbench checks local images, then tries the configured registry. If retrieval fails,
including transport or authorization failures, it reports the cause and builds locally from the same pinned recipe.
Local preparation still needs its base images and dependency inputs available locally or downloadable. Retrieved images
must match the declared inputs and pass fresh offline verification; publication failures remain errors. Native gates
select no emulation. Explicit foreign preparation uses the selected target architecture, verifies fresh source offline
using configured binfmt, and records the verification host and emulation method. This supports ARM64 images on x64 hosts
and x64 images on ARM64 hosts. Emulated evidence does not establish native platform support; complete the configured
native CI matrix before publishing a Workbench release. `development prepare PROFILE --build` explicitly selects a local
recipe build for initial preparation or recipe verification; it bypasses local-image and registry reuse.

## Preparing and retaining project images

The reference's three builder profiles prepare all registered language roots. `offline.inputs` lists files/directories
that define image contents and environment closures; orchestration, verification, and cache handling are separate.
Optional `offline.paths` restricts which roots the profile supports. Recipes retain SDKs and dependency inputs, not
successful project build outputs. The native recipe installs verified tools; managed recipes retain their own builder
stores.

Without an explicit `offline.verify`, Workbench selects the profile's roots independently of CI coverage. In a fresh
checkout with networking disabled and no host caches, it runs the configured `build` and `smoke` checks for each root in
one session so smoke commands can exercise the fresh build.

Run `workbench check --path ROOT --role smoke --list` to see which smoke checks a root provides. Omit `--list` to run
them. A starter can reuse its README examples to verify the program's output. Add missing roles to the language
definition or to `workbench/automation.toml`. An explicit `offline.verify` command replaces the shared verifier and must
still prove fresh offline build and execution.

Package-manifest identities normalize presentation, sort top-level keys and known unordered dependency maps, and omit
ordinary command scripts. Arrays and other nested maps retain their order, including conditional exports and imports.
Installation hooks retain the entire script table because hooks may invoke other scripts. Dependency declarations,
manager settings, platform constraints, and other manifest fields remain significant. Managed dependency metadata uses
the same identity rules, so command-only and formatting changes do not stale its declarations. Other inputs retain
exact-byte identities; arbitrary JSON files may be signed or consumed as bytes.

Workbench's portable Rust profiles use the native toolchain image selected by `ci.images.native`. The image includes
distribution-managed musl development tools. Local and hosted releases install the pinned cross driver in dependency
storage on first use, verify its version and revision, and pass it the immutable image digest and native Rust toolchain. Routine CI does not build a separate musl
image. A consuming project's standalone Rust recipe can still use its project-owned `Dockerfile.musl`, with current OS
packages selected during explicit preparation.

Native preparation installs verified tools, runs each included root's `acquire` role to fetch locked test and analysis
inputs without running those suites, then builds the root to fill its dependency stores. Bundled acquisition commands
use the selected native tools and verified downloads. Optional CI tool variants contribute their compatible SDKs;
projects need no CI matrix to select image roots. Full lint, unit, coverage, and browser suites remain in the configured
CI gate. Advisory queries remain fresh. Managed images acquire dependencies from their package definitions and use the
same offline build and smoke execution qualification. Image recipes remain project-owned, and prepared images remain
optional.

`offline.registry` names a project-owned OCI repository with an explicit registry host and no tag (for example,
`ghcr.io/owner/project` or `registry.example.com:5000/team/project`). Docker handles registry authentication; the
provided GitHub workflow authenticates to GHCR. Architecture and input hash supply the tag:

```sh
workbench artifact build native --kind development --format oci
workbench artifact publish native --kind development --format oci
workbench shell --profile native --workspace devcontainer
```

On a Linux x64 host with an ARM64 F-flag binfmt interpreter enabled, prepare and publish the ARM64 variant with:

```sh
workbench artifact build native --kind development --target linux-arm64 --format oci
workbench artifact publish native --kind development --target linux-arm64 --format oci
```

Use `--target linux-x64` on Linux ARM64 hosts for the reverse direction. The same selection applies to `nix` and `guix`
profiles. Select `--kind toolchain` when CI acquires the project dependencies separately. `artifact verify` accepts the
same profile, kind, target, and format to check an existing output. For transfer before qualification, pair
`--unverified` with `--export DIRECTORY`. Each architecture retains its own receipt and lock, so targets can prepare
concurrently. Shared maintenance and builder-store locks protect retention and shared package-manager state. Enable
binfmt on the Docker host before foreign execution. Its F flag keeps the emulator usable inside container and manager
namespaces; the registration must be restored after a host restart. Emulator dependencies require human review.

User-mode emulation cannot translate every kernel operation. In particular, running Nix itself under a foreign
architecture can fail when it installs its syscall filter, even when the required binary substitutes are available
([upstream issue](https://github.com/NixOS/nix/issues/5258)). The reference Nix and Guix preparation recipes keep the
package manager native and select the target architecture for package builders. System mode uses the host daemon.
Managed mode binds the store from the Workbench cache into Docker. Nix and Guix can prepare concurrently because they
have separate stores. A system Nix daemon must permit the target in `extra-platforms`; Workbench configures
this on its private Docker daemon. Local compilation cost also depends on project package variants: the reference Guix
GCC workaround changes the compiler graph and requires rebuilding its dependent Clang/LLDB packages on a fresh target
store.

Run `workbench development images` to see local preparation, registry availability, full image references, and
diagnostics in one table for the host architecture. Long references wrap to fit the terminal. In a terminal, select
profiles to prepare, then separately select prepared images to publish. Each selection includes Select all and Select
none; Esc stops the interaction. `--architecture` keeps the selected target through inspection and both operations.
Preparation may retrieve an existing registry image instead of building. Already prepared images skip preparation, and
already published images skip publication. Profiles without a configured registry can be prepared locally. Preparation
installs the locked Dev Container CLI when needed.

Use `workbench development images --list` for the status table without prompts, or `--json` for structured status.
`--require` also stays read-only and exits unsuccessfully if any selected image is unavailable in its configured
registry. Redirected output and CI never prompt. The explicit `prepare` and `publish` commands remain available for
automation; interactive preparation and publication require a Linux x64 or ARM64 host.

Pre-push groups unavailable images by missing publication or failed registry checks. The image status table shows
configured profile references; JSON diagnostics retain the exact failed destination references. Publishing an earlier
recipe does not satisfy a new recipe identity after locked inputs change; prepare and publish the current profiles
again. A registry outage does not establish that an image is missing.

Preparation and verification keep receipts in the local Workbench cache without changing the working checkout.
Publication first verifies fresh source builds and execution offline, then pushes the image and pulls its registry
digest to confirm the published identity.

Configured retention can prune owned local cached images, protecting active use and explicitly retained images. It
preserves images when ownership or replacement evidence is uncertain. Deleting published registry images remains
explicit; registry-pruning commands support GHCR versions and configured GitLab prepared-image tags. An old checkout
selects its own configuration hash and can rebuild a missing image locally. These images are internal to the project;
other projects prepare images from their own declarations.

The separate `publication.yml` workflow prepares and publishes native, Nix, and Guix artifact images on GitHub's native
x64 and ARM64 runners. Select `toolchain` for a toolchain-only image or `development` for an offline development image.
Each image builds and passes offline verification in a job with read-only permissions. A separate job authenticates
and qualifies the transferred image, signs in to the registry, publishes, and verifies the published digest. The
workflow can run independently of Checks, which requires the configured images to exist. Local preparation and offline
verification may instead use explicitly selected binfmt emulation in either direction. Go example containers are built and executed
locally without publishing disposable registry packages; the actual development images verify registry push/pull
behavior. Check jobs have read-only registry access and never publish. Workbench release archives use `release.yml`,
which requires successful Checks for the exact source revision. Credentials are supplied at invocation and never
included in preparation inputs or image layers.

## Running checks on trusted hosts

Use `workbench ci --plan` to see the coordinator, check targets, image preparation hosts, transfer methods and
exclusions before opening an SSH connection. Choose a target ID from the plan for `workbench ci --target ID`.
Routed checks use the image profile's configured registry. They reject `--remote` and `--release` during planning.
Publication requires separate authorization.

Add the following tables to your personal Workbench `config.toml` (under `WORKBENCH_CONFIG_HOME` when set).
This example routes Linux jobs from a Mac to two SSH aliases. Use known host keys and noninteractive authentication.
Omit `projects` to use a worker across your projects. To restrict an alias, list absolute canonical checkout paths.

```toml
[workers.hosts.build-x64]
platform = "linux-x64"
operations = ["prepare", "checks", "inspect", "prune"]

[workers.hosts.build-arm]
platform = "linux-arm64"
projects = ["/Users/dev/product"]
operations = ["prepare", "checks", "inspect", "export", "publish"]
registries = ["ghcr.io/example/product"]

[workers.routes.linux-x64]
checks = "build-x64"

[workers.routes.linux-arm64]
checks = "build-arm"
routine = false

[workers.checkouts."/Users/dev/product".linux-arm64]
routine = true
```

Each worker needs the same Workbench revision, a registered project, Git and the prerequisites for its selected checks.
Linux image operations also need a working Linux container engine. Install the pinned executable where the SSH account
can run it. Set the SSH command or an authorized-key wrapper to enter the registered project and execute
`workbench ci worker` with a clean standard output stream. Use a dedicated account on a trusted host. The worker runs
the submitted project's code, including pending changes. Give it only credentials and cache access appropriate to that
code. Keep personal files outside the captured source and add private inputs to Git ignore rules.

On the worker, authorize the project and operations in its own user settings. A server with no authorization refuses
work. Keep the operator's scheduler and the Nix or Guix daemon's offload and trust settings on that host.

```toml
[workers.serve]
projects = ["/srv/product"]
operations = ["prepare", "checks", "inspect", "export", "publish"]
registries = ["ghcr.io/example/product"]
```

Use `linux`, `macos` or `windows` followed by `-x64` or `-arm64`. To declare additional native combinations on a
`[[language_root]]` in `workbench/projects.toml`, set, for example, `worker_platforms = ["windows-arm64"]`. These platforms
do not add hosted jobs. Choose an alias, `local`, `off` or `emulate` separately for `prepare` and `checks`. When a worker
permits both operations, selecting the alias for one also supplies the default for the other. For explicit emulation
use a Linux host with the target's persistent binfmt handler and a compatible prepared container profile. Emulated
results identify the mode and cannot certify native coverage. Set `routine` to false to require an explicit target.
Select `prepare = "off"` to allow only existing images. A matching image on the execution host can run checks
even when its builder is offline. When the hosts differ, Workbench transfers missing content and verifies the image
where it will run. For a shared cache, set `shared_cache` on the alias and under `workers.serve` to the corresponding
absolute directories on the two machines. Independently, `shared_source` maps the source transfer area on both hosts.
Use dedicated, trusted mounts with atomic file publication. The worker verifies content IDs and materializes a private
checkout. Keep these mounts separate from the editable project.

Use `workbench development prepare PROFILE --architecture arm64` to prepare an image on the configured worker. It
stays there. To keep a copy before terminating the machine, use
`workbench development export PROFILE DIRECTORY --worker build-arm --architecture arm64`. To publish directly,
use `workbench development publish PROFILE --worker build-arm --architecture arm64`. The worker needs credentials for
the selected repository. Authorize publication independently on both ends. An ordinary check does neither. Nix and
Guix daemons manage their own package stores and builder transfers.

Workbench compresses source and result blocks with Zstandard level 3 when that reduces their size. The receiver
bounds decompression to the declared block length and verifies the original bytes before caching them. Progress
and space estimates count the original bytes. Guix and Nix use their own transfer formats.

Each request prints an ID. After a disconnect use `workbench ci workers build-x64 --resume ID` to retrieve progress
and reports without repeating execution. Use `--cancel ID` to request cancellation on the execution host. If the
host has been lost, explicitly select another authorized route and run a new request. Retain the source and qualified
inputs until result retrieval has completed.

Use `workbench cache` or the Caches page to inspect authorized hosts. Preview cleanup with `workbench cache prune`.
Use `--local` to avoid SSH, `--worker build-x64` for one host or `--all` to include all authorized projects. Grant
`inspect` to view measurements and `prune` separately to allow cleanup. For an alias restricted by checkout path,
`--all` requires matching checkout registrations on the two hosts. Independent clones have separate registrations.
If Workbench cannot match them, use the project-specific command without `--all`.

#### Preparing a Guix builder

When the worker realizes its own environment, its Guix daemon already checks the local store and configured
substitutes. When a separate coordinator supplies an input closure, prefetch on the builder before copying.
Run the following in the trusted Workbench checkout on the builder, with one exact store path per line in
`inputs` including the dependencies needed by the derivation.

```sh
guix repl scripts/guix-worker-inputs.scm < inputs > missing
```

Use the remaining paths only after the command succeeds. The helper asks the daemon for substitutes for concrete
inputs and leaves missing derivations for transfer. It never runs a build. A warm store needs no substitute query.
Use the worker's authorized substitute servers and verify connectivity before relying on them. An unavailable path
stays on the transfer list. A failed download or verification stops preparation. For ordinary Guix offload, the
daemon checks the store again before sending inputs. A signed coordinator cache can also supply missing paths with
`guix publish --compression=zstd:3` over a private tunnel. Authorize the public key on the builder using the
operator's trust policy. Keep each private key on the signing host.

### Testing one execution host

For a Linux x64 rehearsal, use the same Workbench revision on a trusted worker and set `linux-x64` on both ends.
Run the worker from the authorized checkout. An SSH forced command can use an absolute launcher path. Give its
noninteractive shell a PATH containing Node, Git and the host tools for the chosen checks.

```sh
workbench ci --plan --json
workbench ci --target native:linux:x64:native:examples%2Flanguages%2Fc
```

The target above belongs to Workbench's C example. Substitute an ID from the plan. Run it twice to observe reuse.
Each invocation gets a distinct request ID. Identical inputs keep their content IDs. Evidence records the source tree,
target IDs, platform, execution mode, runtime and the checks reported for each target. The coordinator validates
the returned selection and propagates failures. An interrupted session can retrieve the original job on the same machine.

## Local Linux rehearsal

`workbench ci` or `make ci` runs every configured Linux x64 target by default. It shares target resolution, image
recipes, and execution phases with GitHub. Inspect first or select a subset:

```sh
workbench ci --plan
workbench ci --plan --json
workbench ci --release
workbench ci --path examples/languages/python
workbench ci --target TARGET_ID
workbench ci --build-images --target TARGET_ID
workbench ci --registry-images --remote origin --target TARGET_ID
```

A focused rehearsal keeps the same consumer assignments as the full Linux x64 plan. Selecting the application runs
installation and shared scenarios, including any starters without a dedicated language job. To repeat a specific
language journey, select its native example target. Run without filters to rehearse every configured Linux x64 target.

The rehearsal reuses a locally qualified image when its exact image ID is still in Docker and its qualification matches
the current profile, platform, and image inputs. Otherwise it acquires the published image from the configured registry.
Use `--registry-images` to check what hosted CI will pull, even when a matching local build is available. The rehearsal
uses the `origin` destination when configured, or the sole destination. Use `--remote` to select a different destination.
Use `--build-images` to build and qualify current inputs locally, including for profiles without a registry. Qualification
receipts created before local CI reuse require fresh qualification before they can be reused. Local consumer integration runs on the host.

Qualification records the verifier command and its runtime inputs. A verifier that receives the Workbench runtime
directory also binds the shipped launcher, bundles, and tool definitions. List additional verifier dependencies under
`offline.verify_inputs` in the profile. These inputs can require fresh qualification of an existing image.

The rehearsal captures the working tree and its Git baseline together before selecting jobs or images. Each job has its
own workspace. Eligible native jobs materialize their files from the captured Git tree, share the Git objects read-only,
and keep their own refs and index. Jobs become runnable as their required images become available. Concurrency is bounded by user
and checkout `[execution].max_jobs`, and new jobs wait when available memory is low. Jobs can use the available CPU
budget by default. Set `cpus_per_job` to cap each job, or `max_workers` to cap an individual check. Pending source can be
packaged in the disposable checkout for release and consumer verification. Publication requires its own verification.
Shared acquisition caches use locks. A scoped native vcpkg acquisition can reuse prepared data when its acquisition
inputs, toolchain image, and runtime policy match. Ordinary source edits outside the acquisition scope preserve reuse.
The operation mounts the pinned vcpkg checkout read-only and gives package-manager writes private storage.

The printed report directory retains coverage, release artifacts, and the combined result. `prepared-images.json` lists
each image ID and whether it came from local qualification, the registry, or a fresh build. `results.json` records run
preparation from the start and retains early failures. Each completed operation writes `operation.json` with its check
results, phase timings, log paths, and cleanup outcome. `operations.json` summarizes these reports when the run stops.
Offline and online partitions keep their own results. Supplied coverage runs can write directly to the target report
directory. Recovery receipts are kept under the Workbench state directory, and the scratch payload follows the
configured cache. A later rehearsal can recover interrupted checkouts and their labelled containers, dependency
volumes, and derived images using the Docker daemon that created them. Reports remain available.

Local Linux results do not prove macOS, Windows, ARM64, GitHub permissions, or registry publication. Verify those using
the corresponding native hosted jobs. No Linux container run on macOS or Windows substitutes for a native build.

Windows native CI also runs the `msvc` profile for the C and C++ references. Compiler compatibility targets for `msvc`
use Windows runners. The consuming-project integration suite automatically repeats the C/C++ journeys with `msvc` on
Windows x64, covering initialization, adoption, hooks, failure/recovery, and mixed-language roots. Run that selection
explicitly with `node scripts/check-consumers.mjs --language c --language cpp --compiler msvc`. All selected profiles
share one archive and versioned run report, with separate command logs; a failed profile does not suppress other
independent profiles.

Maintainer-only root checks declare `ci.toolchain = false` in `workbench/automation.toml`. They run under the declared
development pins on every configured OS. Alternate Node profiles prepare source dependencies with the development
Node pin and run the complete behavior suite and browser checks on the selected runtime. The selector applies only
to the CI stage; ordinary commit checks and explicit role checks keep their scope.
Other consumers can select a named tool profile with `ci.toolchain = "PROFILE"`. Unspecified checks run on every
profile.

### Timing and cache evidence

The restore summary separates exact hits, fallback hits and misses. The retained file count, directory count and scan
duration show how much time went into measurement itself. Overlapping roots within a group are measured once. Partial
measurements include the filesystem error code. A reporting failure leaves the qualification result unchanged.
A finished check followed by a failed worker exit, report collection or consumer operation does not qualify a release.
Compare the same operation and runner with like cache states before drawing conclusions about execution time.
