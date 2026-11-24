import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test, vi } from "vitest";

import { managedRegistry, preparedRegistry } from "../../../../src/core/execution/environments/managed-registry.ts";
import { npmRegistrySnapshot, registryPin } from "../../../../src/core/execution/environments/managed/npm-registry.mts";
const temporary: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "workbench-managed-registry-"));
  temporary.push(root);
  return root;
}
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

test("the loopback registry serves declared metadata and verified archives and closes its listener", async () => {
  const directory = fixture();
  const metadata = { "@scope/example": { name: "@scope/example", versions: { "1.0.0": {} } } };
  const bytes = Buffer.from(JSON.stringify(metadata));
  writeFileSync(join(directory, "registry.json"), bytes);
  const archive = Buffer.from("locked package archive");
  const destination = "npm/scoped-example.tgz";
  const archiveRoute = "@scope/example/-/example-1.0.0.tgz";
  mkdirSync(join(directory, "npm"));
  writeFileSync(join(directory, destination), archive);
  const repository = {
    directory,
    declaration: {
      schema_version: 1,
      source_hashes: { "managed-registry.sha256": createHash("sha256").update(registryPin(bytes)).digest("hex") },
      inputs: [
        {
          url: `https://registry.npmjs.org/${archiveRoute}`,
          destination,
          hash: `sha512-${createHash("sha512").update(archive).digest("base64")}`,
        },
      ],
    },
  };
  const server = await managedRegistry(repository);
  try {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(existsSync(server.cacheDirectory)).toBe(true);
    writeFileSync(join(server.cacheDirectory, "metadata"), "temporary");
    expect(await (await fetch(server.url + "@scope%2Fexample")).json()).toEqual(metadata["@scope/example"]);
    const head = await fetch(server.url + "@scope%2Fexample", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const packageArchive = await fetch(server.url + archiveRoute);
    expect(packageArchive.status).toBe(200);
    expect(Buffer.from(await packageArchive.arrayBuffer())).toEqual(archive);
    expect((await fetch(server.url + "npm/scoped-example.tgz")).status).toBe(404);
    writeFileSync(join(directory, destination), "altered package archive");
    const corrupt = await fetch(server.url + archiveRoute);
    expect(corrupt.status).toBe(500);
    expect(await corrupt.text()).toBe("Managed package archive failed verification");
    expect((await fetch(server.url + "undeclared")).status).toBe(404);
    expect((await fetch(server.url + "%")).status).toBe(400);
    expect((await fetch(server.url, { method: "POST" })).status).toBe(405);
  } finally {
    await server.close();
  }
  await expect(fetch(server.url)).rejects.toThrow();
  expect(existsSync(server.cacheDirectory)).toBe(false);
  writeFileSync(join(directory, "registry.json"), "changed");
  await expect(managedRegistry(repository)).rejects.toThrow(/does not match/);
});

test("registry snapshots preserve locked publication times and historical trust evidence and full locked manifests", () => {
  const directory = fixture();
  const integrity = `sha512-${Buffer.alloc(64, 1).toString("base64")}`;
  writeFileSync(
    join(directory, "pnpm-lock.yaml"),
    `packages:\n  example@2.0.0:\n    resolution: {integrity: ${integrity}}\n`,
  );
  const metadata = {
    example: {
      name: "example",
      time: { "1.0.0": "2000-01-01T00:00:00Z", "2.0.0": "2001-01-01T00:00:00Z" },
      "dist-tags": { latest: "2.0.0" },
      versions: {
        "1.0.0": {
          name: "example",
          version: "1.0.0",
          readme: "unneeded history",
          _npmUser: { trustedPublisher: { id: "publisher" }, approver: { name: "reviewer" } },
          dist: {
            tarball: "https://example.test/old.tgz",
            attestations: { provenance: { predicateType: "slsa" } },
            revisions: [{ revision: 1 }],
            signatures: [{ sig: "unused historical signature" }],
          },
        },
        "2.0.0": {
          name: "example",
          version: "2.0.0",
          license: "Apache-2.0",
          dist: { integrity, tarball: "https://example.test/new.tgz", signatures: [{ sig: "locked signature" }] },
        },
      },
    },
  };
  const snapshot = JSON.parse(npmRegistrySnapshot(directory, metadata).toString("utf8")) as typeof metadata;
  // Dist tags and releases after the lock are mutable. Existing publisher evidence is pinned.
  const pin = registryPin(npmRegistrySnapshot(directory, metadata));
  const latest = structuredClone(metadata);
  Object.assign(latest.example.time, { "3.0.0": "2003-01-01T00:00:00Z" });
  Object.assign(latest.example.versions, { "3.0.0": { name: "example", version: "3.0.0" } });
  latest.example["dist-tags"].latest = "3.0.0";
  expect(registryPin(npmRegistrySnapshot(directory, latest))).toEqual(pin);
  latest.example.versions["1.0.0"]._npmUser.trustedPublisher.id = "other";
  expect(registryPin(npmRegistrySnapshot(directory, latest))).not.toEqual(pin);
  expect(snapshot.example.time).toEqual(metadata.example.time);
  expect(Object.keys(snapshot.example.versions)).toEqual(["1.0.0", "2.0.0"]);
  expect(snapshot.example.versions["2.0.0"]).toEqual(metadata.example.versions["2.0.0"]);
  expect(snapshot.example.versions["1.0.0"]).toMatchObject({
    _npmUser: metadata.example.versions["1.0.0"]._npmUser,
    dist: { attestations: metadata.example.versions["1.0.0"].dist.attestations, revisions: [{ revision: 1 }] },
  });
  expect(snapshot.example.versions["1.0.0"].dist.signatures).toBeUndefined();
  expect(snapshot.example.versions["1.0.0"].readme).toBeUndefined();
  expect(() => npmRegistrySnapshot(directory, {})).toThrow(/Incomplete/);
  metadata.example.versions["2.0.0"].dist.integrity = "wrong";
  expect(() => npmRegistrySnapshot(directory, metadata)).toThrow(/locked integrity/);
  expect(readFileSync(join(directory, "pnpm-lock.yaml"), "utf8")).toContain(integrity);
});

test("only matching npm history can populate a cold cache, which offline preparation then reuses", async () => {
  const root = fixture();
  const cache = join(root, "cache");
  vi.stubEnv("WORKBENCH_CACHE_HOME", cache);
  vi.stubEnv("WORKBENCH_OFFLINE", "0");
  vi.stubEnv("WORKBENCH_CHECK_SCOPED", "0");
  const integrity = `sha512-${Buffer.alloc(64, 8).toString("base64")}`;
  writeFileSync(join(root, "pnpm-lock.yaml"), `packages:\n  item@2.0.0:\n    resolution: {integrity: ${integrity}}\n`);
  const item = {
    name: "item",
    time: { "2.0.0": "2026-01-01" },
    versions: { "2.0.0": { name: "item", version: "2.0.0", dist: { integrity } } },
  };
  const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(() => Promise.resolve(Response.json(item)));
  const expected = createHash("sha256")
    .update(registryPin(npmRegistrySnapshot(root, { item })))
    .digest("hex");
  try {
    await expect(preparedRegistry(root, "0".repeat(64))).rejects.toThrow(/does not match/);
    expect(existsSync(join(cache, "managed-npm", "0".repeat(64)))).toBe(false);
    const path = await preparedRegistry(root, expected);
    vi.stubEnv("WORKBENCH_OFFLINE", "1");
    expect(await preparedRegistry(root, expected)).toEqual(path);
    await expect(preparedRegistry(root, "f".repeat(64))).rejects.toThrow(/connected preparation/);
    writeFileSync(path, "modified after restore");
    await expect(preparedRegistry(root, expected)).rejects.toThrow(/does not match/);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    fetcher.mockRestore();
    vi.unstubAllEnvs();
  }
});

test("a scoped lock refresh publishes only the digest, rejects racing locks, and retries", async () => {
  const { refreshLockedNpmInputs } = await import("../../../../../scripts/refresh-managed-inputs.mjs");
  const root = fixture();
  mkdirSync(join(root, "workbench"));
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[language_root]]\npath="."\n[[language_root]]\npath="unselected"\n',
  );
  const lock = join(root, "pnpm-lock.yaml");
  const registry = join(root, "managed-registry.sha256");
  const declaration = join(root, "managed-check-inputs.json");
  const integrity = (name: string) => `sha512-${createHash("sha512").update(name).digest("base64")}`;
  const graph = (version: string) =>
    `packages:\n  stable@1.0.0:\n    resolution: {integrity: ${integrity("stable")}}\n  changing@${version}:\n    resolution: {integrity: ${integrity(version)}}\n`;
  writeFileSync(lock, graph("1.0.0"));
  let release = "1.0.0",
    replaceLock = false;
  const requests: string[] = [];
  const fetchMetadata = vi.spyOn(globalThis, "fetch").mockImplementation((url) => {
    const name = new URL(url instanceof Request ? url.url : url).pathname.slice(1);
    requests.push(name);
    if (replaceLock) writeFileSync(lock, graph("3.0.0"));
    const version = name === "stable" ? "1.0.0" : release;
    return Promise.resolve(
      Response.json({
        name,
        time: { [version]: "2026-01-01" },
        versions: {
          [version]: {
            name,
            version,
            license: "MIT",
            dist: { integrity: integrity(name === "stable" ? name : version) },
          },
        },
      }),
    );
  });
  try {
    await refreshLockedNpmInputs(root, ".");
    const original = readFileSync(registry);
    expect(original.toString()).toMatch(/^[0-9a-f]{64}\n$/);
    expect(requests).toEqual(["stable", "changing"]);
    writeFileSync(lock, graph("2.0.0"));
    release = "2.0.0";
    replaceLock = true;
    await expect(refreshLockedNpmInputs(root, ".")).rejects.toThrow(/changed during/);
    expect(readFileSync(registry)).toEqual(original);
    writeFileSync(lock, graph("2.0.0"));
    replaceLock = false;
    await refreshLockedNpmInputs(root, ".");
    const current = readFileSync(registry);
    expect(current).not.toEqual(original);
    expect(JSON.parse(readFileSync(declaration, "utf8"))).toMatchObject({
      registry: true,
      source_hashes: {
        "pnpm-lock.yaml": createHash("sha256").update(readFileSync(lock)).digest("hex"),
        "managed-registry.sha256": createHash("sha256").update(current).digest("hex"),
      },
    });
    expect(existsSync(join(root, "unselected"))).toBe(false);
  } finally {
    fetchMetadata.mockRestore();
  }
});
