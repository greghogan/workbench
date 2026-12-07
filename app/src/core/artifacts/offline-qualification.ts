import { release } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { policyCompatibility } from "../collections/policy-compatibility.js";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../diagnostics/diagnostics.mjs";
import { materializeDistribution } from "../distribution/runtime-distribution.js";
import { snapshotCIProject } from "../execution/ci/ci-workspace.js";
import { CILifecycle, executeCI } from "../execution/ci/support/ci-lifecycle.mjs";
import { executionEnvironment } from "../execution/environments/execution-resources.js";
import { distributionRoot } from "../projects/project-context.js";
import { inputManifestDigest, retainedInputManifest } from "./image-input-explanation.js";
import { required } from "../runtime/invariants.js";
import { ImageExecution } from "./image-contract.js";
import {
  frozenDistributionTree,
  sameVerification,
  verificationProof,
  type VerificationProof,
} from "./offline-verification.js";
import { type PreparedImageReceipt as Receipt } from "./prepared-image-receipt.js";
import {
  offlineProfile,
  offlineInputManifest,
  offlineInputs,
  preparedOfflineProfile,
  qualificationPolicy,
  executionEvidence,
} from "./offline-inputs.js";
import { type ContainerDefinition, definition, verifyExecutionImage, runImage } from "./offline-container.js";

export async function locallyQualifiedImage(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  checkout: string,
) {
  try {
    const receipt = preparedOfflineProfile(root, profile, process.arch, checkout);
    if (
      receipt.qualification !== qualificationPolicy(root, profile) ||
      receipt.verificationMethod !== ImageExecution.Native ||
      receipt.verificationHost !== `linux-${process.arch}`
    )
      throw new Error("Local proof does not cover the current checks and host");
    const image = await verifyExecutionImage(root, profile, receipt.image, process.arch, false, receipt.inputs);
    if (image !== receipt.image) throw new Error("Local image no longer matches the verified image ID");
    return receipt;
  } catch (error) {
    diagnostic(LogLevel.Debug, DiagnosticOperation.Command, DiagnosticOutcome.Fallback, {
      operation: "reuse local toolchain image",
      profile: profile.name,
      reason: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

async function qualificationSource(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  source: string,
  architecture: string,
  inputs: string,
  lifecycle?: CILifecycle,
) {
  const trees = await snapshotCIProject(root, source, lifecycle);
  const manifest = offlineInputManifest(source, profile, architecture);
  if (inputManifestDigest(manifest) !== inputs)
    throw new Error(
      `Offline inputs changed during ${lifecycle ? "preparation" : "verification"}; preserving the previous receipt`,
    );
  const config = await definition(root, profile, source);
  return { trees, manifest, config, qualification: qualificationPolicy(root, profile, source) };
}

export function verifyQualificationCurrent(
  root: string,
  name: string,
  architecture: string,
  inputs: string,
  qualification: string,
  operation: "verification" | "preparation",
) {
  const profile = offlineProfile(root, name);
  if (offlineInputs(root, profile, architecture) !== inputs)
    throw new Error(`Offline inputs changed during ${operation}; preserving the previous receipt`);
  if (qualificationPolicy(root, profile) !== qualification)
    throw new Error(`Offline verifier changed during ${operation}; preserving the previous receipt`);
}

export async function qualifyPreparedCandidate(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  source: string,
  architecture: string,
  candidate: Pick<Receipt, "image" | "inputs">,
  options: { previous?: Receipt | undefined; lifecycle?: CILifecycle; stderr?: true; retain?: boolean },
) {
  const { trees, manifest, config, qualification } = await qualificationSource(
    root,
    profile,
    source,
    architecture,
    candidate.inputs,
    options.lifecycle,
  );
  const proof = () =>
    imageVerification(root, profile, config, candidate.image, source, trees, architecture, options.lifecycle?.signal);
  const previous =
    options.previous?.image === candidate.image && options.previous.qualification === qualification
      ? options.previous
      : undefined;
  let verification = previous ? await proof() : undefined;
  const reuse = previous !== undefined && sameVerification(previous.verification, verification);
  if (!reuse) {
    await runImage(root, profile, config, candidate.image, source, {
      architecture,
      ...(options.stderr ? { stderr: true } : {}),
    });
    if (options.retain !== false) verification = await proof();
  }
  verifyQualificationCurrent(
    root,
    profile.name,
    architecture,
    candidate.inputs,
    qualification,
    options.lifecycle ? "preparation" : "verification",
  );
  return { reuse, qualification, verification, inputManifest: retainedInputManifest(manifest) };
}

/** Verification describes this frozen tree and the effective Docker execution environment. */
async function imageVerification(
  root: string,
  profile: ReturnType<typeof offlineProfile>,
  config: ContainerDefinition,
  image: string,
  source: string,
  trees: { path: string; tree: string }[],
  architecture: string = process.arch,
  signal?: AbortSignal,
): Promise<VerificationProof | undefined> {
  const unavailable = (operation: string, error: unknown) => {
    signal?.throwIfAborted();
    diagnostic(
      LogLevel.Debug,
      DiagnosticOperation.ArtifactConnection,
      DiagnosticOutcome.Failed,
      { operation },
      error,
      "Cannot reuse image verification",
    );
  };
  signal?.throwIfAborted();
  let daemon: string;
  try {
    daemon = (
      await executeCI(
        "docker",
        ["info", "--format", "{{.ID}} {{.ServerVersion}} {{.KernelVersion}} {{.OSType}} {{.Architecture}}"],
        { capture: true },
      )
    ).trim();
  } catch (error) {
    unavailable("identify Docker daemon", error);
    return undefined;
  }
  if (!daemon) return undefined;
  let policy: string;
  try {
    policy = policyCompatibility(root).digest;
  } catch (error) {
    unavailable("read verification policy", error);
    return undefined;
  }
  const inside = relative(root, distributionRoot(root));
  let runtimeTree: string | undefined;
  if (isAbsolute(inside) || inside === ".." || inside.startsWith(".." + sep)) {
    try {
      runtimeTree = await frozenDistributionTree(materializeDistribution(root, source, ""), signal);
    } catch (error) {
      unavailable("inspect external runtime", error);
      return undefined;
    }
  }
  const baselines = await Promise.all(
    trees.map(async (tree) => ({
      path: tree.path,
      commit: (await executeCI("git", ["rev-parse", "HEAD"], { cwd: join(source, tree.path), capture: true })).trim(),
    })),
  );
  // Bind-source references retain their meaning across fresh temporary checkouts.
  // Use a tagged value so a literal environment string cannot collide with the reference.
  const environmentIdentity = (environment?: Record<string, string>) =>
    environment &&
    Object.fromEntries(
      Object.entries(environment).map(([key, value]) => [key, value === source ? { workspaceSource: true } : value]),
    );
  return verificationProof({
    image,
    trees,
    verifier: required(profile.offline, "missing offline profile").verify,
    environment: {
      execution: { ...executionEvidence(architecture), target: `linux-${architecture}` },
      ...executionEnvironment(root),
      CI: process.env.CI,
      policy,
      node: process.versions.node,
      GH_TOKEN: process.env.GH_TOKEN,
      kernel: release(),
      uid: process.getuid?.(),
      gid: process.getgid?.(),
      distribution: inside,
      runtimeTree,
      daemon,
      baselines,
    },
    container: {
      workspace: config.workspaceFolder,
      user: config.containerUser,
      remoteUser: config.remoteUser,
      env: environmentIdentity(config.containerEnv),
      remoteEnv: environmentIdentity(config.remoteEnv),
      runArgs: config.runArgs,
      overrideCommand: config.overrideCommand,
    },
  });
}
