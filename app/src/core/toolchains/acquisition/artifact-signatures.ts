import type { InheritedWindowsJob } from "../../runtime/windows-process.mjs";
import { createHash, randomUUID } from "node:crypto";
import { processFailure } from "../../runtime/process-outcome.mjs";
import { settleCleanup } from "../../diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../diagnostics/diagnostics.mjs";
import { openVerificationKeyring } from "./openpgp-keyring.js";
import { AcquisitionRejected } from "./network-retry.mts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform, Writable, PassThrough } from "node:stream";
import { pipeline } from "node:stream/promises";
import { artifactProof } from "./artifact-proofs.js";
import { required } from "../../runtime/invariants.js";
import type { ArtifactSource } from "./artifact-streams.js";
import { verifiedSignatureStatus } from "../../review/signature-status.js";
import { readBoundedFile } from "../../runtime/file-reads.js";

export interface ArtifactSignature extends ArtifactSource {
  keys: string;
  signers: string[];
  sha256?: string;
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
  await verifySignatureStream(() => Readable.from([bytes]), metadata.signature, signal);
  proof.accept();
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
  const home = await openVerificationKeyring(keys, signal, { name: "catalog", inheritedJob: inheritedWindowsJob });
  let failure: unknown;
  try {
    return await action(async (source) => {
      const limit = 8 * 1024 ** 2;
      const started = performance.now();
      const proof = await artifactProof(source.url, limit, "signed checksum catalog", signal, source.backupUrls);
      const fetched = performance.now();
      const catalog = `catalog-${randomUUID()}.asc`;
      writeFileSync(join(home.directory, catalog), proof.bytes, { flag: "wx", mode: 0o600 });
      let verificationFailure: unknown;
      try {
        const decrypt = async (time?: string) => {
          const verified = await home.capture(
            ["--status-fd", "2", ...(time ? ["--faked-system-time", time] : []), "--decrypt", catalog],
            limit + 64 * 1024,
            { signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) },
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
              home.remove(catalog);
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

/** Verify an acquired stream against a detached proof using the same publisher policy as downloads. */
export async function verifySignatureStream(
  source: () => Readable,
  signature: ArtifactSignature,
  signal: AbortSignal,
  retainedProof?: Buffer,
): Promise<void> {
  const verifier = await signatureVerifier(signature, signal, retainedProof);
  let failure: unknown;
  try {
    await pipeline(
      source(),
      verifier.relay,
      new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      }),
      { signal },
    );
    await verifier.finish();
  } catch (error) {
    failure = error;
  }
  await settleCleanup([() => verifier.cancel()], failure);
}

/** OpenPGP consumes the original HTTP bytes concurrently with extraction; no archive spool is needed. */
export async function signatureVerifier(signature: ArtifactSignature, signal: AbortSignal, retainedProof?: Buffer) {
  if (!signature.signers.length || signature.signers.some((signer) => !/^[A-F0-9]{40}(?:[A-F0-9]{24})?$/.test(signer)))
    throw new Error("artifact signature requires pinned full signer fingerprints");
  const proof =
    retainedProof === undefined
      ? await artifactProof(signature.url, 64 * 1024, "artifact signature", signal, signature.backupUrls)
      : undefined;
  const bytes = retainedProof ?? required(proof, "Missing upstream artifact signature").bytes;
  if (bytes.length > 64 * 1024) throw new AcquisitionRejected("upstream artifact signature exceeds its size limit");
  if (signature.sha256 && createHash("sha256").update(bytes).digest("hex") !== signature.sha256)
    throw new AcquisitionRejected("upstream artifact signature does not match the reviewed digest");
  const home = await openVerificationKeyring(signature.keys, signal, {
    name: "authentication",
    detachedSignature: bytes,
  });
  try {
    const input = new PassThrough();
    const controller = new AbortController();
    let status = Buffer.alloc(0),
      failure: Error | undefined;
    const completed = home.stream(["--status-fd", "2", "--verify", "artifact.sig", "-"], {
      signal: AbortSignal.any([signal, controller.signal]),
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
    });
    void completed.catch(() => {
      // The verifier can exit early. The caller awaits this same failure during finish or cancel.
    });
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
        proof?.accept({ verifiedAt: new Date().toISOString(), signatures: evidence });
        return evidence;
      },
      cancel() {
        cancelled ??= (async () => {
          controller.abort();
          input.destroy();
          try {
            await completed;
          } finally {
            home.release();
          }
        })();
        return cancelled;
      },
    };
  } catch (error) {
    await settleCleanup([home.release], error);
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
