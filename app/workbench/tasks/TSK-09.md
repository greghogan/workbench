---
status: Accepted
---

# TSK-9: Unified artifact profiles, transfer, and publication

## Review summary

Use one repository-owned profile catalog for artifact preparation and delivery. A profile selects exact projects or
subprojects, an environment, and supported target, kind, and format combinations. Build development and release outputs
from the same profile with `workbench artifact build native --kind development --kind release`.

A toolchain artifact carries verified tools and their libraries. CI restores locked project dependencies separately, so
projects can update dependencies without rebuilding the toolchain. A development artifact adds the inputs needed to
build and check a separate checkout offline. A release artifact contains the runnable application, assets, and declared
runtime requirements.

Export files to a directory, deliver OCI images to a configured registry, or publish an official release. An explicitly
unverified export can travel to another host for authentication, staging, and target verification before activation or
publication. A compatible offline host can restore a development artifact or install native toolchains from a Linux
tarball or a macOS or Windows ZIP. For native toolchain archives, verify the archive against a SHA-256 obtained
separately, then verify the extracted files against the embedded installation manifest before activation.

```mermaid
flowchart LR
  Profile[Profile and selected kinds] --> Build[Build artifacts]
  Build --> Verify[Verify on the target]
  Build -. Explicit unverified export .-> Stage[Authenticate and stage on receiving host]
  Stage --> Verify
  Verify --> Use[Export or activate]
  Verify --> Publish[Publish with authorization]
```

The interactive `workbench artifact` command offers to run or manage profiles. Running a profile shows the included
projects, then offers compatible choices based on the profile and earlier selections. Show a choice even when there is
one option. A custom selection starts with the host target and can be saved for reuse.

| Choice      | Typical values                                          | What determines the available choices       |
| ----------- | ------------------------------------------------------- | ------------------------------------------- |
| Kind        | Toolchain, development, release                         | Profile and project recipe                  |
| Target      | Linux x64, Linux ARM64, macOS ARM64, Windows x64        | Kind, supported targets, and available host |
| Format      | Archive, OCI image, Nix or Guix export                  | Kind, target, and packaging support         |
| Destination | Local directory, OCI registry, GitHub or GitLab release | Format and configured publication policy    |

For example, a Linux development OCI image can be delivered to a registry. A Windows release archive can be exported as
a ZIP or attached to a configured hosted release. The `archive` choice resolves to `.tar.gz` on Linux and ZIP on macOS
and Windows.

CI covers distinct build variants by default, shares equivalent source checks, and verifies each packaged format.

### Publication and versioning

Publication is manual by default. A project can independently enable publication on branch pushes or version tags.
`artifact publish` delivers selected verified outputs. `release publish` delivers an official tagged release through the
same publisher and records the artifacts actually published in REL.

Project configuration selects SemVer, a calendar pattern, or sequential integers. Publication validates the chosen tag
and the version’s identity. Alpha, beta, and release-candidate releases remain distinct from stable releases. Stable
sequential releases advance numerically. GitHub uses version order for Latest so a maintenance release can ship without
replacing the latest stable release.

## Delivery checklist

- [x] Separate toolchain preparation from dependencies and deliver the shared artifact catalog, CLI, CI and publisher.
- [x] Verify native toolchain archive imports, including offline ZIP activation on macOS and Windows.

## Implementing-agent detail

### Profiles and CLI

- Put profiles and their workspace defaults in `workbench/profiles.toml`. Each named profile has one tool authority
  (native, Nix, or Guix), exact registered project IDs, and explicit supported combinations of target, kind, and format.
  Targets declare OS, architecture, ABI, CPU baseline, and minimum runtime where applicable. A parent scope yields its
  own product. An explicit project recipe can assemble a combined product.
- Give each product/environment/variant one packaging recipe reusable across formats. The recipe declares relevant
  inputs, literal build and verify argument arrays, an isolated output directory, and supported packaging capabilities.
  Keep package graphs with their builders. Preserve independent compiler/runtime profiles and their `--toolchain NAME`
  selector. Resolve language roots from scope ownership and declared inputs.
- Validate the catalog and recipe references strictly. Preserve comments on edits and resolve policy from the selected
  Git snapshot for hooks and CI. Listing and planning distinguish valid profiles with missing prerequisites from invalid
  declarations. Existing profiles keep their saved target choices. Initial selection offers configured managers.
- `artifact list` shows profiles, available choices, readiness, and whether existing outputs are out of date.
  `artifact add`, `edit`, and `remove` preview changes to the catalog and show affected references. Profile removal
  leaves retained outputs available under the storage policy below.
- `artifact build PROFILE... --kind KIND` accepts repeated `--kind` for `toolchain`, `development`, or `release`.
  `--all` selects all profiles. `--target`, `--format`, and an alternate profiles file support explicit automation.
  `build --plan` inspects without acquiring tools or starting builds. `--json` controls serialization. Scripts with a
  missing selection receive an actionable error. Help, completion, and inspection work without project registration or a
  prepared manager.
- Resolve the full selection before starting. Reject an undeclared or unavailable combination and identify the supported
  host or missing prerequisite when applicable. For execution failures, identify which outputs succeeded, failed, or did
  not start so a retry can reuse completed work.
- `artifact inspect` and `verify` expose realized inputs, requirements, verification, and ownership. `artifact export`,
  `import`, and `publish` use identified outputs. Build can compose export or delivery in the same invocation. Delivery
  failures preserve successful builds. List cached sizes with measurement time and an explicit refresh. Query a registry
  on request and keep confirmed absence distinct from a failed lookup.
- Daily commands such as `development use`, `shell`, and `check` read the shared catalog. Migrate owned callers before
  removing superseded preparation subcommands. The CLI uses the existing TypeScript services and works without a daemon
  or jobserver.

### Identity, formats, and transfer

- Keep recipe, realized bytes, and verification identities separate. Hash resolved content inputs. Toolchain identity
  covers tool pins and requirements for the selected roots and target, OS/ABI, and content-producing definitions.
  Development adds selected dependency inputs. Release adds source, packaging, runtime assumptions, build flags,
  optimization inputs, and relevant version data. Project lockfile tools are dependencies even when used for checks.
  Rebuild project outputs from source.
- Reuse compatible tool layers, dependency downloads, and verified payloads. A native OS refresh can produce different
  bytes from the same logical recipe. Record actual package versions and immutable digests. Destination, scheduling, or
  verifier changes by themselves affect delivery or evidence. Source changes require fresh offline qualification where
  relevant, while dependency payloads remain reusable if their inputs match.
- Resolve `archive` from the target OS even when the builder uses a different OS. Preserve OCI and Apptainer through the
  respective Linux environments and keep archive exports as files. Preserve executable modes, supported links, bundle
  structure, and applicable signing material. Use maintained streaming archive tools with ZIP64 support and
  receiving-platform extraction tests.
- Offer optional Linux SquashFS and macOS DMG only for qualified combinations. Restore through extraction or native
  copying into owned storage. Leave manual mounting and unmounting to existing tools, including direct read-only access
  to a SquashFS image. Windows disk-image formats are deferred.
  [Linux kernel SquashFS documentation](https://docs.kernel.org/filesystems/squashfs.html)
- Use managed Nix and Guix definitions to expose toolchain and project dependency inputs separately. Prove that each can
  be realized without an application build. Export the required store closure and manager inputs using native
  mechanisms. Restore the selected authority and pin profiles durably against garbage collection. Managed store import
  and relocatable application packs have separate restore strategies.
- Put a versioned installation manifest inside each native toolchain archive. Record the target, prerequisites, upstream
  provenance, and the paths, sizes, SHA-256 hashes, modes, and link targets of the other entries. The recipient supplies
  the archive path and a SHA-256 obtained through a trusted channel. Check the complete archive before extraction, then
  verify the extracted entries and compatibility in private staging before activating the toolchain.
- Retain transfer metadata linking exported bytes to their recipe and verification. Stage imports privately and publish
  local ownership atomically. Repeated imports of verified bytes are idempotent.
- Allow explicit export before target verification and mark the output and its transfer metadata as unverified. The
  receiving host authenticates the artifact and stages it privately for qualification. Keep it in staging until
  verification on the target succeeds. Activation and publication require target verification for those bytes.
- Restore native SDKs from verified distributions or supported offline installers where needed. Prove relocation to
  different home, project, and cache paths before advertising it. Record external system prerequisites and allowed
  redistribution. Use a supported offline installer layout for Visual Studio and identify any required administrator
  action. Include the required Workbench release and Node runtime or declare them as prerequisites.
- For explicit foreign Linux execution, require approved binfmt and qualify x64 on ARM64 and ARM64 on x64 where suitable
  hosts are available. Record native, emulated, and cross-built provenance. Promised native support still requires
  native execution evidence. Keep the existing required platform and compatibility matrix.

### CI and publication

- Use the same resolved catalog for preparation, local rehearsal, hosted CI, and required-image checks. Routine CI pulls
  toolchain artifacts or uses allowed verified host tools, then restores locked project dependencies. The
  destination-specific pre-push gate checks required images and reports missing artifacts separately from a failed
  lookup. Keep image preparation and publication explicit.
- Cover each profile's distinct build variants by default. Require a reason for an explicit exclusion and preserve all
  required native and compatibility coverage. Run equivalent source checks once across formats and profiles. Retain
  actual compiler, ABI, optimization, and platform differences. Verify each packaged format separately. Toolchain probes
  check tool and ABI usability. Development verification exercises a clean checkout using the prepared artifact. Release
  verification runs outside the source checkout. The configured CI gate supplies full test and coverage evidence.
- Match reused verification to artifact digest, recipe, relevant source and lock snapshot, target, execution mode,
  verifier inputs, and freshness policy. A changed verifier can requalify retained bytes. A newly tagged version may
  reuse matching CI evidence. Include the version in the recipe when it changes the built bytes.
- Offer Manual, On branch push, and On version tag. Keep both automatic triggers off by default and let a project enable
  them independently for configured branches, tags, and destinations. Each trigger starts a separate publication
  workflow subject to project authorization and evidence requirements. Use committed source and complete local or hosted
  verification as permitted by project policy. Branch snapshots retain artifact manifests and channel history. A version
  tag can reuse matching CI evidence. If the tagged version changes the artifact bytes, verify the resulting artifact
  before publication.
- Keep destinations, triggers, and accepted verification sources in a separate policy section of the profiles file.
  `artifact publish` sends chosen verified outputs to their destinations. `release publish` checks the official version
  tag, including annotated and lightweight tags, uses the same publisher, and records the actual published artifacts in
  REL. Target GitHub and GitLab for hosted software releases. Generic OCI delivery is independent of the Git host.
- Restrict publication credentials to authorized delivery steps after evidence checks. Verify remote bytes, retry
  transient failures, and resume partial delivery without rebuilding. Treat a version with different existing bytes as a
  conflict. Serialize channel updates and retain the publication result so REL creation can retry separately.

### Retention and migration

- Store regenerable artifacts as immutable cache generations with ownership and provenance. Leave OCI data in the
  container engine and managed objects in their authoritative stores. Protect active/shared assets, durable manager
  roots, and explicit filesystem exports. Prune owned superseded generations after verified replacement using the
  configured retention policy and fresh ownership analysis. Registry deletion is a separate explicit operation.
- Reuse disk-space protection and locks across staging, verification, delivery, and pruning. On cancellation or
  interrupted import, clean up owned staging and preserve completed outputs and the previous usable generation. Report
  the affected profile, target, and operation with a useful cause and recovery action.
- Migrate current development/release configuration, product recipes, CI image bindings, and documentation together.
  When migrating recipes for independently runnable language and React examples, register each as a subproject and give
  it ownership of its packaging recipe. Use the supplied charter sentence `Example {language} application.` including
  `Example React application.` Retain required example checks under the new scopes.
- Move CI to prepared toolchain-only bytes after availability is verified. Retain the last usable outputs under the
  applicable data policy and verify any reused identity. Existing development evidence applies to the full development
  contents.
- Review policy changes to workbench:ADR-S, workbench:ADR-Y, and workbench:ADR-X for the unified profile, split CI
  inputs, and separate authorized publication. Review workbench-app:ADR-1 and workbench-app:ADR-2 if inspection requires
  a change to project registration policy. Keep schema and command examples in the guides.

## Verification

- For development OCI images, mount a fresh checkout into the image and run the declared build and offline checks.
  Exercise a runnable output where applicable. For archives and manager exports, restore the artifact on a compatible
  host and repeat the same build and checks with fresh source. Disable networking, start with empty host dependency
  caches, and use a fresh build output location. Include relocated source, home, and cache paths, a native SDK with
  runtime libraries, and restored Nix and Guix profiles pinned against garbage collection.
- Exercise multi-kind builds from one profile, `--toolchain`, single-choice prompts, unsupported combinations,
  independent subprojects, and deterministic planning. Verify portable formats on their supported targets. Qualify
  optional formats before listing them. Transfer an unverified candidate and confirm the receiving host blocks
  activation and publication until it authenticates, stages, and verifies the artifact.
- Show that equivalent source checks run once, distinct variants keep their required coverage, and each format is
  verified. Exercise CI with a qualified toolchain image and separately restored locked dependencies. Run release
  artifacts on the promised targets outside the source checkout.
- Test manual publication and each automatic trigger independently, including when a version tag changes the bytes.
  Check that `artifact publish` delivers verified outputs and `release publish` records the actual artifacts in REL.
  Exercise remote conflicts, retries, interrupted record creation, cancellation, and concurrent import and pruning.

Maintain these contracts with consumer and platform checks. Keep the full configured gates and approval requirements.

## Implementation account

### Profiles, builds, and retention

The catalog defines workspace and packaging recipes together. Example scopes own their recipes and keep their language
check roots. The terminal workflow can save a custom catalog selection and choose artifact kinds at build time. Native,
Nix, and Guix prepare toolchains separately from locked development inputs. The C and C++ runners find release
executables in the project build and run the recipe's verification script.

Artifact listing shows current and outdated outputs, prerequisites, and measured sizes with their timestamps. Image
inspection compares current inputs with the target's last verified recipe. The CLI and service report preparation
progress. A matching local image can be qualified for another checkout without rebuilding it. Explicit registry lookup
distinguishes a missing image from a failed lookup. File inventory shares source and verifier observations across
formats. Follow-up commands select the unique matching artifact, including verified imports. If several equally verified
generations contain different bytes, the caller selects one.

A build batch can export or publish after all its selected builds succeed. A failed delivery or interruption preserves
completed outputs and reports selections that did not start. Retrying an export reuses matching bytes and verification.
Cache retention can retire superseded generations after a verified replacement, while protecting active generations,
exports, and imported verification. Prune previews show shared owners and distinguish reclaimable space from image sizes
that count shared layers.

### CI and release delivery

Local and hosted CI and the pre-push image check resolve targets and recipes from the same catalog. Toolchain
preparation qualifies tools and compilers without installing project dependencies. CI acquires locked dependencies once
per operation and shares them between offline and online phases. Local Nix and Guix builds use the configured store, and
hosted release jobs use matching verified toolchain images. All six Linux toolchain images passed offline qualification
and were published with checked registry digests. The ARM64 images ran through binfmt on Linux x64. Local and hosted
native Go rehearsals covered offline checks and online advisories without changing the lockfile. The Nix and Guix x64
images also ran Go offline with separately prepared dependencies.

The reference workflow, local rehearsal, and generated GitHub and GitLab pipelines share equivalent package work and
verify distinct variants on their configured targets. Exclusions retain their reasons. Linux directory-shaped releases
use tarballs, and macOS and Windows use ZIPs. POSIX archives retain modes and contained links. Single-file packagers
keep their output bytes. CI and local rehearsal verify a fresh extraction. Workbench packages its JavaScript bundles
with the service support for each target as an installable npm tarball and provides ZIPs for macOS and Windows.
Verification runs the extracted executable outside the checkout.

A tagged release reuses qualifying checks and verifies newly built bytes when the tag changes them. A clean source
checkout binds release builds to a revision. Verification authenticates the native target exports against the tagged
source. A single publishing job can assemble generations from multiple profiles or targets. It publishes the exact
portable tarball and native ZIPs for Workbench and records the verified remote downloads in REL. Separate verifier
inputs let updated checks requalify retained bytes.

Branch and explicit image workflows separate preparation from credentialed publication. Branch delivery reuses matching
prepared images and records the source revision, registry digests, and any outputs published before a later failure. The
image publisher authenticates the transfer before registry sign-in. GitLab uses an environment-scoped credential when
the job token cannot reach the destination. The publisher verifies the digest at the registry, reuses identical bytes
under the input-derived tag on retry, and reports a conflict if the tag points elsewhere.

### Transfer and offline use

Exports bind the recipe, inputs, payload digest, and verification. The receiver authenticates the metadata from a
trusted checksum, stages and verifies the payload, and can later publish that exact generation. OCI archives carry one
immutable image without registry tags. Workbench authenticates the archive before loading it, reads the image's Dev
Container settings, and qualifies it offline. A temporary tag protects the prior image until qualification succeeds.

Native archives carry original tool downloads and their authentication evidence. The embedded manifest binds the profile
and platform to those entries. Import checks the complete archive against the trusted digest, then verifies the staged
files and runs the native installer offline at the new location. Development archives can also carry dependency caches
and back a regular development shell. The Java qualification restored a signed JDK and Maven dependencies in a fresh
cache, then ran setup, build, and smoke checks in a separate checkout. A Go qualification installed and ran the pinned
toolchain on Linux, macOS, and Windows. Native CI repeats ZIP import on macOS and Windows.

Managed exports restore realized profiles and their store dependencies without assembling an image. Guix verifies
archive signatures against authorized keys before adding store objects. The built-in verifier uses a pinned bootstrap,
authenticated export, and fresh checkout in a disposable container, then pins the restored profiles and checks them
offline as an unprivileged user. The same exports can back a development shell. Linux x64 rehearsals ran Go from Nix and
Node.js from signed Guix with linked Git worktrees and host-owned output files.

Artifact qualification also built and exported native Go and Java releases, Nix Go closures and portable archives, and
Guix Go portable, relocatable, and Docker packages. The Guix SquashFS package ran Go offline in Apptainer outside the
source checkout and builder stores.
