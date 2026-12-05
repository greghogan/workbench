import { qualificationPlan } from "./ci-plan-contract.mts";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { record, required } from "../app/src/core/runtime/values.mjs";

const directory = required(process.env.RUNNER_TEMP, "Missing runner scratch");
const planPath = join(directory, "native-qualification-plan.json");

if (process.argv[2] === "plan") {
  const configured = record(
    JSON.parse(required(process.env.QUALIFICATION_PLAN, "Missing qualification plan")),
    "Invalid qualification plan",
  );
  const hosted = process.env.RUNNER_ENVIRONMENT === "github-hosted";
  const plan = qualificationPlan(configured, hosted);
  writeFileSync(planPath, JSON.stringify({ configured, hosted }));
  appendFileSync(
    required(process.env.GITHUB_OUTPUT, "Missing step outputs"),
    plan.map(({ check, expected }) => `${check}=${String(expected === "success")}\n`).join(""),
  );
} else if (process.argv[2] === "verify") {
  const { configured, hosted } = record(
    JSON.parse(readFileSync(planPath, "utf8")),
    "Invalid resolved qualification plan",
  );
  const results = qualificationPlan(record(configured, "Missing configuration"), hosted === true).map((row) => ({
    ...row,
    outcome: process.env[`QUALIFICATION_${row.check.toUpperCase()}`] ?? "missing",
  }));
  writeFileSync(
    join(directory, "native-qualification.json"),
    JSON.stringify(
      {
        hosted,
        run: process.env.GITHUB_RUN_ID,
        attempt: process.env.GITHUB_RUN_ATTEMPT,
        revision: process.env.GITHUB_SHA,
        platform: `${process.platform}-${process.arch}`,
        results,
      },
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
