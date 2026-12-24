import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { nativeHostLanguages, requiresHostSDK } from "../app/src/core/toolchains/native/native-host-requirements.mts";
import { referenceLanguages } from "./reference-languages.mts";
import { readCITargets } from "../app/src/core/execution/ci/support/ci-contract.mjs";

const platforms = [
  ["Native Linux x64", "native", "linux", "x64"],
  ["Native Linux ARM64", "native", "linux", "arm64"],
  ["Native macOS ARM64", "native", "macos", "arm64"],
  ["Native Windows x64", "native", "windows", "x64"],
  ["Nix Linux x64", "nix", "linux", "x64"],
  ["Nix Linux ARM64", "nix", "linux", "arm64"],
  ["Guix Linux x64", "guix", "linux", "x64"],
  ["Guix Linux ARM64", "guix", "linux", "arm64"],
] as const;

const targets = readCITargets(
  JSON.parse(
    execFileSync(process.execPath, ["bin/workbench.mjs", "check", "matrix", "--targets"], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 ** 2,
    }),
  ),
);
const rows = referenceLanguages(process.cwd())
  .map(({ id, name, reference, omitted, roles }) => {
    // Adding a root must keep runner discovery and the installed starter exercise in sync.
    if (requiresHostSDK(id) && !nativeHostLanguages([reference]).includes(id))
      throw new Error(reference + ": host prerequisites cannot identify the language root");
    const actualRoles = new Set<string>();
    const coverageHosts: string[] = [];
    const supported = platforms.map(([label, environment, os, architecture]) => {
      const checks = targets
        .filter(
          (target) =>
            target.path === reference &&
            target.environment === environment &&
            target.os === os &&
            target.architecture === architecture &&
            (target.kind === "environment" || (target.kind === "native" && !target.toolchain)),
        )
        .flatMap((target) => target.checks);
      for (const check of checks) actualRoles.add(check.role);
      if (checks.some((check) => check.role === "coverage")) coverageHosts.push(label);
      return checks.some((check) => check.role === "test" || check.role === "coverage") ? "✅" : "❌";
    });
    for (const role of ["format", "advisory", "coverage"])
      if (roles.has(role) && !actualRoles.has(role))
        throw new Error(name + ": starter declares " + role + " but the reference has no target that exercises it");
    const absent = omitted.filter((role) => !actualRoles.has(role));
    const differences = omitted.filter((role) => actualRoles.has(role));
    if (differences.length)
      console.log(name + ": reference project supplies additional " + differences.join(", ") + " checks.");
    return { name, omitted: absent, coverageHosts, row: [`[${name}](../${reference}/README.md)`, ...supported] };
  })
  .sort((left, right) => left.name.localeCompare(right.name, "en"));
const expected = [["Language", ...platforms.map(([name]) => name)], ...rows.map(({ row }) => row)];
const guide = readFileSync("docs/languages.md", "utf8");
const section = guide.split(/^## Supported languages and platforms\s*$/m)[1]?.split(/^## /m)[0] ?? "";
const table = /^\|[^\r\n]*(?:\r?\n\|[^\r\n]*)*/m.exec(section)?.[0] ?? "";
const actual = table
  .split(/\r?\n/)
  .filter((line) => line.startsWith("|"))
  .map((line) =>
    line
      .split("|")
      .slice(1, -1)
      .map((cell) => cell.trim()),
  )
  .filter((row) => !row.every((cell) => /^:?-+:?$/.test(cell)));
for (let row = 0; row < Math.max(actual.length, expected.length); row++) {
  const cells = expected[row];
  if (JSON.stringify(actual[row]) !== JSON.stringify(cells))
    throw new Error(`docs/languages.md: expected support matrix row ${cells?.join(" | ") ?? "to be removed"}`);
}

// A green platform cell can mean a behavioral check alone. Keep missing roles
// and narrower coverage targets visible without weakening that support claim.
const exceptions = rows.flatMap(({ name, omitted, coverageHosts }) => {
  const notes = omitted.map((role) => "no " + role);
  if (coverageHosts.length && coverageHosts.length !== platforms.length)
    notes.push("coverage on " + coverageHosts.join(", "));
  if (!coverageHosts.length && !omitted.includes("coverage"))
    throw new Error(name + ": declared coverage has no configured target");
  return notes.length ? ["- " + name + ": " + notes.join("; ") + "."] : [];
});
const actualExceptions = section.split("### Check availability")[1]?.match(/^- .+$/gm) ?? [];
if (exceptions.join("\n") !== actualExceptions.join("\n"))
  throw new Error(
    "Update docs/languages.md under Check availability to match the reference checks:\n" + exceptions.join("\n"),
  );
