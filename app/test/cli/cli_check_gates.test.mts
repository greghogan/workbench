import assert from "node:assert/strict";
import { fixture } from "../fixtures/cli-browsing.mjs";
import { git } from "../fixtures/adoption.mjs";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";

test("a failed coverage check reports the line-level artifact it retained", () =>
  fixture(({ root, run, fail }) => {
    const config = join(root, "workbench/config.toml");
    const script = join(root, "coverage.cjs");
    const report = join(root, "check-report.json");
    const evidence = "mode: set\nvalue.go:1.1,1.10 1 0\n";
    writeFileSync(
      script,
      `const fs = require("node:fs"); fs.mkdirSync("coverage", {recursive:true}); fs.writeFileSync("coverage/profile.out", ${JSON.stringify(evidence)}); process.exit(4);`,
    );
    writeFileSync(
      config,
      readFileSync(config, "utf8") +
        '\n[[check]]\nname="test"\nrole="test"\ncommand=["node","coverage.cjs"]\n[check.coverage]\ncommand=["node","coverage.cjs"]\n',
    );
    assert.match(fail("check", "--role", "coverage", "--report", report), /Coverage report:/);
    const result = JSON.parse(readFileSync(report, "utf8")) as {
      success: boolean;
      runs: { checks: { coverageReports?: string[] }[] }[];
    };
    assert.equal(result.success, false);
    const retained = result.runs.flatMap(({ checks }) => checks.flatMap((check) => check.coverageReports ?? []));
    assert.equal(retained.length, 1);
    assert.equal(run("logs", "read", retained[0] ?? ""), evidence);
  }));

test("a coverage check cannot publish a sibling check's report", () =>
  fixture(({ root, run, fail }) => {
    const config = join(root, "workbench/config.toml");
    const before = readFileSync(config, "utf8");
    writeFileSync(
      join(root, "produce.cjs"),
      'const fs = require("node:fs"); fs.rmSync("coverage", {recursive:true, force:true}); fs.mkdirSync("coverage"); fs.writeFileSync("coverage/coverage-summary.json", JSON.stringify({"value.js":{lines:{covered:8,total:10}}}));',
    );
    const checks = `
[[check]]
name = "First coverage"
role = "test"
command = ["node", "produce.cjs"]
[check.coverage]
command = ["node", "produce.cjs"]
report = "coverage-summary.json"

[[check]]
name = "Second coverage"
role = "test"
command = ["node", "-e", "void 0"]
[check.coverage]
command = ["node", "-e", "void 0"]
`;
    writeFileSync(config, before + checks);
    const optional = run("check", "--role", "coverage", "--no-cache");
    assert.equal(optional.match(/Coverage vs HEAD: lines 80%/g)?.length, 1);
    assert.match(optional, /produced no fresh supported coverage report/);
    writeFileSync(config, before + checks + 'report = "coverage-summary.json"\n');
    const path = join(root, "coverage-check.json");
    fail("check", "--role", "coverage", "--no-cache", "--report", path);
    const result = JSON.parse(readFileSync(path, "utf8")) as {
      runs: import("../../src/core/execution/checks/check-report.js").CheckRunResult[];
    };
    const unavailable = result.runs
      .flatMap(({ checks }) => checks.flatMap(({ details }) => details))
      .find((detail) => detail.kind === "coverage-unavailable");
    assert.match(unavailable?.reason ?? "", /did not produce its required report/);
  }));

test("a failed normalized coverage check retains its summary without replacing the last successful report", () =>
  fixture(({ root, run, fail }) => {
    const config = join(root, "workbench/config.toml");
    const report = join(root, "check-report.json");
    const prior = JSON.stringify({ "value.js": { lines: { covered: 4, total: 4 } } });
    const summary = join(root, "coverage/coverage-summary.json");
    mkdirSync(join(root, "coverage"));
    writeFileSync(summary, prior);
    writeFileSync(
      join(root, "coverage.cjs"),
      `
const fs = require("node:fs");
const dir = "coverage";
fs.rmSync(dir, { recursive: true });
fs.mkdirSync(dir);
fs.writeFileSync(dir + "/coverage-summary.json", JSON.stringify({"value.js":{lines:{covered:2,total:4}}}));
process.exit(4);
`,
    );
    writeFileSync(
      config,
      readFileSync(config, "utf8") +
        `
[[check]]
name = "coverage fixture"
role = "test"
command = ["node", "coverage.cjs"]
[check.coverage]
command = ["node", "coverage.cjs"]
report = "coverage-summary.json"
`,
    );
    fail("check", "--role", "coverage", "--report", report);
    const result = JSON.parse(readFileSync(report, "utf8")) as {
      runs: import("../../src/core/execution/checks/check-report.js").CheckRunResult[];
    };
    const [evidence] = result.runs.flatMap(({ checks }) =>
      checks.flatMap(({ coverageReports }) => coverageReports ?? []),
    );
    assert(evidence);
    assert.deepEqual(JSON.parse(run("logs", "read", evidence)), { "value.js": { lines: { covered: 2, total: 4 } } });
    assert.equal(readFileSync(summary, "utf8"), prior);
  }));

test("pre-push executes online checks fresh, while ordinary checks remain offline", () =>
  fixture(({ root, run, fail }) => {
    const config = join(root, "workbench/config.toml");
    writeFileSync(
      join(root, "step.cjs"),
      'require("node:fs").appendFileSync("events", process.argv[2] + "\\n"); if(process.argv[2] === "fail")process.exit(1);',
    );
    const before = readFileSync(config, "utf8");
    const check = (name: string, role: string, online = false) =>
      `\n[[check]]\nname="${name}"\nrole="${role}"\ncommand=["node","step.cjs","${name}"]\nonline=${String(online)}\n`;
    const offline = before + check("setup", "setup") + check("test", "test");
    const declared = offline + check("audit", "policy-audit", true);
    writeFileSync(config, declared);
    const plan = JSON.parse(run("pre-push", "--json")) as ReturnType<
      typeof import("../../src/core/execution/checks/checks.ts").inspectChecks
    >;
    assert.equal(plan.stage, "pre-push");
    assert.deepEqual(
      plan.selected.map((check: { role: string }) => check.role),
      ["setup", "policy-audit"],
    );
    assert.equal(existsSync(join(root, "events")), false);
    run("pre-push");
    run("pre-push");
    assert.equal(readFileSync(join(root, "events"), "utf8"), "setup\naudit\nsetup\naudit\n");
    run("pre-commit", "--no-cache");
    assert.equal(readFileSync(join(root, "events"), "utf8"), "setup\naudit\nsetup\naudit\nsetup\ntest\n");
    writeFileSync(config, offline);
    assert.match(run("pre-push"), /No online pre-push checks are configured/);
    writeFileSync(config, offline + check("fail", "policy-audit", true));
    assert.match(fail("pre-push"), /Check gate failed/);
  }));

test("task verification uses the commit gate and records only its selected checks", () =>
  fixture(({ root, run }) => {
    git(root, "init", "-q");
    const config = join(root, "workbench/config.toml");
    const offline = process.platform === "linux" ? "1" : "0";
    writeFileSync(
      config,
      readFileSync(config, "utf8") +
        `
[[check]]
name = "Commit check"
role = "test"
command = ["node", "-e", "if ((process.env.WORKBENCH_OFFLINE ?? '0') !== '${offline}') process.exit(1)"]
[[check]]
name = "Online check"
role = "policy-audit"
online = true
command = ["node", "-e", "process.exit(1)"]
`,
    );
    mkdirSync(join(root, "workbench/tasks"), { recursive: true });
    writeFileSync(join(root, "workbench/tasks/TSK-00.md"), "---\nstatus: Approved\n---\n\n# TSK-0: Deliver output\n");
    run("sync");
    git(root, "add", ".");
    git(root, "commit", "-qm", "Configure task and checks");
    run("queue", "add", "TSK-0");
    run("queue", "start", "TSK-0");
    const result = run("queue", "implemented", "TSK-0", "--check", "--evidence", "Verified the output.");
    assert.match(result, /Workbench validation passed/);
    assert.match(result, /Passed .*Commit check/);
    assert.doesNotMatch(result, /Online check/);
    const queue = JSON.parse(run("queue", "--json")) as { entries: { acceptanceReady: boolean }[] };
    assert.equal(queue.entries[0]?.acceptanceReady, true);
  }));
