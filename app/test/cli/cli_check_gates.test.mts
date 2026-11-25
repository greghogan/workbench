import assert from "node:assert/strict";
import { fixture } from "../fixtures/cli-browsing.mjs";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
    assert.equal(plan.stage, "ci");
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
