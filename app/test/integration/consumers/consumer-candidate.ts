import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { releaseArchiveByteLimit } from "../../../src/core/distribution/bundle-layout.mts";
import { digest } from "../../../src/core/distribution/distribution-manifest.js";
import { writeAtomic } from "../../../src/core/runtime/file-publication.mjs";
import { readBoundedFile } from "../../../src/core/runtime/file-reads.js";
import { ownedPath } from "../../../src/core/runtime/paths.js";

/** One local candidate per build directory. Only package construction is reusable.
 * Every run still extracts, verifies, installs and exercises private archive bytes. */
export function consumerCandidate(storage: string, tree: string) {
  const key = digest(JSON.stringify([tree, process.platform, process.arch, process.version]));
  const archive = () => ownedPath(storage, "consumer-candidate/workbench.tar.gz");
  const receipt = () => ownedPath(storage, "consumer-candidate/verified");
  return {
    restore(target: string): boolean {
      let bytes: Buffer;
      let checksum: string;
      try {
        const identity = readBoundedFile(receipt(), 256).toString("utf8");
        if (!identity.startsWith(key + " ")) return false;
        bytes = readBoundedFile(archive(), releaseArchiveByteLimit);
        checksum = digest(bytes);
        if (identity !== key + " " + checksum) return false;
      } catch {
        // Absent, raced or incomplete cache entries are misses. Never run them to diagnose them.
        return false;
      }
      const output = join(target, "workbench-artifacts");
      mkdirSync(output, { recursive: true });
      writeFileSync(join(output, "workbench.tar.gz"), bytes, { flag: "wx" });
      writeFileSync(join(output, "SHA256SUMS"), checksum + "  workbench.tar.gz\n", { flag: "wx" });
      return true;
    },
    save(source: string, checksum: string) {
      const bytes = readBoundedFile(join(source, "workbench-artifacts/workbench.tar.gz"), releaseArchiveByteLimit);
      if (digest(bytes) !== checksum) throw new Error("Consumer archive changed after verification");
      // Publish the receipt last. An overlapping writer can cause a miss but cannot mix two candidates.
      writeAtomic(archive(), bytes, 0o600);
      writeAtomic(receipt(), key + " " + checksum, 0o600);
    },
  };
}
