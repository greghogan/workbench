import { hashFile, readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { withCIScratch } from "../app/src/core/execution/ci/support/ci-lifecycle.mjs";
import { processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { runCIEntry } from "./ci-errors.mts";
import { isMainScript } from "./script-entry.mjs";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { readCandidate } from "./ci-candidate.mts";
import { record, required, string } from "../app/src/core/runtime/values.mjs";
import {
  checkedWorkbenchArchive,
  checkedWorkbenchArchiveArtifact,
  successfulReleaseRun,
  readReleaseProof,
  verifyReleaseCandidate,
} from "./release-contract.mts";
import { GitHubRelease, publishGitHubFiles } from "../app/src/core/artifacts/github-release.mts";
import {
  releaseAssetName,
  releaseAssetRecords,
  type VerifiedReleaseAsset,
} from "../app/src/core/artifacts/release-assets.mts";
import { stagePublisherSignatures } from "../app/src/core/artifacts/publisher-signatures.mts";

type ReleaseClient = Pick<
  GitHubRelease,
  "api" | "downloadRun" | "release" | "verifyTag" | "create" | "upload" | "download" | "publish" | "assetURL"
>;

/** Promote verified candidate bytes; the privileged path never executes downloaded code. */
export async function publishRelease(
  id: string,
  output: string,
  {
    env = process.env,
    prepare = false,
    checkout = process.cwd(),
    connect = (repository, environment, signal) => new GitHubRelease(repository, environment, signal),
  }: {
    env?: NodeJS.ProcessEnv;
    prepare?: boolean;
    checkout?: string;
    connect?: (repository: string, env: NodeJS.ProcessEnv, signal: AbortSignal) => ReleaseClient;
  } = {},
): Promise<void> {
  if (!/^[1-9][0-9]*$/.test(id)) throw new Error("Select a Checks run ID");
  if (!prepare && env.GITHUB_REF !== "refs/heads/main") throw new Error("Release publication must run from main");
  if (existsSync(output)) throw new Error("Release record inputs need a new output directory");
  const cancellation = processCancellation();
  try {
    const repository = required(env.GITHUB_REPOSITORY, "Missing repository");
    const github = connect(repository, env, cancellation.signal);
    const selected = successfulReleaseRun(await github.api(`/actions/runs/${id}`), repository, id);
    execFileSync("git", ["merge-base", "--is-ancestor", selected.revision, "HEAD"], { cwd: checkout });
    await withCIScratch(dirname(resolve(output)), "workbench-publication", async (root) => {
      const evidence = join(root, "evidence");
      await github.downloadRun(id, `release-ready-${id}-${selected.attempt}`, evidence);
      const proof = readReleaseProof(
        JSON.parse(
          readBoundedFile(join(evidence, "release-ready.json"), 256 * 1024, "release evidence").toString("utf8"),
        ),
        repository,
        id,
        selected,
      );
      const sourceManifest: unknown = JSON.parse(
        execFileSync("git", ["show", `${selected.revision}:package.json`], { cwd: checkout, encoding: "utf8" }),
      );
      const tag = `v${proof.release}`;
      if (record(sourceManifest, "Invalid source metadata").version !== proof.release)
        throw new Error("Release version differs from tested source");
      const proofs = join(root, "signatures");
      if (!prepare) {
        const source = required(env.WORKBENCH_RELEASE_SIGNATURES, "Supply the detached archive signatures");
        const names = proof.packages.flatMap(({ target, zip }) =>
          (zip ? ["tar.gz", "zip"] : ["tar.gz"]).map((format) =>
            releaseAssetName("workbench", proof.release, target, format),
          ),
        );
        if (Buffer.byteLength(source) > 65535) throw new Error("Release signatures exceed the workflow input limit");
        const signatures = record(JSON.parse(source) as unknown, "Expected an object of base64 release signatures");
        if (Object.keys(signatures).length !== names.length)
          throw new Error("Supply one detached signature for each verified archive");
        mkdirSync(proofs, { mode: 0o700 });
        for (const file of names) {
          const name = `${file}.sig`;
          const encoded = string(signatures[name], `Missing signature for ${file}`);
          const decoded = Buffer.from(encoded, "base64");
          if (!decoded.length || decoded.toString("base64") !== encoded)
            throw new Error(`Invalid base64 signature for ${file}`);
          writeFileSync(join(proofs, name), decoded, { flag: "wx", mode: 0o600 });
        }
        await github.verifyTag(tag, selected.revision);
      }
      const assetDirectory = join(root, "assets");
      mkdirSync(assetDirectory);
      const assets: VerifiedReleaseAsset[] = [];
      for (const entry of proof.packages) {
        const { target } = entry;
        const directory = join(root, "npm-" + target);
        await github.downloadRun(id, `${proof.artifact}-${target}`, directory);
        const candidate = readCandidate(directory, repository, selected.revision, target);
        verifyReleaseCandidate({ release: proof.release, sha256: entry.sha256 }, candidate, sourceManifest);
        const npmName = releaseAssetName("workbench", proof.release, target, "tar.gz");
        const npmPath = join(assetDirectory, npmName);
        renameSync(join(directory, "workbench-artifacts/workbench.tar.gz"), npmPath);
        assets.push({ target, name: npmName, path: npmPath, sha256: candidate.sha256, bytes: statSync(npmPath).size });
        if (!entry.zip) continue;
        const packageDirectory = join(root, target);
        await github.downloadRun(id, checkedWorkbenchArchiveArtifact(target, proof.artifact), packageDirectory);
        const { file, sha256, format, bytes } = checkedWorkbenchArchive(packageDirectory, target, selected.revision);
        if (entry.zip !== sha256)
          throw new Error(`${target}: release package differs from the successful Checks run proof`);
        const name = releaseAssetName("workbench", proof.release, target, format);
        const path = join(assetDirectory, name);
        renameSync(file, path);
        assets.push({ target, name, path, sha256, bytes });
      }
      if (prepare) {
        renameSync(assetDirectory, output);
        console.log(`Verified release archives for signing: ${output}`);
        return;
      }
      const signed = await stagePublisherSignatures(
        checkout,
        assets.map(({ path }) => path),
        proofs,
        cancellation.signal,
      );
      const digests = assets.map(({ sha256, name }) => `${sha256}  ${name}`);
      const marker = `Workbench ${tag}\n\nVerified Checks: https://github.com/${repository}/actions/runs/${id}\nSource: ${selected.revision}\n\nSHA-256\n\n\`\`\`\n${digests.join("\n")}\n\`\`\``;
      const published = await publishGitHubFiles(
        github,
        tag,
        selected.revision,
        marker,
        [
          ...assets,
          ...signed.map(({ signature }) => ({
            path: signature,
            bytes: statSync(signature).size,
            sha256: hashFile(signature),
          })),
        ],
        root,
        true,
      );
      const released = Date.parse(published.published_at ?? "");
      if (!Number.isFinite(released)) throw new Error("GitHub did not confirm the published release identity and date");
      const verified = join(root, "published-verification");
      writeFileSync(
        join(verified, "release.json"),
        JSON.stringify({
          version: proof.release,
          tag,
          revision: selected.revision,
          released: new Date(released).toISOString().slice(0, 10),
          notes: { summary: `Workbench ${tag}`, changes: [] },
          artifacts: releaseAssetRecords(
            assets,
            ({ name }) => github.assetURL(tag, name),
            ({ name }) => name,
          ),
        }) + "\n",
        { flag: "wx" },
      );
      renameSync(verified, output);
      console.log(`Published verified Workbench ${tag}: https://github.com/${repository}/releases/tag/${tag}`);
    });
  } finally {
    cancellation.close();
  }
}

function retainReleaseRecord(inputs: string, output: string): void {
  const created = execFileSync(
    process.execPath,
    [
      join(import.meta.dirname, "../bin/workbench.mjs"),
      "record",
      "add",
      "release",
      join(inputs, "release.json"),
      "--project",
      "workbench-app",
      "--json",
    ],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  const path = string(record(JSON.parse(created), "Invalid record output").path, "Missing record path");
  const destination = join(output, relative(process.cwd(), path));
  mkdirSync(output);
  mkdirSync(dirname(destination), { recursive: true });
  copyFileSync(path, destination);
}

if (isMainScript(import.meta.url)) {
  const [operation, inputs, output] = process.argv.slice(2);
  if (operation === "record")
    await runCIEntry("Retain release record", () => {
      retainReleaseRecord(
        required(inputs, "Missing verified release inputs"),
        required(output, "Missing record output"),
      );
    });
  else if (operation === "prepare")
    await runCIEntry("Prepare verified release archives", () =>
      publishRelease(
        required(inputs, "Missing successful Checks run ID"),
        required(output, "Missing signing directory"),
        { prepare: true },
      ),
    );
  else
    await runCIEntry("Publish verified release", () =>
      publishRelease(
        required(operation, "Missing successful Checks run ID"),
        required(inputs, "Missing release inputs output"),
      ),
    );
}
