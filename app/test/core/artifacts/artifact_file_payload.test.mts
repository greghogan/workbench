import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { copyFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { transferArtifactPayload } from "../../../src/core/artifacts/artifact-file-payload.ts";

vi.mock("node:fs/promises", { spy: true });

test.skipIf(process.platform === "win32")(
  "a physical copy preserves read access for the private artifact verifier",
  async () => {
    const scratch = mkdtempSync(join(tmpdir(), "workbench-artifact-mode-"));
    try {
      const source = join(scratch, "source"),
        target = join(scratch, "target");
      const bytes = Buffer.from("verified payload");
      writeFileSync(source, bytes, { mode: 0o600 });
      vi.mocked(copyFile).mockRejectedValueOnce(Object.assign(new Error("different filesystem"), { code: "EXDEV" }));
      await transferArtifactPayload(
        source,
        target,
        {
          bytes: bytes.length,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
        { commandVerifier: true },
      );
      expect(readFileSync(target)).toEqual(bytes);
      expect(statSync(source).mode & 0o077).toBe(0);
      expect(statSync(target).mode & 0o004).toBe(0o004);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);
