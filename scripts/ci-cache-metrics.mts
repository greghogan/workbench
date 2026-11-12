import { required, record, string, stringRecord } from "../app/src/core/runtime/values.mjs";

import { appendFileSync, existsSync, globSync, lstatSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve, dirname } from "node:path";

// Measurements are evidence, never a reason to skip verification or retain additional caches.
const directory = join(required(process.env.RUNNER_TEMP, "RUNNER_TEMP is required"), "workbench-ci");
const path = join(directory, "cache-measurement.json");
if (process.argv[2] === "start") {
  writeFileSync(path, JSON.stringify({ started: new Date().toISOString() }));
} else if (process.argv[2] === "restored") {
  const started = string(
    record(JSON.parse(readFileSync(path, "utf8")), "Invalid cache measurement").started,
    "Missing cache start",
  );
  const restore = Object.fromEntries(
    Object.entries(process.env)
      .filter(([name]) => name.startsWith("WB_CACHE_"))
      .map(([name, hit]) => [
        name.slice(9).toLowerCase().replaceAll("_", "-"),
        hit === "true" ? "exact" : hit === "false" ? "fallback" : "miss",
      ]),
  );
  writeFileSync(path, JSON.stringify({ started, restored: new Date().toISOString(), restore }));
} else if (process.argv[2] === "finish") {
  const state = record(JSON.parse(readFileSync(path, "utf8")), "Invalid cache measurement");
  const start = { started: string(state.started, "Missing cache start") };
  const restore = stringRecord(state.restore ?? {}, "Invalid restore evidence");
  const restored = typeof state.restored === "string" ? Date.parse(state.restored) : undefined;
  const plan = stringRecord(JSON.parse(readFileSync(join(directory, "cache-plan.json"), "utf8")), "Invalid cache plan");
  const measurementStart = performance.now();
  let files = 0,
    directories = 0;
  const footprints = new Map<string, { bytes: number; problems: string[] }>();
  function measure(entry: string, problems: Set<string>): number {
    const known = footprints.get(entry);
    if (known) {
      for (const problem of known.problems) problems.add(problem);
      return known.bytes;
    }
    if (!rootCandidates.has(entry)) return visit(entry, problems);
    // Only requested roots can overlap. Retain incomplete reads as well, so every
    // group reports the same missing bytes without walking the subtree twice.
    const issues = new Set<string>();
    const bytes = visit(entry, issues);
    footprints.set(entry, { bytes, problems: [...issues] });
    for (const problem of issues) problems.add(problem);
    return bytes;
  }

  function visit(entry: string, problems: Set<string>): number {
    try {
      const info = lstatSync(entry);
      if (info.isSymbolicLink()) return 0;
      if (info.isDirectory()) {
        directories++;
        let total = 0;
        for (const name of readdirSync(entry, { withFileTypes: true })) {
          if (!name.isSymbolicLink()) total += measure(join(entry, name.name), problems);
        }
        return total;
      }
      files++;
      return info.size;
    } catch (error) {
      problems.add((error as NodeJS.ErrnoException).code ?? "unavailable");
      return 0;
    }
  }
  // Collapse descendants only after canonical spelling, using the host filesystem's case rules.
  const selections = Object.entries(plan)
    .filter(([key]) => /-(paths|path)$/.test(key))
    .map(([name, text]) => {
      const problems = new Set<string>();
      const groupPaths = new Set(
        text
          .split("\n")
          .filter(Boolean)
          .flatMap((path: string) => {
            try {
              return path.includes("*") ? globSync(path) : existsSync(path) ? [path] : [];
            } catch (error) {
              problems.add((error as NodeJS.ErrnoException).code ?? "unavailable");
              return [];
            }
          })
          .map((path) => resolve(path)),
      );
      const roots = [...groupPaths].filter((path) => {
        for (let parent = dirname(path); parent !== path; parent = dirname(parent)) {
          if (groupPaths.has(parent)) return false;
          if (parent === dirname(parent)) break;
        }
        return true;
      });
      const id = name.replace(/-paths?$/, "");
      const match = plan[id + "-key"] ? (restore[id] ?? "unreported") : "disabled";
      return { name, restore: match, roots, problems };
    });
  const rootCandidates = new Set(selections.flatMap((group) => group.roots));
  const groups = selections.map(({ name, restore: match, roots, problems }) => {
    const bytes = roots.reduce((sum, path) => sum + measure(path, problems), 0);
    return { name, restore: match, bytes, ...(problems.size ? { incomplete: [...problems] } : {}) };
  });
  const result = {
    ...start,
    measurement_seconds: (performance.now() - measurementStart) / 1000,
    files,
    directories,
    ...(restored !== undefined ? { restore_seconds: (restored - Date.parse(start.started)) / 1000 } : {}),
    finished: new Date().toISOString(),
    elapsed_seconds: (Date.now() - Date.parse(start.started)) / 1000,
    groups,
  };
  writeFileSync(path, JSON.stringify(result, null, 2) + "\n");
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      [
        "\n## Cache footprint",
        "",
        "Elapsed time includes restore, setup, and checks; sizes are retained uncompressed file bytes.",
        "",
        ...(result.restore_seconds === undefined ? [] : ["Restore: " + String(result.restore_seconds) + " s.", ""]),
        "Measurement: " +
          result.measurement_seconds.toFixed(3) +
          " s for " +
          String(files) +
          " files in " +
          String(directories) +
          " directories.",
        "",
        "| Cache | Restore | Bytes |",
        "| --- | --- | ---: |",
        ...groups.map(
          (group) =>
            `| ${group.name} | ${group.restore} | ${String(group.bytes)}${group.incomplete ? " (partial: " + group.incomplete.join(", ") + ")" : ""} |`,
        ),
        "",
      ].join("\n"),
    );
} else throw new Error("select start, restored, or finish");
