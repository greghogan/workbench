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

const cancellation = new AbortController().signal;

test.for(["github.com", "gitlab.com"] as const)(
  "%s signed Workbench releases install only for their exact repository, revision and platform",
  { timeout: 30_000 },
  async (forge) => {
    const pin = { repository: `https://${forge}/example/workbench.git`, revision: "a".repeat(40) };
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
    const publisher = publisherSigningFixture(root);
    try {
      const signing = readFileSync(join(root, "workbench/artifact-signing.toml"), "utf8");
      writeFileSync(
        join(config, "publishers.toml"),
        `[publishers."https://${forge}/example/workbench"]\n` +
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
      const host =
        process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform;
      const asset = `workbench-1.0.0-${host}-${process.arch}.tar.gz`;
      const github = forge === "github.com";
      const endpoint = github
        ? "https://api.github.com/repos/example/workbench"
        : "https://gitlab.com/api/v4/projects/example%2Fworkbench";
      const download = github
        ? `https://github.com/example/workbench/releases/download/v1.0.0/${asset}`
        : `${endpoint}/packages/generic/workbench-artifacts/v1.0.0/${asset}`;
      const links = [{ name: asset }, { name: asset + ".sig" }];
      const commit = github ? "sha" : "id";
      const replies = new Map([
        [
          endpoint + (github ? "/tags" : "/repository/tags") + "?per_page=100&page=1",
          Response.json([
            { name: "v2.0.0", commit: { [commit]: requested.revision } },
            { name: "v1.0.0", commit: { [commit]: pin.revision } },
          ]),
        ],
        [
          endpoint + (github ? "/releases/tags/v1.0.0" : "/releases/v1.0.0"),
          Response.json({ assets: github ? links : { links } }),
        ],
        [download, new Response(new Uint8Array(readFileSync(archive)))],
        [download + ".sig", new Response(new Uint8Array(readFileSync(signature)))],
      ]);
      const requestedUrls = new Set<string>();
      const fetchRelease = vi.fn((url: string | URL) => {
        const key = String(url);
        const reply = replies.get(key);
        if (!reply) throw new Error(`Unexpected release request ${String(url)}`);
        // Exercise both a temporary metadata outage and a body reset after partial archive bytes.
        const first = !requestedUrls.has(key);
        requestedUrls.add(key);
        if (first && key.includes("?per_page=")) return Promise.resolve(new Response(null, { status: 503 }));
        if (first && key === download) {
          let sent = false;
          return Promise.resolve(
            new Response(
              new ReadableStream({
                pull(controller) {
                  if (sent) {
                    controller.error(Object.assign(new Error("interrupted archive"), { code: "ECONNRESET" }));
                  } else {
                    sent = true;
                    controller.enqueue(Uint8Array.of(1, 2, 3));
                  }
                },
              }),
            ),
          );
        }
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
      expect(fetchRelease).toHaveBeenCalledTimes(6);
    } finally {
      publisher.finish();
    }
  },
);
