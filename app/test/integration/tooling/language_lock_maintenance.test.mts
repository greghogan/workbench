import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { cpanInputFiles } from "../../../src/core/toolchains/cpan-lock.mjs";
import { rakuInputFiles } from "../../../src/core/toolchains/raku-lock.mjs";
import { maintainLanguageLock } from "../../../../scripts/maintenance/language-lock.mts";
import type { MaintenanceRunner } from "../../../../scripts/maintenance/contract.mts";

test.each([
  ["perl", cpanInputFiles],
  ["raku", rakuInputFiles],
] as const)("%s lock maintenance rechecks reviewed inputs and preserves concurrent edits", async (language, inputs) => {
  const root = mkdtempSync(join(tmpdir(), "workbench-lock-maintenance-"));
  const project = join(root, "example"),
    from = join(root, "incoming");
  const proposal = join(root, "proposal.json");
  vi.stubEnv("WORKBENCH_CACHE_HOME", join(root, "cache"));
  try {
    for (const directory of [project, from, join(root, "workbench")]) mkdirSync(directory);
    writeFileSync(join(root, "workbench/projects.toml"), `[[language_root]]\nlanguage="${language}"\npath="example"\n`);
    const source = new URL(`../../../../examples/languages/${language}/`, import.meta.url);
    for (const file of inputs) cpSync(new URL(file, source), join(from, file));
    const lock = inputs[inputs.length - 1];
    if (!lock) throw new Error("Missing lock fixture");
    const original = readFileSync(join(from, lock), "utf8");
    const updated = original.trimEnd() + "\n\n";
    for (const file of inputs) cpSync(join(from, file), join(project, file));
    writeFileSync(join(from, lock), updated);
    const verify: MaintenanceRunner = (command) => {
      expect(command.arguments).toContain("language-lock-verify");
      const candidate = command.arguments.at(-1);
      if (!candidate) throw new Error("Missing candidate path");
      expect(readFileSync(join(candidate, lock), "utf8")).toBe(updated);
      expect(readFileSync(join(project, lock), "utf8")).toBe(original);
      return Promise.resolve("");
    };
    await maintainLanguageLock(root, { path: "example", output: proposal, from }, verify);
    const expected = createHash("sha256").update(readFileSync(proposal)).digest("hex");
    await expect(
      maintainLanguageLock(root, { proposal, expected }, async (command, owner) => {
        await verify(command, owner);
        writeFileSync(join(project, lock), "concurrent edit\n");
        return "";
      }),
    ).rejects.toThrow(/changed after verification/);
    expect(readFileSync(join(project, lock), "utf8")).toBe("concurrent edit\n");
    writeFileSync(join(project, lock), original);
    await maintainLanguageLock(root, { proposal, expected }, verify);
    expect(readFileSync(join(project, lock), "utf8")).toBe(updated);
    expect(JSON.parse(readFileSync(join(project, "managed-check-inputs.json"), "utf8"))).toBeTypeOf("object");
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
});
