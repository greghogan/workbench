import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { record, required } from "../app/src/core/runtime/values.mjs";

const directory = required(process.env.RUNNER_TEMP, "Missing runner scratch");
const planPath = join(directory, "native-qualification-plan.json");
const checks = ["services", "archive"] as const;
if (process.argv[2] === "plan") {
  const configured = record(
    JSON.parse(required(process.env.QUALIFICATION_PLAN, "Missing qualification plan")),
    "Invalid qualification plan",
  );
  const hosted = process.env.RUNNER_ENVIRONMENT === "github-hosted";
  const plan = Object.fromEntries(
    checks.map((check) => {
      const enabled = configured[check];
      if (typeof enabled !== "boolean") throw new Error(`Missing expected qualification for ${check}`);
      return [
        check,
        !enabled
          ? "outside platform plan"
          : check === "services" && !hosted
            ? "requires a disposable hosted runner"
            : "required",
      ];
    }),
  );
  writeFileSync(planPath, JSON.stringify(plan));
  appendFileSync(
    required(process.env.GITHUB_OUTPUT, "Missing step outputs"),
    checks.map((check) => `${check}=${String(plan[check] === "required")}\n`).join(""),
  );
} else if (process.argv[2] === "verify") {
  const plan = record(JSON.parse(readFileSync(planPath, "utf8")), "Invalid resolved qualification plan");
  const results = checks.map((check) => ({
    check,
    applicability: plan[check],
    expected: plan[check] === "required" ? "success" : "skipped",
    outcome: process.env[`QUALIFICATION_${check.toUpperCase()}`] ?? "missing",
  }));
  writeFileSync(
    join(directory, "native-qualification.json"),
    JSON.stringify(
      { revision: process.env.GITHUB_SHA, platform: `${process.platform}-${process.arch}`, results },
      null,
      2,
    ) + "\n",
  );
  const failures = results.filter(({ expected, outcome }) => expected !== outcome);
  if (failures.length)
    throw new Error(
      failures.map(({ check, expected, outcome }) => `${check}: expected ${expected}, got ${outcome}`).join("; "),
    );
} else throw new Error("Select qualification plan or verify");
