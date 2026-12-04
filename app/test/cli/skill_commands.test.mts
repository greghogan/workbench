import { required } from "../../src/core/runtime/invariants.ts";
interface SkillFixture {
  name: string;
  enabled: boolean;
  active: boolean;
}
import { spawnSync } from "node:child_process";
import {
  cpSync,
  realpathSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { consumer, distribution, git } from "../fixtures/adoption.mjs";
import { setConfiguration } from "../../src/core/configuration/config-command.ts";
import { changeSkillSelection, inspectSkills, syncSkills } from "../../src/core/skills/skills.ts";

const temporary: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});
async function fixture() {
  const outside = mkdtempSync(join(tmpdir(), "workbench-personal-skills-"));
  temporary.push(outside);
  const userHome = join(outside, "home");
  mkdirSync(userHome);
  vi.stubEnv(process.platform === "win32" ? "USERPROFILE" : "HOME", userHome);
  vi.stubEnv("WORKBENCH_CONFIG_HOME", join(outside, "configuration"));
  vi.stubEnv("WORKBENCH_DISTRIBUTION_ROOT", distribution);
  const root = await consumer();
  temporary.push(root);
  const run = (cwd: string, ...args: string[]) =>
    spawnSync(process.execPath, [join(distribution, "bin/workbench.mjs"), ...args], {
      cwd,
      env: process.env,
      encoding: "utf8",
    });
  return { root, outside, run, userHome };
}

test("CLI synchronization reuses matching user skills and restores project discovery after a user edit", async () => {
  const { root, userHome, run } = await fixture();
  const userSkill = join(userHome, ".agents/skills/review-changes");
  cpSync(join(distribution, "skills/workflows/review-changes"), userSkill, { recursive: true });
  const enabled = run(root, "skills", "enable", "review-changes");
  expect(enabled.status, enabled.stderr).toBe(0);
  expect(existsSync(join(root, ".agents/skills/review-changes"))).toBe(false);
  expect(realpathSync(join(root, ".claude/skills/review-changes"))).toBe(
    join(distribution, "skills/workflows/review-changes"),
  );
  const custom = readFileSync(join(userSkill, "SKILL.md"), "utf8") + "\nMy additional review requirements.\n";
  writeFileSync(join(userSkill, "SKILL.md"), custom);
  const synced = run(root, "sync");
  expect(synced.status, synced.stderr).toBe(0);
  expect(realpathSync(join(root, ".agents/skills/review-changes"))).toBe(
    join(distribution, "skills/workflows/review-changes"),
  );
  expect(run(root, "skills", "disable", "review-changes").status).toBe(0);
  expect(existsSync(join(root, ".agents/skills/review-changes"))).toBe(false);
  expect(readFileSync(join(userSkill, "SKILL.md"), "utf8")).toBe(custom);
});

test("personal skill commands work outside projects, create ignored local links, and preserve custom skills", async () => {
  const { root, outside, run } = await fixture();
  const before = run(outside, "skills", "--json");
  expect(before.status, before.stderr).toBe(0);
  expect(
    (JSON.parse(before.stdout) as { enabled: boolean; active: boolean }[]).every(
      (skill) => !skill.enabled && !skill.active,
    ),
  ).toBe(true);
  expect(run(outside, "skills", "enable", "review-changes").status).toBe(0);
  expect(existsSync(join(outside, ".agents"))).toBe(false);
  expect(run(root, "sync").status).toBe(0);
  const link = ".agents/skills/review-changes";
  expect(readFileSync(join(root, link, "SKILL.md"), "utf8")).toContain("name: review-changes");
  expect(() => git(root, "check-ignore", "--quiet", link)).not.toThrow();
  expect(git(root, "ls-files", ".agents", "workbench/skills")).toBe("");
  const custom = join(root, ".agents/skills/custom");
  mkdirSync(custom);
  writeFileSync(join(custom, "SKILL.md"), "Keep my own skill.\n");
  expect(run(root, "skills", "disable", "review-changes").status).toBe(0);
  expect(existsSync(join(root, link))).toBe(false);
  expect(readFileSync(join(custom, "SKILL.md"), "utf8")).toBe("Keep my own skill.\n");
  expect(run(outside, "skills", "enable", "missing-skill").stderr).toContain("unknown skill");
  for (const args of [
    ["skills", "--local"],
    ["skills", "enable", "review-changes", "--local"],
    ["skills", "disable", "review-changes", "--local"],
  ] as const)
    expect(run(root, ...args).stderr).toContain("unknown option '--local'");
});

test("one user selection applies inside and outside projects while validation ignores personal links", async () => {
  const { root, outside, run } = await fixture();
  setConfiguration(root, "checks.allow_empty", "true");
  expect(run(outside, "skills", "enable", "review-changes").status).toBe(0);
  expect(run(root, "sync").status).toBe(0);
  const selected = (cwd: string) =>
    (JSON.parse(run(cwd, "skills", "--json").stdout) as SkillFixture[]).find(
      (skill: { name: string }) => skill.name === "review-changes",
    );
  expect(selected(root)).toMatchObject({ enabled: true, active: true });
  expect(selected(outside)).toMatchObject({ enabled: true, active: false });
  unlinkSync(join(root, ".agents/skills/review-changes"));
  expect(run(root, "validate").status).toBe(0);
  expect(run(root, "skills", "disable", "review-changes").status).toBe(0);
  expect(required(selected(root), "Expected fixture value").enabled).toBe(false);
  expect(required(selected(outside), "Expected fixture value").enabled).toBe(false);
  expect(existsSync(join(root, "workbench/local.toml"))).toBe(false);
});

test("workflow skills start disabled and the selected definitions are linked for both harnesses", async () => {
  const { root } = await fixture();
  const names = [
    "fetch-and-rebase-onto",
    "plan-work",
    "review-plan",
    "workbench-review-project",
    "workbench-implement-queue",
    "workbench-task-decisions",
  ];
  const current = () => new Map(inspectSkills(root, distribution).map((skill) => [skill.name, skill]));
  const before = current();
  for (const name of names) expect(before.get(name)).toMatchObject({ enabled: false, active: false });
  changeSkillSelection(() => names);
  syncSkills(root, distribution);
  const after = current();
  for (const name of names) {
    expect(after.get(name)).toMatchObject({ enabled: true, active: true });
    for (const harness of [".agents", ".claude"]) {
      const link = join(root, harness, "skills", name);
      expect(realpathSync(link)).toBe(join(distribution, "skills/workflows", name));
      expect(() => git(root, "check-ignore", "--quiet", link)).not.toThrow();
    }
  }
  changeSkillSelection(() => []);
  syncSkills(root, distribution);
  for (const name of names) expect(existsSync(join(root, ".agents/skills", name))).toBe(false);
});

test("help depends on the owning project, while explicit help remains available outside projects", async () => {
  const { root, outside, run } = await fixture();
  const help = run(outside, "--help");
  expect(help.status, help.stderr).toBe(0);
  expect(help.stdout).not.toMatch(/^ {2}record /m);
  expect(help.stdout).toMatch(/^ {2}skills /m);
  expect(run(outside, "language", "--help").stdout).not.toMatch(/^ {2}(init|roots) /m);
  expect(run(root, "language", "--help").stdout).toMatch(/^ {2}init /m);
  const fullHelp = run(outside, "help", "--all");
  expect(fullHelp.status, fullHelp.stderr).toBe(0);
  expect(fullHelp.stdout).toContain("COMMAND: workbench language init");
  expect(run(outside, "help", "record", "add").stdout).toContain("Usage: workbench record add");
  expect(fullHelp.stdout).toContain("COMMAND: workbench record add");
  expect(run(outside, "record", "add", "task", "Needs project").stderr).toContain("configured Workbench project");
  mkdirSync(join(root, "nested"));
  expect(run(join(root, "nested"), "--help").stdout).toMatch(/^ {2}record /m);
  const independent = join(root, "independent");
  mkdirSync(independent);
  git(independent, "init", "--quiet");
  expect(run(independent, "--help").stdout).not.toMatch(/^ {2}record /m);
});

test("switching pinned distribution locations refreshes managed links without changing selected names", async () => {
  const { root } = await fixture();
  setConfiguration(root, "skills.enabled", JSON.stringify(["review-changes"]), "global");
  syncSkills(root, distribution);
  const other = join(root, "other-distribution");
  cpSync(join(distribution, "skills"), join(other, "skills"), { recursive: true });
  syncSkills(root, other);
  expect(realpathSync(join(root, ".agents/skills/review-changes"))).toBe(
    join(other, "skills/workflows/review-changes"),
  );
  expect(
    (JSON.parse(readFileSync(join(root, "workbench/.skill-links.json"), "utf8")) as { links: Record<string, unknown> })
      .links[".agents/skills/review-changes"],
  ).toBe(join(other, "skills/workflows/review-changes"));
  const custom = join(root, ".agents/skills/custom");
  mkdirSync(custom);
  writeFileSync(join(custom, "data"), "retain");
  setConfiguration(root, "skills.enabled", "[]", "global");
  syncSkills(root, distribution);
  expect(existsSync(join(root, ".agents/skills/review-changes"))).toBe(false);
  expect(readFileSync(join(custom, "data"), "utf8")).toBe("retain");
});

test("environment skill applicability includes checks supplied by a shared language suite", async () => {
  const { root, run } = await fixture();
  writeFileSync(
    join(root, "workbench/projects.toml"),
    readFileSync(join(root, "workbench/projects.toml"), "utf8") +
      '\n[[language_root]]\nlanguage="typescript"\npath="."\n',
  );
  writeFileSync(join(root, "workbench/automation.toml"), '[[check_suite]]\nlanguage="typescript"\npath="."\n');
  setConfiguration(root, "checks.environment", "guix", "project");
  const result = run(root, "skills", "enable", "guix-update");
  expect(result.status, result.stderr).toBe(0);
  expect(
    required(
      (JSON.parse(run(root, "skills", "--json").stdout) as SkillFixture[]).find(
        (skill: { name: string }) => skill.name === "guix-update",
      ),
      "Expected fixture value",
    ).active,
  ).toBe(true);
  expect(existsSync(join(root, ".agents/skills/guix-update/SKILL.md"))).toBe(true);
});

test("link activation failures report saved preferences and preserve user skills", async () => {
  const { root, run } = await fixture();
  const collision = join(root, ".agents/skills/review-changes");
  mkdirSync(collision, { recursive: true });
  writeFileSync(join(collision, "SKILL.md"), "My own review workflow.\n");
  const result = run(root, "skills", "enable", "review-changes");
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("Skill preferences were saved, but project links were not refreshed");
  expect(result.stderr).toContain("workbench sync");
  expect(
    required(
      (JSON.parse(run(root, "skills", "--json").stdout) as SkillFixture[]).find(
        (skill: { name: string }) => skill.name === "review-changes",
      ),
      "Expected fixture value",
    ).enabled,
  ).toBe(true);
  expect(readFileSync(join(collision, "SKILL.md"), "utf8")).toBe("My own review workflow.\n");
  expect(run(root, "skills", "disable", "review-changes").status).toBe(0);
});
