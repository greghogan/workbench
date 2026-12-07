import { randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parse } from "smol-toml";
import { projectPaths } from "../projects/project-paths.ts";
import { verifiedSignatureStatus } from "../review/signature-status.ts";
import { readBoundedFile } from "../runtime/file-reads.ts";
import { captureOwnedChild, runOwnedChild } from "../runtime/owned-child.mts";
import { processFailure } from "../runtime/process-outcome.mjs";
import { record } from "../runtime/values.mjs";
import { releaseSignatureName } from "./release-assets.mts";

type ArtifactSigner = "release" | "toolchain";

export interface PublisherSigningPolicy {
  certificate: Buffer;
  primary: string;
  release: string;
  toolchain: string;
}

export interface SignedFile {
  file: string;
  signature: string;
}

const fingerprintPattern = /^[A-Fa-f0-9]{40}(?:[A-Fa-f0-9]{24})?$/;
const signatureLimit = 64 * 1024;

export function hasPublisherSigningPolicy(root: string): boolean {
  return existsSync(join(root, projectPaths.artifactSigning));
}

export function publisherSigningPolicy(root: string): PublisherSigningPolicy {
  const settings = join(root, projectPaths.artifactSigning);
  if (!existsSync(settings)) throw new Error(`Configure publisher trust in ${projectPaths.artifactSigning}`);
  return readPublisherSigningPolicy(
    parse(readBoundedFile(settings, 8192, "artifact signing configuration").toString("utf8")),
    root,
  );
}

export function readPublisherSigningPolicy(value: unknown, root: string): PublisherSigningPolicy {
  const data = record(value, "Invalid artifact signing configuration");
  if (Object.keys(data).some((key) => !["certificate", "primary", "release", "toolchain"].includes(key)))
    throw new Error("Unknown artifact signing setting");
  const fingerprint = (value: unknown) => {
    if (typeof value !== "string" || !fingerprintPattern.test(value))
      throw new Error("Publisher keys require full OpenPGP fingerprints");
    return value.toUpperCase();
  };
  const primary = fingerprint(data.primary);
  const release = fingerprint(data.release);
  const toolchain = fingerprint(data.toolchain);
  if (new Set([primary, release, toolchain]).size !== 3)
    throw new Error("Configure a certification key and two distinct signing subkeys");
  if (typeof data.certificate !== "string" || !data.certificate.trim())
    throw new Error("Specify the trusted publisher certificate");
  const certificate = readBoundedFile(resolve(root, data.certificate), 1024 * 1024, "publisher certificate");
  return { certificate, primary, release, toolchain };
}

/** The signing key is selected in the maintainer's configured GnuPG keyring. */
export async function signPublisherFile(
  policy: PublisherSigningPolicy,
  role: ArtifactSigner,
  file: string,
  signature: string,
  signal: AbortSignal,
) {
  const outcome = await runOwnedChild(
    "gpg",
    ["--local-user", `${policy[role]}!`, "--output", resolve(signature), "--detach-sign", "--", resolve(file)],
    {
      cwd: process.cwd(),
      env: process.env,
      inheritInput: true,
      inheritOutput: true,
      stopDescendantsOnExit: false,
      signal,
    },
  );
  const failure = processFailure("Sign artifact", outcome);
  if (failure) throw failure;
  signal.throwIfAborted();
}

type VerifyPublisherFiles = (role: ArtifactSigner, files: readonly SignedFile[]) => Promise<void>;

/** Import the trusted certificate once for an operation. Each signature still verifies its own bytes. */
export async function withPublisherVerification<T>(
  policy: PublisherSigningPolicy,
  signal: AbortSignal,
  action: (verify: VerifyPublisherFiles) => Promise<T>,
): Promise<T> {
  const home = await mkdtemp(join(tmpdir(), "workbench-publisher-"));
  const options = { cwd: home, env: process.env, stopDescendantsOnExit: true, signal };
  const base = ["--batch", "--no-tty", "--no-options", "--homedir", ".", "--no-autostart", "--no-auto-key-retrieve"];
  try {
    await writeFile(join(home, "publisher.asc"), policy.certificate, { flag: "wx", mode: 0o600 });
    const imported = await captureOwnedChild(
      "gpg",
      [...base, "--dearmor", "--output", "publisher.gpg", "publisher.asc"],
      options,
      signatureLimit,
    );
    const importFailure = processFailure("Read publisher certificate", imported, imported);
    if (importFailure) throw importFailure;
    const verify = ["--no-default-keyring", "--keyring", "./publisher.gpg", "--status-fd", "1"];
    return await action(async (role, files) => {
      for (const { file, signature } of files) {
        signal.throwIfAborted();
        const proof = readBoundedFile(signature, signatureLimit, "artifact signature");
        const name = randomUUID() + ".sig";
        await writeFile(join(home, name), proof, { flag: "wx", mode: 0o600 });
        const input = createReadStream(file);
        try {
          const outcome = await captureOwnedChild(
            "gpg",
            [...base, ...verify, "--verify", name, "-"],
            { ...options, input },
            signatureLimit,
          );
          const failure = processFailure(`Verify signature for ${basename(file)}`, outcome, outcome);
          if (failure) throw failure;
          const evidence = verifiedSignatureStatus(outcome.stdout, [policy[role]]);
          if (
            !evidence.some(
              ({ fingerprint, primaryFingerprint }) =>
                fingerprint === policy[role] && primaryFingerprint === policy.primary,
            )
          )
            throw new Error(`${basename(file)}: signature is outside the configured ${role} signing authority`);
        } finally {
          input.destroy();
          await rm(join(home, name), { force: true });
        }
      }
    });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

export function verifyPublisherFiles(
  policy: PublisherSigningPolicy,
  role: ArtifactSigner,
  files: readonly SignedFile[],
  signal: AbortSignal,
) {
  return withPublisherVerification(policy, signal, (verify) => verify(role, files));
}

/** Stage matching sidecars beside private publisher payloads before delivery starts. */
export async function stagePublisherSignatures(
  root: string,
  files: readonly string[],
  signatures: string,
  signal: AbortSignal,
): Promise<SignedFile[]> {
  const policy = publisherSigningPolicy(root);
  const signed = [];
  for (const file of files) {
    const source = join(signatures, releaseSignatureName(basename(file)));
    const signature = releaseSignatureName(file);
    const bytes = readBoundedFile(source, signatureLimit, "release signature");
    await writeFile(signature, bytes, { flag: "wx", mode: 0o600 });
    signed.push({ file, signature });
  }
  await verifyPublisherFiles(policy, "release", signed, signal);
  return signed;
}
