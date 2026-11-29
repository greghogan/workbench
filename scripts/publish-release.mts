import { processCancellation } from "../app/src/core/runtime/owned-child.mjs";
import { runCIEntry } from "./ci-errors.mts";
import { isMainScript } from "./script-entry.mjs";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { readCandidate } from "./ci-candidate.mts";
import { record, required, string } from "../app/src/core/runtime/values.mjs";
import {
  checkedWorkbenchZip,
  checkedWorkbenchZipArtifact,
  successfulReleaseRun,
  readReleaseProof,
  verifyReleaseCandidate,
  workbenchZipTargets,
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
    const root = mkdtempSync(join(dirname(resolve(output)), ".workbench-publication-"));
    try {
      const evidence = join(root, "evidence");
      await github.downloadRun(id, `release-ready-${id}-${selected.attempt}`, evidence);
      const proof = readReleaseProof(
        JSON.parse(readFileSync(join(evidence, "release-ready.json"), "utf8")),
        repository,
        id,
        selected,
      );
      const directory = join(root, "candidate");
      await github.downloadRun(id, proof.artifact, directory);
      const candidate = readCandidate(directory, repository, selected.revision);
      verifyReleaseCandidate(
        proof,
        candidate,
        JSON.parse(
          execFileSync("git", ["show", `${selected.revision}:package.json`], { cwd: checkout, encoding: "utf8" }),
        ) as unknown,
      );
      const tag = `v${candidate.release}`;
      const assetDirectory = join(directory, "workbench-artifacts");
      const portable = releaseAssetName("workbench", candidate.release, "any-any", "tar.gz");
      const portablePath = join(assetDirectory, portable);
      renameSync(join(assetDirectory, "workbench.tar.gz"), portablePath);
      const assets: VerifiedReleaseAsset[] = [
        {
          target: "any-any",
          name: portable,
          path: portablePath,
          sha256: candidate.sha256,
          bytes: statSync(portablePath).size,
        },
      ];
      for (const target of workbenchZipTargets) {
        const packageDirectory = join(root, target);
        await github.downloadRun(id, checkedWorkbenchZipArtifact(target, proof.artifact), packageDirectory);
        const { file, sha256 } = checkedWorkbenchZip(packageDirectory, target, selected.revision);
        if (proof.zipDigests.get(target) !== sha256)
          throw new Error(`${target}: release package differs from the successful Checks run proof`);
        const name = releaseAssetName("workbench", candidate.release, target, "zip");
        const path = join(assetDirectory, name);
        writeFileSync(path, file, { flag: "wx" });
        assets.push({ target, name, path, sha256, bytes: file.length });
      }
      if (prepare) {
        rmSync(join(assetDirectory, "SHA256SUMS"));
        renameSync(assetDirectory, output);
        console.log(`Verified release archives for signing: ${output}`);
        return;
      }
      const source = required(env.WORKBENCH_RELEASE_SIGNATURES, "Supply the detached archive signatures");
      if (Buffer.byteLength(source) > 65535) throw new Error("Release signatures exceed the workflow input limit");
      const signatures = record(JSON.parse(source) as unknown, "Expected an object of base64 release signatures");
      const proofs = join(root, "signatures");
      mkdirSync(proofs, { mode: 0o700 });
      if (Object.keys(signatures).length !== assets.length)
        throw new Error("Supply one detached signature for each verified archive");
      for (const { name: file } of assets) {
        const name = `${file}.sig`;
        const encoded = string(signatures[name], `Missing signature for ${file}`);
        const decoded = Buffer.from(encoded, "base64");
        if (!decoded.length || decoded.toString("base64") !== encoded)
          throw new Error(`Invalid base64 signature for ${file}`);
        writeFileSync(join(proofs, name), decoded, { flag: "wx", mode: 0o600 });
      }
      const signed = await stagePublisherSignatures(
        checkout,
        assets.map(({ path }) => path),
        proofs,
        cancellation.signal,
      );
      const digests = assets.map(({ sha256, name }) => `${sha256}  ${name}`);
      const marker = `Workbench ${tag}\n\nVerified Checks: https://github.com/${repository}/actions/runs/${id}\nSource: ${selected.revision}\n\nSHA-256\n\n\`\`\`\n${digests.join("\n")}\n\`\`\``;
      await publishGitHubFiles(
        github,
        tag,
        selected.revision,
        marker,
        signed.flatMap(({ file, signature }) => [file, signature]),
        root,
      );
      await github.verifyTag(tag, selected.revision, true);
      const published = await github.release(tag);
      const released = Date.parse(published?.published_at ?? "");
      if (published?.draft !== false || published.body !== marker || !Number.isFinite(released))
        throw new Error("GitHub did not confirm the published release identity and date");
      const verified = join(root, "published-verification");
      writeFileSync(
        join(verified, "release.json"),
        JSON.stringify({
          version: candidate.release,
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
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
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
