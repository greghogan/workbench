import { randomUUID } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { parse } from "smol-toml";
import { projectPaths } from "../projects/project-paths.ts";
import { verifiedSignatureStatus } from "../review/signature-status.ts";
import { readBoundedFile } from "../runtime/file-reads.ts";
import { userDirectory } from "../storage/storage.ts";
import { captureOwnedChild, runOwnedChild } from "../runtime/owned-child.mts";
import { processFailure } from "../runtime/process-outcome.mjs";
import { record } from "../runtime/values.mjs";
import { settleCleanup } from "../diagnostics/diagnostic-errors.mjs";
import { openVerificationKeyring } from "../toolchains/acquisition/openpgp-keyring.ts";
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
  const { certificate: path, ...keys } = publisherSettings(value);
  const certificate = readBoundedFile(resolve(root, path), 1024 * 1024, "publisher certificate");
  return { certificate, ...keys };
}

function publisherSettings(value: unknown) {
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
  return { certificate: data.certificate, primary, release, toolchain };
}

// Only a matching local enrollment selects the dedicated keyring. CI supplies its own isolated GNUPGHOME.
function publisherEnvironment(policy: PublisherSigningPolicy) {
  if (process.env.GNUPGHOME) return process.env;
  const directory = join(userDirectory("state"), "publisher-signing");
  const settings = join(directory, "artifact-signing.toml");
  if (!existsSync(settings)) return process.env;
  const local = publisherSettings(parse(readBoundedFile(settings, 8192, "local publisher settings").toString("utf8")));
  if (local.primary !== policy.primary || local.release !== policy.release || local.toolchain !== policy.toolchain)
    return process.env;
  return { ...process.env, GNUPGHOME: join(directory, "gnupg") };
}

/** GnuPG may successfully list a certificate even when the requested
 * signing subkey is a stub. Only a signing operation can establish card access. */
export function usableSigningSubkey(listing: string, primary: string, subkey: string, now = Date.now()) {
  let certificate = false;
  let pending: "sec" | "ssb" | undefined;
  for (const line of listing.split(/\r?\n/)) {
    const fields = line.split(":");
    const type = fields[0];
    if (type === "sec" || type === "ssb") {
      if (type === "sec") certificate = false;
      const expiry = Number(fields[6]);
      const valid =
        !["r", "e", "d", "i"].includes(fields[1] ?? "") &&
        !fields[11]?.includes("D") &&
        (expiry === 0 || expiry * 1000 > now);
      const secret = fields[14];
      const signing = fields[11]?.includes("s") && secret && secret !== "#";
      pending = valid && (type === "sec" || signing) ? type : undefined;
    } else if (type === "fpr") {
      if (pending === "sec") certificate = fields[9] === primary;
      if (pending === "ssb" && certificate && fields[9] === subkey) return true;
      pending = undefined;
    }
  }
  return false;
}

export type PublisherSigner = Awaited<ReturnType<typeof checkPublisherKeys>>;

/** Preflight once. Every signature for this operation uses the same keyring and authorized roles. */
export async function checkPublisherKeys(policy: PublisherSigningPolicy, roles: ArtifactSigner[], signal: AbortSignal) {
  const env = { ...publisherEnvironment(policy) };
  if (env.GNUPGHOME && !statSync(env.GNUPGHOME, { throwIfNoEntry: false })?.isDirectory())
    throw new Error(
      `Publisher keyring directory is missing: ${env.GNUPGHOME}. Check GNUPGHOME and the local publisher enrollment.`,
    );
  const authorized = new Set(roles);
  for (const role of authorized) {
    signal.throwIfAborted();
    const result = await captureOwnedChild(
      "gpg",
      ["--batch", "--with-colons", "--fingerprint", "--fingerprint", "--list-secret-keys", "--", policy[role] + "!"],
      {
        cwd: process.cwd(),
        env,
        signal,
      },
    );
    signal.throwIfAborted();
    if (result.error)
      throw new Error("Cannot start GnuPG for publisher signing. Check that gpg is installed and executable.", {
        cause: result.error,
      });
    const failure = processFailure("Check publisher keyring", result);
    if (failure || !usableSigningSubkey(result.stdout, policy.primary, policy[role]))
      throw new Error(
        `Cannot access the ${role} signing subkey ${policy[role]} in ${env.GNUPGHOME ?? "the default GnuPG home"}. Set GNUPGHOME to the publisher keyring.`,
        { cause: failure },
      );
  }
  return {
    policy,
    sign: async (role: ArtifactSigner, file: string, signature: string, signal: AbortSignal) => {
      if (!authorized.has(role)) throw new Error(`The ${role} signing key was not checked for this operation`);
      signal.throwIfAborted();
      const outcome = await runOwnedChild(
        "gpg",
        ["--local-user", `${policy[role]}!`, "--output", resolve(signature), "--detach-sign", "--", resolve(file)],
        {
          cwd: process.cwd(),
          env,
          inheritInput: true,
          inheritOutput: true,
          stopDescendantsOnExit: false,
          signal,
        },
      );
      signal.throwIfAborted();
      const failure = processFailure("Sign artifact", outcome);
      if (failure)
        throw new Error(
          `GnuPG failed to sign ${basename(file)} with the ${role} subkey ${policy[role]}. Check signing agent access and key validity.`,
          { cause: failure },
        );
    },
  };
}

type VerifyPublisherFiles = (role: ArtifactSigner, files: readonly SignedFile[]) => Promise<void>;

/** Import the trusted certificate once for an operation. Each signature still verifies its own bytes. */
export async function withPublisherVerification<T>(
  policy: PublisherSigningPolicy,
  signal: AbortSignal,
  action: (verify: VerifyPublisherFiles) => Promise<T>,
): Promise<T> {
  const home = await openVerificationKeyring(policy.certificate, signal, { name: "publisher" });
  let failure: unknown;
  try {
    return await action(async (role, files) => {
      for (const { file, signature } of files) {
        signal.throwIfAborted();
        const proof = readBoundedFile(signature, signatureLimit, "artifact signature");
        const name = randomUUID() + ".sig";
        await writeFile(join(home.directory, name), proof, { flag: "wx", mode: 0o600 });
        const input = createReadStream(file);
        try {
          const outcome = await home.capture(["--status-fd", "1", "--verify", name, "-"], signatureLimit, { input });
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
          home.remove(name);
        }
      }
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup([home.release], failure);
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
