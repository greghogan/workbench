import { hashFile, readBoundedFile } from "../../runtime/file-reads.ts";
import { createHash } from "node:crypto";
import { dependencyInputHash } from "../../toolchains/dependency-identity.mjs";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export type { ManagedSource } from "./managed/managed-source-contract.mjs";
import { managedDeclaration, type ManagedDeclaration } from "./managed/managed-source-contract.mjs";
import { stringRecord } from "../../runtime/values.mjs";
export interface ManagedInputRepository {
  directory: string;
  declaration: ManagedDeclaration;
}

/** The environment selects a realized package; current language declarations must still match it. */
export function managedInputRepository(directory: string): ManagedInputRepository | undefined {
  let selected = process.env.WORKBENCH_CHECK_INPUTS;
  if (!selected && process.env.WORKBENCH_CI_MANAGED_INPUTS && process.env.WORKBENCH_PROJECT_ROOT) {
    const declared = stringRecord(JSON.parse(process.env.WORKBENCH_CI_MANAGED_INPUTS), "Invalid CI dependency roots");
    const path = relative(process.env.WORKBENCH_PROJECT_ROOT, directory).replaceAll("\\", "/") || ".";
    selected = Object.hasOwn(declared, path) ? declared[path] : undefined;
  }
  if (!selected) return undefined;
  if (!isAbsolute(selected)) throw new Error("Managed check inputs require an absolute package location");
  directory = process.env.WORKBENCH_CHECK_INPUT_ROOT ?? directory;
  const root = realpathSync(selected);
  const declaration = managedDeclaration(JSON.parse(readFileSync(join(root, "manifest.json"), "utf8")));
  for (const [file, expected] of Object.entries(declaration.source_hashes)) {
    if (!file || isAbsolute(file) || file.split(/[\\/]/).some((part) => !part || part === ".." || part === "."))
      throw new Error("Invalid managed check-input source path");
    if (dependencyInputHash(file, readFileSync(join(directory, file))) !== expected)
      throw new Error(`${file}: managed check inputs are stale; regenerate and rebuild the selected environment`);
  }
  return { directory: root, declaration };
}

/** Managers receive declared local artifacts; a missing source never authorizes a network fallback. */
export function managedInputSource(repository: ManagedInputRepository, url: string, integrity?: string): string {
  const { file, algorithm, digest, destination } = managedSource(repository, url, integrity);
  return verifyManagedFile(file, algorithm, digest, destination);
}

/** Fixed-output store links and restored host files must satisfy the same archive pin. */
export function verifyManagedFile(file: string, algorithm: "sha256" | "sha512", digest: string, destination: string) {
  if (
    Buffer.from(hashFile(file, managedArtifactLimit, "managed input", { algorithm }), "hex").toString("base64") !==
    digest
  )
    throw new Error(`Managed input integrity verification failed: ${destination}`);
  return file;
}

const managedArtifactLimit = 4 * 1024 ** 3;

function managedSource(repository: ManagedInputRepository, url: string, integrity?: string) {
  const platform = `linux-${process.arch}`;
  const entries = repository.declaration.inputs.filter(
    (entry) =>
      entry.url === url &&
      (!entry.platforms || entry.platforms.includes(platform)) &&
      (!integrity || entry.hash === integrity),
  );
  if (!entries.length || new Set(entries.map((entry) => entry.hash)).size !== 1)
    throw new Error(`Missing or ambiguous declared managed source: ${url}`);
  const entry = entries[0];
  if (
    !entry?.destination ||
    isAbsolute(entry.destination) ||
    entry.destination.split(/[\\/]/).some((part) => !part || part === ".." || part === ".")
  )
    throw new Error("Invalid managed artifact destination");
  const file = resolve(repository.directory, entry.destination);
  const match = /^(sha256|sha512)-([A-Za-z0-9+/]+={0,2})$/.exec(entry.hash);
  const algorithm = match?.[1];
  const digest = match?.[2];
  if ((algorithm !== "sha256" && algorithm !== "sha512") || !digest || !existsSync(file))
    throw new Error(`Managed input integrity verification failed: ${entry.destination}`);
  // Managed fixed-output paths may link to the immutable store object.
  return { file: realpathSync(file), algorithm, digest, destination: entry.destination } as const;
}

export function readManagedInput(
  repository: ManagedInputRepository,
  url: string,
  integrity?: string,
  maximum = managedArtifactLimit,
) {
  const { file, algorithm, digest, destination } = managedSource(repository, url, integrity);
  const bytes = readBoundedFile(file, maximum, "managed input");
  if (createHash(algorithm).update(bytes).digest("base64") !== digest)
    throw new Error(`Managed input integrity verification failed: ${destination}`);
  return { file, bytes };
}

interface BootstrapProof {
  name: string;
  version: string;
  integrity: string;
  signer: string;
  subject: string;
  bundle: unknown;
}
export interface ManagedBootstrap {
  schema_version: number;
  package_json: { dependencies: Record<string, string> };
  package_lock: {
    packages: Record<
      string,
      { version?: string; resolved?: string; integrity?: string; os?: string[]; cpu?: string[]; libc?: string[] }
    >;
  };
  proofs: BootstrapProof[];
}

export function managedBootstrap(repository: ManagedInputRepository): ManagedBootstrap {
  if (!repository.declaration.bootstrap) throw new Error("Managed inputs do not declare the package-manager bootstrap");
  const bytes = readFileSync(join(repository.directory, "bootstrap.json"));
  if (
    createHash("sha256").update(bytes).digest("hex") !== repository.declaration.source_hashes["managed-bootstrap.json"]
  )
    throw new Error("Managed bootstrap metadata does not match its declared source");
  const bootstrap = JSON.parse(bytes.toString("utf8")) as Partial<ManagedBootstrap>;
  if (bootstrap.schema_version !== 1 || !bootstrap.package_lock?.packages || !Array.isArray(bootstrap.proofs))
    throw new Error("Invalid managed package-manager bootstrap");
  return bootstrap as ManagedBootstrap;
}

export async function verifiedBootstrapSources(
  repository: ManagedInputRepository,
  distribution: string,
): Promise<string[]> {
  const bootstrap = managedBootstrap(repository);
  const { verifyAttestation } = await import("../../toolchains/acquisition/attestation-verification.js");
  const roots = readFileSync(join(distribution, "scripts/keys/sigstore-trusted-root.jsonl"), "utf8");
  const sources = [];
  for (const [path, entry] of Object.entries(bootstrap.package_lock.packages)) {
    if (
      !path ||
      (entry.os && !entry.os.includes("linux")) ||
      (entry.cpu && !entry.cpu.includes(process.arch)) ||
      (entry.libc && !entry.libc.includes("glibc"))
    )
      continue;
    const name = path.replace(/^node_modules\//, "");
    const proof = bootstrap.proofs.find((proof) => proof.name === name && proof.version === entry.version);
    if (!proof) throw new Error(`Managed bootstrap has no provenance for ${name}`);
    const digest = /^sha512-([A-Za-z0-9+/]+={0,2})$/.exec(proof.integrity)?.[1];
    if (!digest) throw new Error(`Unsupported bootstrap package digest: ${proof.name}`);
    verifyAttestation(
      JSON.stringify(proof.bundle),
      Buffer.from(digest, "base64").toString("hex"),
      {
        signer: proof.signer,
        subject: proof.subject,
        roots,
      },
      "sha512",
    );
    if (entry.version !== proof.version || entry.integrity !== proof.integrity || !entry.resolved)
      throw new Error(`Bootstrap proof does not match the locked package: ${proof.name}`);
    sources.push(managedInputSource(repository, entry.resolved, entry.integrity));
  }
  if (!sources.length) throw new Error("Managed package-manager bootstrap has no verified sources");
  return sources;
}
