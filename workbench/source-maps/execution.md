# Checks and environments

- `scripts/native-pgo.mts`, `scripts/check-pgo.mts`, `scripts/cmake/WorkbenchOptimization.cmake`: Train and verify explicit compiler-specific PGO and hardened/analyzed native variants using owned outputs and declared toolchains.
- `scripts/executable-hardening.mts`: Inspect native executable protections and reject missing protections or malformed metadata.
- `scripts/profile-case.mts`, `scripts/profile-workbench.mts`: Collect separate unprofiled measurements and Node CPU/heap captures for representative read-only Workbench operations.
- `scripts/check-reproducibility.mts`: Rebuild frozen application source in independent directories, compare bundle and archive bytes, execute rebuilt CLIs, and clean owned temporary source trees.
- `scripts/check-rust-cache.mts`: Prune recognized artifacts inside owned Rust generations under build/session locks and qualify cleanup against real Cargo output and subsequent build reuse.
- `scripts/check-consumers.mts`: Provide the independently invocable integration check and fast regressions for its execution and CI selection.
- `scripts/check-go-starter.mts`: Verify initialization copies the shipped Go implementation.
- `scripts/ci-plan-contract.mts`: validate and type hosted matrix output and define intentional job skips.
- `scripts/coverage-producers.mts`: Match the latest attempt of each CI job with the planned operations and actual check outcomes.
- `scripts/ci-plan.mts`: validates the complete configured hosted matrix and presents its coverage.
- `scripts/ci-status.mts`: requires validation and every selected hosted job to succeed.
- `scripts/cache-ownership.mts`: restores shared cache ownership without following links or failing on removed entries.
- `scripts/split-prepared-inputs.mts`: partitions prepared native inputs into tool and dependency image layers.
- `.github/workflows/checks.yml`: runs four native platform jobs and project-wide prepared Nix/Guix environments.
- `.github/workflows/native-diagnostics.yml`, `scripts/ci-diagnostic-plan.mts`, `scripts/ci-diagnostics.mts`, `scripts/ci-diagnostic-tests.mts`: Run one selected diagnostic group on a native CI target and retain its evidence.
- `.github/actionlint.yaml`: lists verified hosted-runner labels absent from the pinned validator's built-in list.
- `scripts/ci-run.mts`: executes shared native, compatibility, managed-environment, and standalone release phases.
- `scripts/ci-linux`: contains the authenticated Ubuntu bootstrap image and local target/report coordinator.
- `.devcontainer`: adapts the locked Dev Container CLI with private startup scratch directories and cleanup; .devcontainer defines the workspace and its OS prerequisites.
- `scripts/ci-cache.mts`: batches read-only installation and source inspection, then derives hosted retention paths and cache identities.
- `scripts/ci-guix-bootstrap.mts`, `scripts/ci-guix-bootstrap.scm`: retain and import signed pinned Guix runtime closures on disposable hosted runners.
- `scripts/ci-native-prerequisites.mts`: prepares hosted SDK dependencies for native Ruby and PHP runtimes.
- `scripts/ci-cache-metrics.mts`: records cache footprint and elapsed verification-window evidence.
- `.github/workflows/publication.yml`, `.github/workflows/publish-image.yml`, `.github/actions/prepare-image-host/action.yml`: schedule each prepared image independently and isolate registry write authority from image builds.
- `scripts/ci-hosted.mts`: Runs the exact configured targets on a hosted native platform or in its prepared environment.
- `scripts/prepare-image-tools.mts`: Installs the pinned tools for native toolchain and development images.
- `scripts/prepare-development.mts`: Prepares project dependencies and pnpm policy metadata and verifies fresh offline builds.
- `scripts/managed-input-recipes.mts`, `scripts/refresh-managed-inputs.mts`: Derive standalone Nix/Guix source packages and refresh pinned proof metadata.
- `scripts/prepare-managed-development.mts`, `scripts/prepare-host-managed-development.mts`, `scripts/prepare-nix-profiles.mts`: Assemble managed images in an installed manager's host store or a Docker fallback, retaining separate per-root profiles through one dependency graph per builder.
- `scripts/guix-profile-command.mts`: Register persistent host development profiles, replace Guix environment roots transactionally, and release registrations during dependency pruning.
- `scripts/pack-guix-image.mts`, `.devcontainer/guix/image.json`: Validate and apply declarative Guix image layout, keeping pack contents independent of orchestration and cache settings.
- `scripts/container-tools/buildkit-image.txt`: Own pinned, project-scoped Docker builders, persistent BuildKit state, private client configuration, and verified cleanup.
- `scripts/builder-store-gc.mts`: Retain owned private-store roots and collect unreachable Nix/Guix packages after successful container assembly.
- `scripts/prepare-screen-reader.mts`, `scripts/check-screen-reader.mts`, `scripts/screen-reader-assets.json`: Prepare verified platform browsers and Windows NVDA/macOS VoiceOver tools and retain real screen-reader workflow evidence from the disposable demonstration.
- `scripts/check-workflows.mts`: Validates workflow files and project runner configuration without requiring Git metadata.
- `scripts/managed-process.mts`: Own preparation child lifetimes, bounded capture, cancellation, safe shutdown despite uncertain ownership, release only after confirmed drainage, and command discovery.
- `app/src/core/execution/environments/managed/profile-transfer.mts`, `scripts/verify-guix-profile-archive.scm`: Transfer selected profiles with
  target and root metadata, and verify Guix archive signatures before restoring store objects.
- `scripts/restore-store-archive.mts`: Restore and pin transferred profiles in the disposable offline verification store.
- `scripts/managed-files.mts`: Validate source declarations and atomically replace generated metadata after acquisition and generation finish.
- `scripts/verify-managed-preparation.mts`: Rehearses offline Nix and Guix images with host pins or a disposable managed store, including remount and pruning.
- `scripts/prepare-guix-profiles.mts`: Realizes independent Guix channel groups, retains per-root profiles and matching runtimes, and passes only realized store paths to image assembly.
- `browser.nix`, `browser.scm`: Package the pinned browser test engine with managed Linux runtime closures and verify its native platform coverage and pairing with the locked Playwright driver.
- `scripts/native-c-checks.mts`, `scripts/cmake-targets.mts`, `scripts/cmake/WorkbenchCompiler.cmake`: Share native C/C++ check orchestration and standalone compiler policy across both references.
- `scripts/native-coverage.mts`: Canonicalize LLVM source selections and reject reports that silently fall back to instrumented files outside the requested scope.
- `scripts/native-cpu.h`, `scripts/native-cpu-test.c`: Supply copied, independently tested CPU capability predicates.
- `scripts/test-failures.mts`: Keep bounded failed-test assertions in retained gate excerpts.
- `scripts/managed-image-import.mts`: Serialize managed archive imports and remove operation-owned source tags while preserving preexisting tags.
- `.github/workflows/native-platform.yml`, `.github/actions/ci-cache/action.yml`, `.github/actions/prepare-runtime/action.yml`: Restores source-matched portable bundles and verified inputs before native operations, preserving platform-specific cache boundaries.
- `.github/actions/package-native-candidate/action.yml`, `.github/actions/prepare-native-checks/action.yml`: Package the selected native candidate and prepare the verified host inputs shared by full and focused CI.
- `.github/actions/prepare-workbench-source/action.yml`: Build the CI adapter and share the verified source dependency cache across workflows.
- `.github/actions/retain-coverage/action.yml`: Upload compact line evidence and skipped-test reports for the advisory coverage job.
- `scripts/check-linux-service.sh`: Qualifies user and system service installation, restart, and removal with the built
  candidate on disposable Linux runners.
- `scripts/check-macos-system-service.sh`: Qualifies installed launchd activation, per-account browser isolation,
  fresh sign-in after restart, and owned removal on a disposable macOS runner.
- `scripts/check-windows-service.ps1`, `scripts/windows-service-helper.mts`, `scripts/service-native`: Build the
  Windows service adapter and qualify a verified release's system and private service operations on a disposable host.
- `scripts/check-windows-startup.ps1`: Verify automatic Windows service and logon-task startup in a disposable guest.
- `scripts/check-installed-services.mts`, `scripts/service-check-inputs.mts`: Verify extended-check candidate artifacts
  and run the native installation scenarios on disposable hosts.
- `scripts/service-update-fixture.mts`: Produce a successor archive or inject a startup fault while preserving bundle
  integrity for installed-service qualification.
- `scripts/check-windows-startup-vm.mts`, `scripts/windows-startup-bootstrap.ps1`: Run the Windows startup check
  in an offline KVM guest overlay and report authenticated listener startup before discarding guest state.
- `scripts/ci-platform.mts`: Groups configured target phases by operation and profile, rejecting missing or duplicated work.
- `scripts/ci-candidate.mts`, `scripts/ci-release-ready.mts`: Bind each platform package to its tested source revision and successful CI run.
- `.github/workflows/release.yml`, `scripts/publish-release.mts`: Promote the exact tested main candidate and native ZIPs to GitHub Releases and verify published bytes.
- `scripts/release-contract.mts`, `app/src/core/artifacts/github-release.mts`: Validate release proof and share immutable
  GitHub publication between the CLI and hosted workflows.
- `scripts/accessibility-criteria.mts`: Maps automated browser results to partial WCAG criterion evidence without claiming full conformance.
- `docs/tooling.md` lists active toolchain workarounds and their removal tests.
- `scripts/ci-actions.json`: Own immutable workflow component pins shared by generation, maintenance discovery, derived workflow publication and strict workflow checks.
- `scripts/ci-acquire.mts`, `scripts/ci-errors.mts`: Apply acquisition policy and actionable annotations and summaries at hosted CI boundaries without replaying tests.
- `scripts/java-test-reports.mts`: Replace complete Java test report sets with run outcomes and rollback, preserving previous evidence when replacement cannot complete.
- `scripts/java-check.mts`: Run shared frozen Java checks with invocation-owned sibling libraries, per-root formatting, complete test reports, and verified application packaging.
