import type { InheritedWindowsJob } from "../../runtime/windows-process.mjs";
import { runOwnedChild, captureOwnedChild } from "../../runtime/owned-child.mjs";
import { randomUUID } from "node:crypto";
import { processFailure } from "../../runtime/process-outcome.mjs";
import { combineFailures, settleCleanup } from "../../diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../diagnostics/diagnostics.mjs";
import { createOwnedScratch } from "../../runtime/owned-scratch.mjs";
import { AcquisitionRejected } from "./network-retry.mts";
import { mkdtempSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Readable, Transform, Writable, PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { artifactProof } from "./artifact-proofs.js";
import { commandInvocation } from "../tool-execution.js";
import { required } from "../../runtime/invariants.js";
import type { ArtifactSource } from "./artifact-streams.js";
import { verifiedSignatureStatus } from "../../review/signature-status.js";
import { readBoundedFile } from "../../runtime/file-reads.js";

export interface ArtifactSignature extends ArtifactSource {
  keys: string;
  signers: string[];
}

export interface SignedChecksums extends ArtifactSource {
  subject: string;
  signature: ArtifactSignature;
  format?: "cpan";
}

export function cpanCatalogTrust(distribution: string): Pick<ArtifactSignature, "keys" | "signers"> {
  return {
    keys: readBoundedFile(join(distribution, "scripts/keys/cpan-pause.asc"), 128 * 1024, "PAUSE signer").toString(
      "utf8",
    ),
    signers: ["2E66557AB97C19C791AF8E20328DA867450F89EC"],
  };
}

export function verifyCpanCatalogDigest(catalog: ReadonlyMap<string, string>, subject: string, digest: string): void {
  if (catalog.get(subject.slice(subject.lastIndexOf("/") + 1)) !== digest)
    throw new AcquisitionRejected(`The signed PAUSE catalog does not match the locked archive: ${subject}`);
}

/** Verify the publisher's signed catalog before using its artifact digest. */
export async function authenticateChecksums(
  metadata: SignedChecksums,
  digest: string,
  signal: AbortSignal,
): Promise<void> {
  if (metadata.format === "cpan") {
    const separator = metadata.subject.lastIndexOf("/");
    const author = metadata.subject.slice(0, separator);
    const catalog = await authenticateClearSignedCatalog(
      metadata,
      metadata.signature.keys,
      metadata.signature.signers,
      signal,
      true,
    );
    verifyCpanCatalogDigest(cpanCatalogChecksums(catalog, author), metadata.subject, digest);
    return;
  }
  const bytes = await authenticateCatalog(metadata, signal);
  const entries = bytes
    .toString("utf8")
    .split(/\r?\n/)
    .flatMap((line) => {
      const match = /^([a-fA-F0-9]{64}) [ *](.+)$/.exec(line);
      return match?.[2] === metadata.subject ? [match[1]?.toLowerCase()] : [];
    });
  if (entries.length !== 1 || entries[0] !== digest)
    throw new Error("signed checksum catalog does not bind the expected filename and digest");
}

/** Signed repository catalogs use their own checksum grammar after authenticating these bytes. */
export async function authenticateCatalog(
  metadata: Pick<SignedChecksums, "url" | "backupUrls" | "signature">,
  signal: AbortSignal,
): Promise<Buffer> {
  const proof = await artifactProof(
    metadata.url,
    2 * 1024 ** 2,
    "signed checksum catalog",
    signal,
    metadata.backupUrls,
  );
  const { bytes } = proof;
  const verifier = await signatureVerifier(metadata.signature, signal);
  try {
    await pipeline(
      Readable.from([bytes]),
      verifier.relay,
      new Writable({
        write(_chunk, _encoding, callback) {
          callback();
        },
      }),
      { signal },
    );
    await verifier.finish();
    proof.accept();
  } finally {
    await verifier.cancel();
  }
  return bytes;
}

export function expiredCatalogSigningTime(status: string, now: number): string | undefined {
  if (!/^\[GNUPG:\] EXPKEYSIG /m.test(status)) return undefined;
  const signatures = [...status.matchAll(/^\[GNUPG:\] VALIDSIG \S+ \S+ (\d+) 0 /gm)];
  const issued = Number(signatures[0]?.[1]);
  if (
    signatures.length !== 1 ||
    !Number.isSafeInteger(issued) ||
    issued <= 0 ||
    issued >= now ||
    /^\[GNUPG:\] (?:REVKEYSIG|ERRSIG|BADSIG|EXPSIG|FAILURE)\b/m.test(status)
  )
    throw new AcquisitionRejected("Cannot verify a historical checksum catalog");
  return String(issued);
}

/** Return only the verified plaintext of an OpenPGP clear-signed catalog. */
export async function authenticateClearSignedCatalog(
  source: ArtifactSource,
  keys: string,
  signers: readonly string[],
  signal: AbortSignal,
  historical = false,
): Promise<string> {
  return withClearSignedCatalogVerifier(keys, signers, signal, historical, (verify) => verify(source));
}

/** Establish a private keyring once, while authenticating every catalog independently. */
export async function withClearSignedCatalogVerifier<T>(
  keys: string,
  signers: readonly string[],
  signal: AbortSignal,
  historical: boolean,
  action: (verify: (source: ArtifactSource) => Promise<string>) => Promise<T>,
  inheritedWindowsJob?: InheritedWindowsJob,
): Promise<T> {
  const home = createOwnedScratch(tmpdir(), "workbench-catalog");
  // Concurrent catalog verifiers share public keys. A persisted random seed would add shared mutable state.
  const common = [
    "--batch",
    "--no-options",
    "--homedir",
    ".",
    "--no-auto-key-retrieve",
    "--no-autostart",
    "--no-random-seed-file",
  ];
  const gpg = (args: string[], limit = 1024 * 1024) =>
    captureOwnedChild(
      "gpg",
      args,
      {
        cwd: home.directory,
        env: process.env,
        signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        ...(inheritedWindowsJob
          ? { inheritWindowsJob: inheritedWindowsJob }
          : { owner: home.owner, stopDescendantsOnExit: true }),
      },
      limit,
    );
  let failure: unknown;
  try {
    writeFileSync(join(home.directory, "keys.asc"), keys, { mode: 0o600 });
    const imported = await gpg([...common, "--dearmor", "--output", "keys.gpg", "keys.asc"]);
    const importFailure = processFailure("GnuPG key preparation", imported);
    if (importFailure) throw importFailure;
    return await action(async (source) => {
      const limit = 8 * 1024 ** 2;
      const started = performance.now();
      const proof = await artifactProof(source.url, limit, "signed checksum catalog", signal, source.backupUrls);
      const fetched = performance.now();
      const catalog = join(home.directory, `catalog-${randomUUID()}.asc`);
      writeFileSync(catalog, proof.bytes, { flag: "wx", mode: 0o600 });
      let verificationFailure: unknown;
      try {
        const decrypt = async (time?: string) => {
          const verified = await gpg(
            [
              ...common,
              "--no-default-keyring",
              "--keyring",
              "./keys.gpg",
              "--status-fd",
              "2",
              ...(time ? ["--faked-system-time", time] : []),
              "--decrypt",
              catalog,
            ],
            limit + 64 * 1024,
          );
          const failure = processFailure("upstream checksum verification", verified, { stderr: verified.stderr });
          if (failure) throw failure;
          return verified;
        };
        let verified = await decrypt();
        // PAUSE keeps catalogs from retired keys. Honor revocations and errors reported today before retrying.
        const issued = historical
          ? expiredCatalogSigningTime(verified.stderr, Math.floor(Date.now() / 1000))
          : undefined;
        if (issued) verified = await decrypt(issued);
        const signatures = verifiedSignatureStatus(verified.stderr, signers);
        proof.accept({ verifiedAt: new Date().toISOString(), signatures });
        diagnostic(
          LogLevel.Debug,
          DiagnosticOperation.ArtifactConnection,
          DiagnosticOutcome.Completed,
          {
            url: source.url,
            fetchMs: Math.round(fetched - started),
            verifyMs: Math.round(performance.now() - fetched),
          },
          undefined,
          "Authenticated upstream checksum catalog",
        );
        return verified.stdout;
      } catch (failure) {
        verificationFailure = failure;
        throw failure;
      } finally {
        // Keep the keyring for the other authors and release this catalog after verification.
        await settleCleanup(
          [
            () => {
              rmSync(catalog, { force: true });
            },
          ],
          verificationFailure,
        );
      }
    });
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    await settleCleanup([home.release], failure);
  }
}

/** OpenPGP consumes the original HTTP bytes concurrently with extraction; no archive spool is needed. */
export async function signatureVerifier(signature: ArtifactSignature, signal: AbortSignal) {
  if (!signature.signers.length || signature.signers.some((signer) => !/^[A-F0-9]{40}(?:[A-F0-9]{24})?$/.test(signer)))
    throw new Error("artifact signature requires pinned full signer fingerprints");
  const home = mkdtempSync(join(realpathSync.native(tmpdir()), "workbench-authentication-"));
  const retained = (cause: unknown) =>
    new Error(`Signature verifier drainage is unproven; preserving authentication state: ${home}`, { cause });
  let preserve = false;
  try {
    const keys = join(home, "keys.asc");
    writeFileSync(keys, signature.keys, { mode: 0o600 });
    const proof = await artifactProof(signature.url, 64 * 1024, "artifact signature", signal, signature.backupUrls);
    writeFileSync(join(home, "artifact.sig"), proof.bytes, { mode: 0o600 });
    const arguments_ = ["--batch", "--no-options", "--homedir", ".", "--no-auto-key-retrieve", "--no-autostart"];
    preserve = true;
    const imported = await captureOwnedChild(
      "gpg",
      [...arguments_, "--dearmor", "--output", "keys.gpg", "keys.asc"],
      {
        cwd: home,
        env: process.env,
        signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
        stopDescendantsOnExit: true,
      },
      64 * 1024,
    );
    preserve = imported.descendantsActive === true;
    const importFailure = processFailure("GnuPG key preparation", imported);
    if (preserve) throw importFailure ?? new Error("GnuPG key preparation left active or unconfirmed descendants");
    if (importFailure) throw importFailure;
    // Relative verifier paths also work under Git Bash, where drive-letter keyring paths are ambiguous.
    const invocation = commandInvocation(
      "gpg",
      [
        ...arguments_,
        "--no-default-keyring",
        "--keyring",
        "./keys.gpg",
        "--status-fd",
        "2",
        "--verify",
        "artifact.sig",
        "-",
      ],
      process.env,
      home,
    );
    const input = new PassThrough();
    const controller = new AbortController();
    let status = Buffer.alloc(0),
      failure: Error | undefined;
    const completed = runOwnedChild(
      required(invocation[0], "signature verification needs a command"),
      invocation.slice(1),
      {
        cwd: home,
        env: process.env,
        signal: AbortSignal.any([signal, controller.signal]),
        stopDescendantsOnExit: true,
        input,
        output: (out, err) => {
          out.resume();
          err.on("data", (chunk: Buffer) => {
            const remaining = 64 * 1024 - status.length;
            status = Buffer.concat([status, chunk.subarray(0, Math.max(0, remaining))]);
            if (chunk.length > remaining) {
              failure ??= new Error("signature verifier output exceeds its limit");
              controller.abort();
            }
          });
        },
      },
    );
    const relay = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        input.write(chunk, (error) => {
          if (error)
            callback(new AcquisitionRejected("upstream artifact signature verification failed", { cause: error }));
          else callback(undefined, chunk);
        });
      },
      flush(callback) {
        input.end();
        callback();
      },
    });
    let cancelled: Promise<void> | undefined;
    return {
      relay,
      async finish() {
        const outcome = await completed;
        failure ??= signal.aborted
          ? new Error("artifact signature verification cancelled")
          : processFailure("upstream artifact signature verification", outcome);
        if (failure)
          throw new AcquisitionRejected(
            `${failure.message}${status.length ? `\n${status.toString("utf8").trim().slice(-8192)}` : ""}`,
            { cause: failure },
          );
        const evidence = verifiedSignatureStatus(status.toString("utf8"), signature.signers);
        proof.accept({ verifiedAt: new Date().toISOString(), signatures: evidence });
        return evidence;
      },
      cancel() {
        cancelled ??= (async () => {
          controller.abort();
          input.destroy();
          let outcome: Awaited<typeof completed>;
          try {
            outcome = await completed;
          } catch (error) {
            throw retained(error);
          }
          if (outcome.descendantsActive)
            throw retained(outcome.error ?? new Error("Signature verifier descendants remain active"));
          rmSync(home, { recursive: true, force: true });
        })();
        return cancelled;
      },
    };
  } catch (error) {
    if (preserve) throw retained(error);
    try {
      rmSync(home, { recursive: true, force: true });
    } catch (cleanup) {
      throw combineFailures(error, cleanup, "Signature verification and cleanup failed");
    }
    throw error;
  }
}

export function cpanCatalogChecksums(source: string, author: string): ReadonlyMap<string, string> {
  const result = new Map<string, string>();
  // PAUSE emits Perl hash syntax. Read only the signed fields needed to bind the exact author and archive;
  // interpreting the catalog as Perl would execute repository-supplied data.
  for (const match of source.matchAll(
    /^ {2}'([A-Za-z0-9_.+-]+(?:\.tar\.gz|\.tgz))' => \{\r?\n((?:^ {4}.+\r?\n)+)^ {2}\},?\r?$/gm,
  )) {
    const file = required(match[1], "Missing PAUSE archive name");
    const fields = required(match[2], "Missing PAUSE archive fields");
    const paths = [...fields.matchAll(/^ {4}'cpan_path' => '([^']+)',?\r?$/gm)];
    const digests = [...fields.matchAll(/^ {4}'sha256' => '([a-f0-9]{64})',?\r?$/gm)];
    if (paths.length !== 1 || paths[0]?.[1] !== author || digests.length !== 1) continue;
    if (result.has(file)) throw new Error(`Duplicate signed CPAN checksum: ${author}/${file}`);
    result.set(file, required(digests[0]?.[1], "Missing signed SHA-256"));
  }
  return result;
}
