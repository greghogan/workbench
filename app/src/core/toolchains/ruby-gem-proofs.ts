import { sha256Integrity } from "./dependency-identity.mjs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { artifactProof } from "./acquisition/artifact-proofs.js";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { readBoundedFile, hashFile } from "../runtime/file-reads.js";
import { managedInputRepository, readManagedInput } from "../execution/environments/managed-inputs.js";
import {
  gemAttestationUrl,
  gemPublisherFile,
  gemPublishers,
  publicGemArchives,
  rubyLockChecksums,
  rubyManagedPlatforms,
} from "../execution/environments/managed/managed-check-inputs.mjs";
import { download } from "./tool-downloads.js";
import { execute } from "./tool-execution.js";

/** Check registry claims against the frozen lock before Bundler can run extension builds. */
export async function verifyRubyGems(root: string, distribution: string, stagedArchives?: string) {
  const publicGems = publicGemArchives(root);
  if (!publicGems.size) return [];
  const repository = managedInputRepository(root);
  const locked = rubyLockChecksums(root);
  const checksummed = new Set(locked.map((gem) => gem.archive));
  for (const archive of publicGems)
    if (!checksummed.has(archive)) throw new Error(`Missing locked checksum for ${archive}`);
  const publishers = gemPublishers(root);
  const roots = readFileSync(join(distribution, "scripts/keys/sigstore-trusted-root.jsonl"), "utf8");
  const { verifyAttestation } = await import("./acquisition/attestation-verification.js");
  const verified = await mapWork(
    locked.filter(
      ({ archive, version }) =>
        publicGems.has(archive) && (!repository || rubyManagedPlatforms(version).includes(`linux-${process.arch}`)),
    ),
    { capacity: 4 },
    async ({ archive, checksum }) => {
      const url = `https://rubygems.org/downloads/${archive}`;
      const pin = publishers.get(archive);
      const proof =
        pin?.bundle === undefined
          ? await artifactProof(gemAttestationUrl(archive), 2 * 1024 ** 2, "RubyGems signature")
          : undefined;
      if (proof) {
        const bundles: unknown = JSON.parse(proof.bytes.toString("utf8"));
        if (!Array.isArray(bundles)) throw new Error(`Invalid RubyGems response for ${archive}`);
        if (!pin && bundles.length)
          throw new Error(`Review the RubyGems publisher for ${archive} in ${gemPublisherFile}`);
        if (pin && (!bundles.length || createHash("sha256").update(proof.bytes).digest("hex") !== pin.proof_sha256))
          throw new Error(`RubyGems signature changed or is missing for ${archive}`);
      }
      const managed = repository ? readManagedInput(repository, url, sha256Integrity(checksum)) : undefined;
      const path =
        managed?.file ?? (stagedArchives ? join(stagedArchives, archive) : await download({ url, sha256: checksum }));
      if (!managed && stagedArchives && hashFile(path) !== checksum)
        throw new Error(`Prepared gem checksum mismatch for ${archive}`);
      if (pin) {
        verifyAttestation(
          pin.bundle ?? proof?.bytes.toString("utf8") ?? "",
          checksum,
          { signer: pin.publisher, subject: archive, roots, format: "message-signature" },
          "sha256",
          managed?.bytes ?? readBoundedFile(path, 256 * 1024 ** 2, "signed gem"),
        );
      }
      proof?.accept();
      return { archive, path, publisher: pin?.publisher ?? null };
    },
  );
  if (!verified.length) return [];
  // RubyGems package signatures are tar members; their presence alone does not establish publisher identity.
  const inspect =
    'require "rubygems/package"; require "json"; puts JSON.generate(ARGV.map { |path| File.open(path, "rb") { |io| Gem::Package::TarReader.new(io).any? { |e| e.file? && e.full_name.end_with?(".sig") } } })';
  const embedded: unknown = JSON.parse(
    execute("ruby", ["-e", inspect, "--", ...verified.map((gem) => gem.path)], { capture: true }),
  );
  if (
    !Array.isArray(embedded) ||
    embedded.length !== verified.length ||
    !embedded.every((value) => typeof value === "boolean")
  )
    throw new Error("Could not inspect embedded signatures in the locked gems");
  return verified.map((gem, i) => ({ ...gem, embeddedSignature: embedded[i] === true }));
}
