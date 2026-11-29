import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { publishRelease } from "../../../../scripts/publish-release.mts";
import { checkedWorkbenchZipArtifact, workbenchZipTargets } from "../../../../scripts/release-contract.mts";
import type { PublishedRelease } from "../../../src/core/artifacts/github-release.mts";
import { addRelease, parseRelease } from "../../../src/core/records/releases.ts";
import { webFixture } from "../../fixtures/web.mjs";
import { git } from "../../fixtures/adoption.mjs";
import { publisherSigningFixture } from "../../fixtures/publisher-signing.mts";

const hash = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

test("the hosted release handoff promotes only the signed archives from the selected Checks attempt", async (context) => {
  const root = webFixture();
  let signing: ReturnType<typeof publisherSigningFixture> | undefined;
  try {
    const publisher = publisherSigningFixture(root, (reason) => context.skip(reason));
    signing = publisher;
    const repository = "fixture/workbench";
    const id = "123";
    const attempt = "2";
    const version = "1.2.3";
    const candidateName = `workbench-candidate-${id}-1`;
    writeFileSync(join(root, "package.json"), JSON.stringify({ version }));
    git(root, "add", "package.json");
    git(root, "commit", "-qm", "Version the release source");
    const revision = git(root, "rev-parse", "HEAD").trim();
    const source = join(root, "run-artifacts");
    const inputs = join(source, candidateName, "workbench-artifacts");
    mkdirSync(inputs, { recursive: true });
    const portable = "verified, portable runtime archive";
    const digest = hash(portable);
    writeFileSync(join(inputs, "workbench.tar.gz"), portable);
    writeFileSync(join(inputs, "SHA256SUMS"), `${digest}  workbench.tar.gz\n`);
    writeFileSync(
      join(source, candidateName, "candidate.json"),
      JSON.stringify({ version: 1, repository, revision, sha256: digest, release: version }),
    );

    const zips = Object.fromEntries(
      workbenchZipTargets.map((target) => {
        const bytes = `verified ZIP bytes for ${target}`;
        const sha256 = hash(bytes);
        const recipe = `fixture-${target}`;
        const manifest = JSON.stringify({
          version: 1,
          file: "artifact.zip",
          revision,
          recipe,
          sha256,
          bytes: Buffer.byteLength(bytes),
          verification: { platform: target, revision, sha256 },
        });
        const manifestSha256 = hash(manifest);
        const directory = `artifact-${manifestSha256}`;
        const report = join(source, checkedWorkbenchZipArtifact(target, candidateName));
        mkdirSync(join(report, directory), { recursive: true });
        writeFileSync(join(report, directory, "artifact.zip"), bytes);
        writeFileSync(join(report, directory, "workbench-artifact.json"), manifest);
        writeFileSync(
          join(report, "packages.json"),
          JSON.stringify({
            version: 1,
            revision,
            packages: [
              {
                id: `native.${target}.archive.workbench-release`,
                status: "verified",
                manifestSha256,
                directory,
                recipe,
                sha256,
              },
            ],
          }),
        );
        return [target, sha256];
      }),
    );
    const evidence = join(source, `release-ready-${id}-${attempt}`);
    mkdirSync(evidence);
    writeFileSync(
      join(evidence, "release-ready.json"),
      JSON.stringify({
        version: 2,
        repository,
        revision,
        run: id,
        attempt,
        artifact: candidateName,
        sha256: digest,
        release: version,
        zips,
      }),
    );
    const uploads = new Map<string, Buffer>();
    let release: PublishedRelease | undefined;
    let corruptDownload = false;
    const github = {
      api: vi.fn((path: string) => {
        expect(path).toBe(`/actions/runs/${id}`);
        return Promise.resolve({
          id: Number(id),
          status: "completed",
          conclusion: "success",
          head_branch: "main",
          event: "push",
          path: ".github/workflows/checks.yml",
          repository: { full_name: repository },
          head_repository: { full_name: repository },
          head_sha: revision,
          run_attempt: Number(attempt),
        });
      }),
      downloadRun: vi.fn((run: string, name: string, directory: string) => {
        expect(run).toBe(id);
        cpSync(join(source, name), directory, { recursive: true });
        return Promise.resolve();
      }),
      release: () => Promise.resolve(release),
      verifyTag: (tag: string, source: string, required?: boolean) => {
        expect([tag, source]).toEqual([`v${version}`, revision]);
        if (required && release?.draft !== false) throw new Error("Published tag is missing");
        return Promise.resolve();
      },
      create: vi.fn((_tag: string, source: string, body: string) => {
        release = { target_commitish: source, body, draft: true, assets: [] };
        return Promise.resolve();
      }),
      upload: vi.fn((_tag: string, path: string) => {
        if (!release?.draft) throw new Error("Draft missing");
        uploads.set(basename(path), readFileSync(path));
        release.assets.push({ name: basename(path) });
        return Promise.resolve();
      }),
      download: (_tag: string, directory: string, names: readonly string[]) => {
        mkdirSync(directory);
        for (const name of names) {
          const bytes = uploads.get(name);
          if (!bytes) throw new Error(`Missing uploaded asset ${name}`);
          writeFileSync(join(directory, name), corruptDownload && name.endsWith(".sig") ? "altered signature" : bytes);
        }
        return Promise.resolve();
      },
      publish: vi.fn(() => {
        if (!release?.draft) throw new Error("Draft missing");
        release.draft = false;
        release.published_at = "2026-11-29T00:00:00Z";
        return Promise.resolve();
      }),
      assetURL: (tag: string, file: string) => `https://github.com/${repository}/releases/download/${tag}/${file}`,
    };
    const env = { GITHUB_REPOSITORY: repository, GITHUB_REF: "refs/heads/main" };
    const options = { env, checkout: root, connect: () => github };
    const prepared = join(root, "to-sign");
    await publishRelease(id, prepared, { ...options, prepare: true });
    expect(github.downloadRun.mock.calls.map(([, name]) => name)).toEqual([
      `release-ready-${id}-${attempt}`,
      candidateName,
      ...workbenchZipTargets.map((target) => checkedWorkbenchZipArtifact(target, candidateName)),
    ]);
    const names = readdirSync(prepared);
    expect(names).toHaveLength(3);
    const signatures = Object.fromEntries(
      names.map((name) => {
        const file = join(prepared, name);
        return [`${name}.sig`, publisher.sign(file, `${file}.sig`).toString("base64")];
      }),
    );
    const output = join(root, "promoted");
    const promote = (sidecars: typeof signatures) =>
      publishRelease(id, output, {
        ...options,
        env: { ...env, WORKBENCH_RELEASE_SIGNATURES: JSON.stringify(sidecars) },
      });
    await expect(promote({})).rejects.toThrow(/one detached signature/);
    const [first, second] = Object.keys(signatures);
    if (!first || !second) throw new Error("Wrong signature fixture batch");
    const mismatched = signatures[second];
    if (!mismatched) throw new Error("Missing signed fixture");
    await expect(promote({ ...signatures, [first]: mismatched })).rejects.toThrow(/signature/i);
    expect(github.create).not.toHaveBeenCalled();
    expect(github.upload).not.toHaveBeenCalled();
    corruptDownload = true;
    await expect(promote(signatures)).rejects.toThrow(/differs from the tested artifact/);
    expect(github.publish).not.toHaveBeenCalled();
    expect(release?.draft).toBe(true);
    corruptDownload = false;
    await promote(signatures);
    expect(github.upload).toHaveBeenCalledTimes(names.length * 2);
    expect(github.publish).toHaveBeenCalledOnce();
    const path = await addRelease(root, join(output, "release.json"), "demo");
    const record = parseRelease(readFileSync(path, "utf8"), path);
    expect(record).toMatchObject({ revision, tag: `v${version}`, released: "2026-11-29" });
    expect(record.artifacts.map(({ file, sha256 }) => [file, sha256]).sort()).toEqual(
      names.map((file) => [file, hash(readFileSync(join(prepared, file)))]).sort(),
    );
  } finally {
    signing?.finish();
    rmSync(root, { recursive: true, force: true });
  }
});
