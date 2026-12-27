import { generatedOutput, generatedSource } from "../runtime/generated-file.ts";
import { publicationTemporaryGlob } from "../runtime/file-publication.mts";

export const toolingAdditionalSources = [
  "eslint.config.mts",
  "vitest.config.mts",
  "app/test/fixtures/ci-docker.mts",
  "app/test/fixtures/clock.mts",
  "app/test/fixtures/ci-workbench.mts",
  "app/test/fixtures/release-gh.mts",
] as const;

/** CI runs these authored, erasable TypeScript modules with its selected Node runtime. */
export const nativeSources: ReadonlySet<string> = new Set([
  "scripts/check-native-archive.mts",
  "scripts/ci-cache.mts",
  "scripts/ci-cache-metrics.mts",
  "scripts/ci-diagnostic-command.mts",
  "scripts/ci-diagnostic-tests.mts",
  "scripts/ci-diagnostic-groups.mts",
  "scripts/ci-acquire.mts",
  "scripts/ci-errors.mts",
  "app/src/core/toolchains/acquisition/image-acquisition.mts",
  "app/src/core/toolchains/acquisition/network-retry.mts",
  "app/src/core/toolchains/acquisition/network-command.mts",
  "scripts/ci-candidate.mts",
  "scripts/ci-candidate-source.mts",
  "scripts/bundle-cache.mts",
  "app/src/core/distribution/bundle-inputs.mts",
  "app/src/core/distribution/bundle-layout.mts",
  "app/src/core/distribution/bundle-receipt.mts",
  "scripts/ci-hosted.mts",
  "scripts/ci-native-prerequisites.mts",
  "scripts/ci-plan-contract.mts",
  "scripts/reference-languages.mts",
  "scripts/ci-plan.mts",
  "scripts/ci-platform.mts",
  "scripts/ci-release-ready.mts",
  "scripts/ci-status.mts",
  "app/src/core/artifacts/github-release.mts",
  "scripts/release-contract.mts",
  "scripts/publish-release.mts",
  "app/src/core/toolchains/acquisition/metadata-http.mts",
  "app/src/core/toolchains/release-versions.mts",
]);
/** These modules are consumed inside bundles and need no standalone JavaScript file. */
export const bundledOnlySources: ReadonlySet<string> = new Set([
  "scripts/standalone-count-release.mts",
  "app/src/core/toolchains/nimble-inputs.mts",
  "app/src/core/toolchains/cabal-plan.mts",
  "app/src/core/toolchains/hackage-lock.mts",
  "app/src/core/verification/document-fixtures.mts",
  "app/src/core/execution/checks/check-network.mts",
  "app/src/core/execution/ci/support/ci-image.mts",
  "app/src/core/diagnostics/diagnostic-records.mts",
  "app/src/core/runtime/windows-process-launch.mts",
]);
/** These probes deliberately execute on interpreters too old to load TypeScript. */
export const bootstrapProbeSources: ReadonlySet<string> = new Set([
  "scripts/bootstrap-environment.mts",
  "scripts/check-bootstrap.mts",
  "scripts/check-node-runtime.mts",
]);
/** Entry points copied runners may import from a pinned distribution. */
export const consumerHelpers = {
  "scripts/verify-release-executable.mts": ["verifyReleaseExecutable"],
  "scripts/cpu-budget.mts": ["cpuBudget"],
  "scripts/check-helpers.mts": ["emitCheckDetail", "ciCoverageOutput", "withEngineeringRun", "processFailure"],
  "scripts/java-check.mts": ["runJavaCheck", "runJavaCheckCommand", "decodeJavaRuntime", "javaRuntimeArguments"],
} as const;

/** Setup builds these check helpers before use. Installed projects receive the compiled files. */
const preparedRuntimeSources = [
  "scripts/check-pgo.mts",
  "scripts/java-check.mts",
  "scripts/java-coverage.mts",
  "scripts/java-sources.mts",
  "scripts/java-test-reports.mts",
  "scripts/native-pgo.mts",
  "scripts/optimization-artifact.mts",
];

/** Standalone helpers required by fresh Git installations before development setup. */
export const bootstrapSources: ReadonlySet<string> = new Set([
  ".githooks/push-destination.mts",
  "scripts/setup-development.mts",
  "scripts/script-entry.mts",
  "scripts/check-security-results.mts",
  "scripts/builder-store-gc.mts",
  "app/src/core/storage/cache-generation.mts",
  "scripts/cache-ownership.mts",
  "scripts/bootstrap-environment.mts",
  "scripts/check-bootstrap.mts",
  // Coverage collection starts before a scoped check can see the generated tools.
  "scripts/check-coverage-summary.mts",
  "app/src/core/execution/checks/check-detail-data.mts",
  "app/src/core/execution/checks/coverage-contract.mts",
  "scripts/check-node-runtime.mts",
  "scripts/check-python.mts",
  "scripts/check-rust.mts",
  "scripts/rust-doctests.mts",
  "app/src/core/execution/ci/support/ci-contract.mts",
  "app/src/core/execution/ci/support/ci-execution.mts",
  "scripts/ci-guix-bootstrap.mts",
  "app/src/core/execution/ci/support/ci-image-contract.mts",
  "app/src/core/execution/ci/support/ci-image-transfer.mts",
  "app/src/core/execution/ci/support/ci-layout.mts",
  "app/src/core/execution/ci/support/ci-lifecycle.mts",
  "scripts/ci-linux/job.mts",
  "scripts/ci-linux/run.mts",
  "app/src/core/configuration/language-labels.mts",
  "app/src/core/execution/ci/support/ci-operations.mts",
  "app/src/core/execution/ci/support/ci-reports.mts",
  "app/src/core/execution/ci/support/ci-results.mts",
  "app/src/core/execution/ci/support/ci-browser-timings.mts",
  "scripts/ci-run.mts",
  "app/src/core/execution/ci/support/ci-worker-request.mts",
  "app/src/core/execution/ci/support/ci-worker-results.mts",
  "scripts/clean.mts",
  "app/src/core/toolchains/compiler-catalog.mts",
  "app/src/core/execution/checks/coverage-summary.mts",
  "app/src/core/execution/checks/cpu-budget.mts",
  "app/src/core/toolchains/dependency-identity.mts",
  "app/src/core/diagnostics/diagnostic-contract.mts",
  "app/src/core/runtime/directory-publication.mts",
  "app/src/core/diagnostics/check-entry.mts",
  "app/src/core/diagnostics/diagnostic-errors.mts",
  "app/src/core/diagnostics/diagnostic-text.mts",
  "app/src/core/diagnostics/diagnostic-writer.mts",
  "app/src/core/diagnostics/diagnostics.mts",
  "scripts/elf.mts",
  "app/src/core/artifacts/engineering-run.mts",
  "app/src/core/artifacts/image-tool-progress.mts",
  "scripts/executable-hardening.mts",
  "app/src/core/runtime/file-publication.mts",
  "scripts/guix-profile-command.mts",
  ...Object.keys(consumerHelpers).filter((source) => !preparedRuntimeSources.includes(source)),
  "app/src/core/execution/environments/managed/npm-registry.mts",
  "app/src/core/execution/environments/managed/managed-check-inputs.mts",
  "app/src/core/toolchains/cpan-lock.mts",
  "app/src/core/toolchains/lua-lock.mts",
  "app/src/core/toolchains/maven/maven-lock.mts",
  "app/src/core/toolchains/raku-lock.mts",
  "app/src/core/toolchains/racket-lock.mts",
  "app/src/core/execution/environments/managed/managed-contract.mts",
  "app/src/core/execution/environments/managed/guix-manager-cache.mts",
  "scripts/managed-files.mts",
  "scripts/managed-image-import.mts",
  "scripts/managed-input-recipes.mts",
  "scripts/managed-inputs.mts",
  "scripts/managed-process.mts",
  "app/src/core/execution/environments/managed/profile-transfer.mts",
  "app/src/core/execution/environments/managed/managed-source-contract.mts",
  "app/src/core/execution/environments/managed/managed-system.mts",
  "scripts/native-c-checks.mts",
  "scripts/native-coverage.mts",
  "scripts/cmake-targets.mts",
  "app/src/core/toolchains/native/msys-sdk.mts",
  "app/src/core/toolchains/native/linux-sdk.mts",
  "app/src/core/toolchains/native/native-host-requirements.mts",
  "app/src/core/runtime/owned-child.mts",
  "app/src/core/runtime/windows-process.mts",
  "app/src/core/runtime/owned-scratch.mts",
  "scripts/pack-guix-image.mts",
  "scripts/package-managed.mts",
  "scripts/package-output.mts",
  "app/src/core/toolchains/pnpm-lock.mts",
  "scripts/prepare-development.mts",
  "scripts/prepare-image-tools.mts",
  "scripts/prepare-guix-profiles.mts",
  "scripts/prepare-host-managed-development.mts",
  "scripts/managed-builder.mts",
  "scripts/prepare-managed-release.mts",
  "scripts/prepare-managed-development.mts",
  "scripts/prepare-nix-profiles.mts",
  "app/src/core/runtime/process-outcome.mts",
  "scripts/python-checks.mts",
  "scripts/release-rust.mts",
  "scripts/restore-store-archive.mts",
  "scripts/ruby-coverage.mts",
  "app/src/core/configuration/runtime-parsers.mts",
  "scripts/split-prepared-inputs.mts",
  "scripts/workbench-release-archive.mts",
  "app/src/core/runtime/values.mts",
  "scripts/verify-managed.mts",
  "scripts/verify-word-count-release.mts",
  "app/src/core/runtime/windows-arguments.mts",
  "app/src/core/runtime/windows-utf8-console.mts",
  "bin/checkout.cts",
  "bin/bundle-runtime.cts",
]);

export const maintainerSources: ReadonlySet<string> = new Set([
  "scripts/workflow-coverage.mts",
  "app/src/core/distribution/bundle-artifacts.mts",
  "app/src/core/distribution/node-runtimes.mts",
  "app/src/core/execution/checks/work-admission.mts",
  "app/src/core/execution/ci/support/ci-actions.mts",
  "app/src/core/execution/snapshots/source-snapshot.mts",
  "app/src/core/distribution/tooling-artifacts.mts",
  "app/src/core/execution/snapshots/source-checkout.mts",
  ...toolingAdditionalSources,
  ...nativeSources,
  ...bundledOnlySources,
  ...bootstrapProbeSources,
  ...[
    "accessibility-criteria",
    "authored-tooling",
    "build-bundle",
    "build-diagram-assets",
    "build-tooling",
    "bundle-build",
    "bundle-licenses",
    "bundle-options",
    "check-bundle",
    "check-consumers",
    "security-lint",
    "check-fuzz",
    "check-mutations",
    "check-reproducibility",
    "check-security-results",
    "compare-artifacts",
    "document-properties",
    "profile-case",
    "property-case",
    "profile-model",
    "profile-measurement",
    "rebuild-workbench",
    "profile-workbench",
    "check-harnesses",
    "check-release",
    "check-screen-reader",
    "check-rust-cache",
    "check-web-browser",
    "check-workflows",
    "ci-diagnostics",
    "coverage-processing",
    "coverage-worker",
    "coverage-workers",
    "evaluate-skills",
    "jsx-rendering-lint",
    "link-dependencies",
    "node-coverage-reports",
    "package-workbench",
    "prepare-screen-reader",
    "runtime-dependencies",
    "managed-attestations",
    "refresh-managed-inputs",
    "setup-development",
    "skill-evaluation-cases",
    "skill-evaluation-interface",
    "skill-evaluation-policy",
    "skill-evaluation-rebase",
    "test-coverage",
    "test-failures",
    "verify-managed-preparation",
  ].map((name) => `scripts/${name}.mts`),
]);
const bundledSources = new Set<string>([
  "bin/checkout.cts",
  "scripts/inspect-tool-zip.mts",
  "app/src/core/toolchains/native/native-host-requirements.mts",
  "examples/languages/nim/scripts/release-verify.mts",
  "examples/languages/ocaml/scripts/release-verify.mts",
  "examples/languages/zig/scripts/release-verify.mts",
  "examples/languages/haskell/scripts/release-verify.mts",
  "examples/languages/nim/scripts/managed-release.mts",
  "examples/languages/haskell/scripts/managed-release.mts",
  "examples/languages/haskell/scripts/managed-inputs.mts",
  "app/src/core/execution/environments/managed/guix-manager-cache.mts",
  "app/src/core/toolchains/cpan-lock.mts",
  "app/src/core/toolchains/lua-lock.mts",
  "app/src/core/toolchains/maven/maven-lock.mts",
  "app/src/core/toolchains/raku-lock.mts",
  ".githooks/push-destination.mts",
  "scripts/ci-diagnostics.mts",
  "scripts/release-rust.mts",
  "scripts/check-coverage-summary.mts",
  "scripts/workflow-coverage.mts",
  "scripts/check-language-tooling.mts",
  "scripts/check-web-browser.mts",
  "scripts/workbench-release-archive.mts",
  "scripts/evaluate-skills.mts",
  "scripts/verify-word-count-release.mts",
  "scripts/verify-managed-preparation.mts",
  "scripts/builder-store-gc.mts",
  "scripts/java-sources.mts",
  "scripts/java-coverage.mts",
  "app/src/core/execution/ci/support/ci-browser-timings.mts",
  "app/src/core/execution/ci/support/ci-results.mts",
  "app/src/core/execution/ci/support/ci-worker-results.mts",
  // Sent as a standalone program into managed shells; no checkout-relative imports may remain.
  "scripts/cache-ownership.mts",
  "scripts/check-security-results.mts",
  "examples/languages/c/scripts/release-verify.mts",
  "examples/languages/cpp/scripts/release-verify.mts",
  "examples/languages/go/scripts/release-verify.mts",
  "examples/languages/go/scripts/docker-mount.mts",
  "examples/languages/rust/scripts/release-verify.mts",
  "app/src/core/runtime/owned-scratch.mts",
  "app/src/core/runtime/windows-process.mts",
  "scripts/node-coverage-reports.mts",
  "scripts/native-pgo.mts",
  "scripts/check-pgo.mts",
  "app/src/core/artifacts/engineering-run.mts",
  "scripts/optimization-artifact.mts",
  "scripts/document-properties.mts",
  "scripts/java-check.mts",
  "scripts/java-test-reports.mts",
  "scripts/property-case.mts",
  "scripts/check-reproducibility.mts",
  "scripts/check-fuzz.mts",
  "scripts/check-mutations.mts",
  "scripts/profile-case.mts",
  "scripts/profile-workbench.mts",
  "scripts/rebuild-workbench.mts",
  "app/src/core/configuration/runtime-parsers.mts",
  "scripts/managed-image-import.mts",
  "scripts/managed-attestations.mts",
  "scripts/maintenance/audit-history.mts",
  "scripts/maintenance/edits.mts",
  "scripts/maintenance/language-lock.mts",
  "scripts/maintenance/maven-consumer.mts",
  "scripts/maintenance/operation.mts",
  "scripts/runtime-dependencies.mts",
  "app/src/core/execution/snapshots/source-snapshot.mts",
  "scripts/prepare-screen-reader.mts",
  "scripts/check-screen-reader.mts",
  "scripts/check-rust-cache.mts",
  "scripts/vitest-build-cache.mts",
  ...toolingAdditionalSources.filter((path) => path.startsWith("app/test/fixtures/")),
]);

/** Shipment is independent of the bootstrap files retained in Git. */
export const shippedSources: ReadonlySet<string> = new Set(
  [...bootstrapSources, ...preparedRuntimeSources].filter((source) => !maintainerSources.has(source)),
);

const transferredTooling = new Set(["scripts/workflow-coverage.mts"]);

interface ArtifactIdentity {
  source: string;
  category: "runtime" | "consumer" | "maintainer";
  tracked: boolean;
  shipped: boolean;
  selfContained: boolean;
}
export type ToolingArtifact = ArtifactIdentity &
  ({ emission: "none"; output: null } | { emission: "transform" | "bundle"; output: string });

/** Authoritative role, output, and emission policy for authored tooling. */
export function toolingArtifact(source: string): ToolingArtifact {
  const consumer = source.startsWith("examples/") || source.startsWith("languages/");
  const shipped =
    consumer ||
    shippedSources.has(source) ||
    (!source.startsWith("scripts/") && !source.startsWith("app/src/") && !maintainerSources.has(source));
  const identity: ArtifactIdentity = {
    source,
    category: consumer ? "consumer" : shipped ? "runtime" : "maintainer",
    tracked: bootstrapSources.has(source) || consumer,
    shipped,
    selfContained: (shipped && !consumer) || transferredTooling.has(source),
  };
  if (source === "scripts/build-tooling.mts" || nativeSources.has(source) || bundledOnlySources.has(source))
    return { ...identity, emission: "none", output: null };
  const output = generatedOutput(source);
  if (!output) throw new Error(`Not a tooling source: ${source}`);
  return { ...identity, emission: bundledSources.has(source) ? "bundle" : "transform", output };
}

/** Bundles contain third-party generated code; lint their authored sources and verify output parity. */
export const bundledOutputs = [...bundledSources].flatMap((source) => {
  const artifact = toolingArtifact(source);
  return artifact.output === null ? [] : [artifact.output];
});

export const preparedRuntimeOutputs = preparedRuntimeSources.flatMap((source) => toolingArtifact(source).output ?? []);

export const untrackedToolingOutputs = [
  ...preparedRuntimeOutputs,
  "scripts/maintenance/**/*.mjs",
  "scripts/maintenance/**/*.cjs",
  ...[...maintainerSources].flatMap((source) => {
    const artifact = toolingArtifact(source);
    const output = generatedOutput(source);
    return artifact.tracked || output === undefined ? [] : [output];
  }),
];

/** A source snapshot regenerates these helpers even when the release ships them. */
export function untrackedToolingOutput(path: string): boolean {
  const source = generatedSource(path);
  if (!source || (!source.startsWith("scripts/") && !source.startsWith("app/src/") && !maintainerSources.has(source)))
    return false;
  const artifact = toolingArtifact(source);
  return !artifact.tracked && generatedOutput(source) === path;
}

/** Distribution membership does not depend on whether an output is committed. */
export function unshippedToolingOutput(path: string): boolean {
  const source = generatedSource(path);
  return source !== undefined && !toolingArtifact(source).shipped && generatedOutput(source) === path;
}

export const toolingIgnoreStart =
  "# Development JavaScript; emission policy: app/src/core/distribution/tooling-artifacts.mts.";
export const toolingIgnoreEnd = "# End generated development JavaScript.";
export const toolingIgnoreBlock =
  [
    toolingIgnoreStart,
    "/scripts/**/*.mjs",
    "/scripts/**/*.cjs",
    "/app/src/**/*.mjs",
    "/app/src/**/*.cjs",
    ...[...bootstrapSources].flatMap((source) => {
      const output = generatedOutput(source);
      return !output || (!output.startsWith("scripts/") && !output.startsWith("app/src/")) ? [] : [`!/${output}`];
    }),
    ...untrackedToolingOutputs.filter((path) => !path.startsWith("scripts/")).map((path) => `/${path}`),
    publicationTemporaryGlob,
    toolingIgnoreEnd,
  ].join("\n") + "\n";

/** Replace only the owned block, preserving unrelated ignore rules. */
export function toolingIgnores(contents: string): string {
  const starts = contents.split(toolingIgnoreStart).length - 1,
    ends = contents.split(toolingIgnoreEnd).length - 1;
  if (starts > 1 || ends > 1 || (starts === 0 && ends !== 0))
    throw new Error("Generated tooling ignore policy must contain one complete owned block");
  const start = contents.indexOf(toolingIgnoreStart);
  if (start < 0) return contents + (contents.endsWith("\n") ? "\n" : "\n\n") + toolingIgnoreBlock;
  const end = contents.indexOf(toolingIgnoreEnd, start);
  if (end < 0) throw new Error("Generated tooling ignore block has no end marker");
  const after = end + toolingIgnoreEnd.length;
  return contents.slice(0, start) + toolingIgnoreBlock + contents.slice(contents[after] === "\n" ? after + 1 : after);
}
