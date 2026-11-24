import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareNpmRegistry, registryPin } from "./managed/npm-registry.mjs";
import { readBoundedFile } from "../../runtime/file-reads.js";
import { userDirectory } from "../../storage/storage.js";
import { writeAtomic } from "../../runtime/file-publication.mjs";
import { withCacheWriter } from "../../storage/cache-operations.js";
import { readManagedInput, type ManagedInputRepository } from "./managed-inputs.js";

// The same projection is used by both stores and all Linux architectures. Only connected
// preparation may fill a missing cache entry. A changed registry must never update the pin.
export async function preparedRegistry(directory: string, expected: string, signal?: AbortSignal) {
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error("Invalid managed registry digest");
  const root = join(userDirectory("cache"), "managed-npm");
  const destination = join(root, expected);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  await withCacheWriter(
    destination,
    async (publish) => {
      if (existsSync(destination)) {
        // A hosted cache restore can populate this path before either builder starts.
        verifyRegistry(
          readBoundedFile(join(destination, "registry.json"), 512 * 1024 ** 2, "managed registry"),
          expected,
        );
        return;
      }
      if (process.env.WORKBENCH_OFFLINE === "1" || process.env.WORKBENCH_CHECK_SCOPED === "1")
        throw new Error("Missing managed npm metadata; run connected preparation before offline checks");
      const lock = readFileSync(join(directory, "pnpm-lock.yaml"), "utf8");
      const bytes = await prepareNpmRegistry(lock, undefined, signal);
      verifyRegistry(bytes, expected);
      signal?.throwIfAborted();
      await publish(
        (stage) => {
          writeAtomic(join(stage, "registry.json"), bytes, 0o600);
          return Promise.resolve();
        },
        { mode: "create" },
      );
    },
    signal ? { signal } : {},
  );
  return join(destination, "registry.json");
}

function verifyRegistry(bytes: Buffer, expected: string) {
  if (createHash("sha256").update(registryPin(bytes)).digest("hex") !== expected)
    throw new Error(
      "Managed registry metadata does not match its declared source; inspect npm publication history before refreshing the pin",
    );
}

/** A read-only loopback registry serves pinned metadata and archives to the package manager. */
export async function managedRegistry(repository: ManagedInputRepository, directory?: string) {
  const expected = repository.declaration.source_hashes["managed-registry.sha256"];
  if (!expected) throw new Error("Missing managed registry pin");
  const local = join(repository.directory, "registry.json");
  const path = existsSync(local) || !directory ? local : await preparedRegistry(directory, expected);
  const bytes = readBoundedFile(path, 512 * 1024 ** 2, "managed registry");
  verifyRegistry(bytes, expected);
  const packages = JSON.parse(bytes.toString("utf8")) as Record<string, unknown>;
  const archives = new Map<string, string>();
  for (const entry of repository.declaration.inputs) {
    if (
      !entry.destination.startsWith("npm/") ||
      (entry.platforms && !entry.platforms.includes(`linux-${process.arch}`))
    )
      continue;
    const name = decodeURIComponent(new URL(entry.url).pathname.slice(1));
    const previous = archives.get(name);
    if (previous && previous !== entry.url) throw new Error(`Ambiguous managed registry archive: ${name}`);
    archives.set(name, entry.url);
  }
  const server = createServer((request, response) => {
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405).end();
      return;
    }
    let name;
    try {
      name = decodeURIComponent(new URL(request.url ?? "", "http://localhost").pathname.slice(1));
    } catch {
      response.writeHead(400).end();
      return;
    }
    const archive = archives.get(name);
    if (archive) {
      try {
        const { bytes } = readManagedInput(repository, archive);
        response.writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": bytes.length,
          "Cache-Control": "public, immutable",
        });
        response.end(request.method === "HEAD" ? undefined : bytes);
      } catch {
        if (response.headersSent) response.destroy();
        else response.writeHead(500).end("Managed package archive failed verification");
      }
      return;
    }
    if (!Object.hasOwn(packages, name)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "public, immutable" });
    response.end(request.method === "HEAD" ? undefined : JSON.stringify(packages[name]));
  });
  server.requestTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Managed registry did not bind a loopback port");
  // pnpm keys metadata by registry URL. Each listener has a new port, so retain no duplicate metadata caches.
  let cacheDirectory: string;
  try {
    cacheDirectory = mkdtempSync(join(tmpdir(), "workbench-managed-metadata-"));
  } catch (error) {
    server.close();
    throw error;
  }
  return {
    url: `http://127.0.0.1:${String(address.port)}/`,
    cacheDirectory,
    async close() {
      try {
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => {
          server.close((error) => {
            if (error) reject(error);
            else resolve();
          });
        });
      } finally {
        rmSync(cacheDirectory, { recursive: true, force: true });
      }
    },
  };
}
