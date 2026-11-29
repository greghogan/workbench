import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join } from "node:path";
import { expect, test, vi } from "vitest";
import { dockerQuery } from "../../../src/core/artifacts/docker-query.ts";
import { offlineInputs, offlineProfile, offlineReceiptPath } from "../../../src/core/artifacts/offline-profiles.ts";
import {
  exportOciHostImport,
  publishOciHostImport,
  withOciHostInputs,
} from "../../../src/core/artifacts/oci-host-import.ts";
import { required, record, records, string } from "../../../src/core/runtime/values.mjs";
import { webFixture } from "../../fixtures/web.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { ociImage, tarBytes } from "../../fixtures/oci-image.mts";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mts";

// Docker Official Image for Distribution 3.1.2, pinned to its multi-platform index.
const registryImage =
  "docker.io/library/registry@sha256:82f6ff4a7f982960c8aa51617fea3aabc485df6e55cce80d22deb1de36f1bc3c";
const artifactType = "application/vnd.workbench.host-import.v1";
const encodings = ["none", "gzip", "bzip2", "zstd"];

test.skipIf(process.env.WORKBENCH_TEST_OCI_REGISTRY !== "1")(
  "a real registry retains a signed host-import referrer and original toolchain and development inputs",
  async () => {
    const root = webFixture();
    const scratch = await mkdtemp(join(tmpdir(), "workbench-oci-registry-"));
    const signal = AbortSignal.timeout(150_000);
    let registry: string | undefined;
    let signing: ReturnType<typeof publisherSigningFixture> | undefined;
    const oras = (...args: string[]) =>
      execFileSync("oras", args, { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "pipe"] });
    // Leave the default test environment isolated from Docker. Only this fixture owns real containers.
    const docker = (args: string[], deadline = signal) =>
      dockerQuery(["--host", "unix:///var/run/docker.sock", ...args], deadline);
    try {
      const tools = process.env.WORKBENCH_OCI_TEST_BIN;
      if (tools) {
        if (!isAbsolute(tools)) throw new Error("WORKBENCH_OCI_TEST_BIN must be an absolute directory");
        vi.stubEnv("PATH", [tools, process.env.PATH].join(delimiter));
      }
      oras("version");
      const architecture = process.arch;
      if (process.platform !== "linux" || (architecture !== "x64" && architecture !== "arm64"))
        throw new Error("The registry check requires a native Linux x64 or ARM64 host");
      signing = publisherSigningFixture(root, (reason) => {
        throw new Error(reason);
      });
      vi.stubEnv("GNUPGHOME", signing.home);
      vi.stubEnv("WORKBENCH_CACHE_HOME", join(scratch, "cache"));
      await writeFile(join(root, "container.json"), "{}\n");
      const config = join(root, "workbench/config.toml");
      const kinds = ["toolchain", "development"] as const;
      await writeFile(
        config,
        (await readFile(config, "utf8")) +
          kinds
            .map(
              (kind) => `
[[development.profiles]]
name = "${kind}"
builder = "native"
workspace = "host"
container_config = "container.json"
[development.profiles.offline]
${kind === "toolchain" ? 'kind = "toolchain"\n' : ""}inputs = ["container.json"]
`,
            )
            .join(""),
      );
      const revision = git(root, "rev-parse", "HEAD").trim();
      const prefix = "opt/workbench/cache";
      const layer = await tarBytes([
        [`${prefix}/downloads/tool.tar`, "original tool archive"],
        [`${prefix}/authentication/proof`, "acquisition proof"],
        [`${prefix}/go-mod/locked.zip`, "development dependency"],
      ]);
      const image = ociImage([layer], architecture === "x64" ? "amd64" : architecture);
      const layout = join(scratch, "layout");
      for (const [name, contents] of image.files) {
        const path = join(layout, name);
        await mkdir(dirname(path), { recursive: true });
        await writeFile(path, contents);
      }
      registry = await docker(["run", "--detach", "--rm", "--publish", "127.0.0.1::5000", registryImage]);
      const endpoint = await docker(["port", registry, "5000/tcp"]);
      if (!/^127\.0\.0\.1:[0-9]+$/.test(endpoint)) throw new Error("Expected an isolated loopback registry");
      const request = (path: string) => fetch(`http://${endpoint}${path}`, { signal: AbortSignal.timeout(3000) });
      await vi.waitFor(
        async () => {
          const response = await request("/v2/");
          await response.arrayBuffer();
          if (!response.ok) throw new Error(`Registry readiness returned ${String(response.status)}`);
        },
        { timeout: 10_000, interval: 200 },
      );

      const transfers: {
        kind: (typeof kinds)[number];
        received: string;
        archives: Awaited<ReturnType<typeof exportOciHostImport>>;
      }[] = [];
      for (const kind of kinds) {
        const repository = `${endpoint.replace(/^127\.0\.0\.1:/, "localhost:")}/${kind}`;
        const tagged = `${repository}:fixture`;
        oras("cp", "--from-oci-layout", `${layout}:fixture`, tagged);
        const profile = offlineProfile(root, kind);
        const receipt = offlineReceiptPath(root, kind, architecture);
        await mkdir(dirname(receipt), { recursive: true });
        await writeFile(
          receipt,
          JSON.stringify({
            version: 1,
            profile: kind,
            platform: `linux-${architecture}`,
            inputs: offlineInputs(root, profile, architecture),
            image: image.config.digest,
            verified: revision,
          }),
        );
        const destination = join(scratch, kind);
        const firstAttempt = await exportOciHostImport(
          root,
          kind,
          architecture,
          destination,
          encodings.slice(0, 1),
          tagged,
        );
        const initial = required(firstAttempt[0], "Missing first OCI host export");
        const signature = await readFile(join(initial.directory, "host-import.json.sig"));
        const exported = await exportOciHostImport(root, kind, architecture, destination, encodings, tagged);
        expect(exported[0]).toEqual(initial);
        expect(await readFile(join(initial.directory, "host-import.json.sig"))).toEqual(signature);
        expect(exported).toHaveLength(encodings.length);
        expect(new Set(exported.map(({ imageDigest }) => imageDigest))).toEqual(new Set([image.manifest.digest]));
        const first = required(exported[0], "Missing OCI host export");
        await publishOciHostImport(root, first.directory, repository);
        const discovered = oras(
          "discover",
          "--artifact-type",
          artifactType,
          "--format",
          "json",
          "--depth",
          "1",
          `${repository}@${first.imageDigest}`,
        );
        const descriptors = records(
          record(JSON.parse(discovered), "Invalid OCI discovery result").referrers,
          "Missing referrer",
        );
        expect(descriptors).toHaveLength(1);
        const descriptor = required(descriptors[0], "Missing signed host-import descriptor");
        const referrer = string(descriptor.digest, "Missing referrer digest");
        const received = join(scratch, `receiver-${kind}`);
        oras("pull", "--output", received, `${repository}@${referrer}`);
        for (const name of ["host-import.json", "host-import.json.sig"])
          expect(await readFile(join(received, name))).toEqual(await readFile(join(first.directory, name)));
        transfers.push({ kind, received, archives: exported });
      }
      await docker(["container", "rm", "--force", "--volumes", registry]);
      registry = undefined;
      for (const { kind, received, archives } of transfers)
        for (const item of archives) {
          const archive = join(received, item.archive);
          await copyFile(join(item.directory, item.archive), archive);
          await withOciHostInputs(root, received, kind, architecture, kind, async (cache) => {
            expect(await readFile(join(cache, "downloads/tool.tar"), "utf8")).toBe("original tool archive");
            expect(await readFile(join(cache, "authentication/proof"), "utf8")).toBe("acquisition proof");
            const dependency = readFile(join(cache, "go-mod/locked.zip"), "utf8");
            if (kind === "development") await expect(dependency).resolves.toBe("development dependency");
            else await expect(dependency).rejects.toMatchObject({ code: "ENOENT" });
          });
          await rm(archive);
        }
    } finally {
      try {
        if (registry) await docker(["container", "rm", "--force", "--volumes", registry], AbortSignal.timeout(15_000));
      } finally {
        vi.unstubAllEnvs();
        signing?.finish();
        await rm(scratch, { force: true, recursive: true });
        await rm(root, { force: true, recursive: true });
      }
    }
  },
  180_000,
);
