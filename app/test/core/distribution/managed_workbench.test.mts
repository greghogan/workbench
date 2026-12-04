import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { packReleaseDirectory } from "../../../src/core/artifacts/release-directory.ts";
import { installManagedWorkbench, managedWorkbench } from "../../../src/core/distribution/managed-workbench.ts";
import { findWorkbenchArchive } from "../../../src/core/distribution/workbench-pin-acquisition.ts";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mjs";

const roots: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const pin = { repository: "https://github.com/example/workbench.git", revision: "a".repeat(40) };
const cancellation = new AbortController().signal;

test("signed Workbench archives install only for their exact repository, revision and platform", async ({ skip }) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-test-managed-executable-"));
  roots.push(root);
  const config = join(root, "config"),
    source = join(root, "source");
  vi.stubEnv("WORKBENCH_CONFIG_HOME", config);
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "cache"));
  vi.stubEnv("WORKBENCH_OFFLINE", "1");
  mkdirSync(config);
  mkdirSync(join(source, "bin"), { recursive: true });
  writeFileSync(join(source, "bin/workbench.mjs"), "export {};\n");
  writeFileSync(join(source, "workbench-source.json"), JSON.stringify({ schema_version: 1, ...pin }));
  writeFileSync(join(source, "package.json"), JSON.stringify({ os: [process.platform], cpu: [process.arch] }));
  const publisher = publisherSigningFixture(root, (reason) => {
    skip(reason);
    throw new Error(reason);
  });
  try {
    const signing = readFileSync(join(root, "workbench/artifact-signing.toml"), "utf8");
    writeFileSync(
      join(config, "publishers.toml"),
      '[publishers."https://github.com/example/workbench"]\n' +
        signing.replace('"workbench/publisher.asc"', JSON.stringify(join(root, "workbench/publisher.asc"))),
    );
    const archive = join(root, "signed.tar.gz"),
      signature = `${archive}.sig`;
    await packReleaseDirectory(source, archive, "tar.gz", cancellation);
    publisher.sign(archive, signature);
    const report = vi.fn(() => Promise.resolve({ archive, signature }));
    const requested = { ...pin, revision: "b".repeat(40) };
    await expect(installManagedWorkbench(requested, report, cancellation)).rejects.toThrow(
      /different repository or revision/,
    );
    expect(managedWorkbench(requested)).toBeUndefined();
    const incompatible = join(root, "incompatible.tar.gz");
    writeFileSync(join(source, "package.json"), JSON.stringify({ os: [], cpu: [process.arch] }));
    await packReleaseDirectory(source, incompatible, "tar.gz", cancellation);
    await expect(
      installManagedWorkbench(pin, () => Promise.resolve({ archive: incompatible, signature }), cancellation),
    ).rejects.toThrow(/signature|signed/i);
    const incompatibleSignature = incompatible + ".sig";
    publisher.sign(incompatible, incompatibleSignature);
    await expect(
      installManagedWorkbench(
        pin,
        () => Promise.resolve({ archive: incompatible, signature: incompatibleSignature }),
        cancellation,
      ),
    ).rejects.toThrow(/does not support/);
    expect(managedWorkbench(pin)).toBeUndefined();
    vi.stubEnv("WORKBENCH_OFFLINE", "0");
    const host = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform;
    const asset = `workbench-1.0.0-${host}-${process.arch}.tar.gz`;
    const endpoint = "https://api.github.com/repos/example/workbench";
    const download = `https://github.com/example/workbench/releases/download/v1.0.0/${asset}`;
    const replies = new Map([
      [
        endpoint + "/tags?per_page=100&page=1",
        Response.json([
          { name: "v2.0.0", commit: { sha: requested.revision } },
          { name: "v1.0.0", commit: { sha: pin.revision } },
        ]),
      ],
      [endpoint + "/releases/tags/v1.0.0", Response.json({ assets: [{ name: asset }, { name: asset + ".sig" }] })],
      [download, new Response(new Uint8Array(readFileSync(archive)))],
      [download + ".sig", new Response(new Uint8Array(readFileSync(signature)))],
    ]);
    const fetchRelease = vi.fn((url: string | URL) => {
      const reply = replies.get(String(url));
      if (!reply) throw new Error(`Unexpected release request ${String(url)}`);
      return Promise.resolve(reply);
    });
    vi.stubGlobal("fetch", fetchRelease);
    const acquire = (scratch: string) => findWorkbenchArchive(pin, scratch, cancellation);
    const [first, second] = await Promise.all([
      installManagedWorkbench(pin, acquire, cancellation),
      installManagedWorkbench(pin, acquire, cancellation),
    ]);
    expect(first).toEqual(second);
    expect(first.bytes).toBeGreaterThan(0);
    expect(managedWorkbench(pin)).toEqual(first);
    expect(fetchRelease).toHaveBeenCalledTimes(4);
  } finally {
    publisher.finish();
  }
}, 30_000);
