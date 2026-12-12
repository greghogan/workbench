import { chmodSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import type { publicationStatus } from "../../src/core/git/publication-status.js";
import { configureGitHooks } from "../../src/core/projects/projects.js";
import { git } from "../fixtures/adoption.mjs";
import { distribution, fixture } from "../fixtures/cli-browsing.mjs";

test("selected Workbench hooks warn before validation, signing and publication inspection", () =>
  fixture(({ root, temporary, run, result }) => {
    const validate = () => {
      const validation = result("validate");
      expect(validation.status, validation.stdout + validation.stderr).toBe(0);
      expect(validation.stdout).toContain("Workbench validation passed");
      return validation.stderr;
    };
    const status = () =>
      JSON.parse(run("pre-push", "--status", "--json")) as Awaited<ReturnType<typeof publicationStatus>>;
    expect(validate()).not.toContain("Selected Workbench Git hook");
    git(root, "init", "-qb", "main");
    git(root, "add", ".");
    git(root, "commit", "-qm", "Fixture");
    const baseline = git(root, "rev-parse", "HEAD");
    const receiver = join(temporary, "receiver");
    git(root, "init", "-q", "--bare", receiver);
    git(root, "remote", "add", "origin", receiver);
    git(root, "push", "--quiet", "--set-upstream", "origin", "main");

    for (const path of [".custom-hooks", "/dev/null"]) {
      git(root, "config", "--local", "core.hooksPath", path);
      expect(validate()).not.toContain("Selected Workbench Git hook");
      expect(status().warnings).toEqual([]);
    }
    git(root, "config", "--local", "core.hooksPath", ".githooks");
    const validationWarning = validate();
    expect(validationWarning).toContain("Selected Workbench Git hook files are missing or unusable");
    expect(validationWarning).toContain(".githooks/pre-push");
    expect(validationWarning).toContain("workbench init --hooks");
    const signing = result("sign");
    expect(signing.status, signing.stdout + signing.stderr).toBe(0);
    expect(signing.stderr).toContain(".githooks/pre-push");
    expect(git(root, "rev-parse", "HEAD")).toBe(baseline);

    git(root, "config", "--local", "core.hooksPath", "./.githooks/");
    expect(run("pre-push", "--status")).toContain(
      "No outgoing changes relative to the local tracking ref at " + baseline,
    );
    const online = run("pre-push", "--status", "--online");
    expect(online).toContain("No outgoing changes relative to the receiver ref at " + baseline);
    expect(online).not.toContain("No known publication blockers");
    const report = status();
    expect(report).toMatchObject({
      mode: "unchanged",
      previous: baseline,
      source: "tracking",
      issues: [],
    });
    expect(report.warnings.join("\n")).toContain(".githooks/pre-push");

    git(root, "commit", "--allow-empty", "-qm", "Local draft", "-m", "Workbench-Provisional: true");
    const outgoing = status();
    expect(outgoing).toMatchObject({
      mode: "ordinary",
      previous: baseline,
    });
    expect(outgoing.issues.map(({ kind }) => kind)).toContain("finalization");
    expect(outgoing.warnings.join("\n")).toContain(".githooks/pre-push");
    git(root, "config", "--local", "core.hooksPath", ".githooks");
    configureGitHooks(root, distribution, () => undefined);
    expect(validate()).not.toContain("Selected Workbench Git hook");
    if (process.platform !== "win32") {
      chmodSync(join(root, ".githooks/pre-push"), 0o644);
      expect(validate()).toContain("chmod +x .githooks/pre-push");
    }
  }));
