import { gemPublisherFile } from "../../../src/core/execution/environments/managed/managed-check-inputs.mjs";
import { isCompilerFamily } from "../../../src/core/toolchains/compiler-catalog.mjs";
import { parse, type TomlTable } from "smol-toml";
import { editToml } from "../../../src/core/configuration/toml-edit.js";
import {
  AgentReviewKind,
  proposedAgentReview,
  recordAgentReview,
  reviewIdentity,
} from "../../../src/core/review/agent-review.js";
import { approveReview } from "../../../src/core/review/review-approval.js";
import { proposedReview } from "../../../src/core/review/review-service.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, existsSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** The runnable starter and the adopted fixture share the shipped metadata. Only
 * journeys that exercise an extra capability need a per-language exception. */
interface ConsumerStarter {
  path: string;
  before: string;
  after: string;
  compiler?: true;
  excludedTool?: string;
  verifyRelocation?: true;
  policyFile?: string;
  cLocale?: true;
  standaloneGate?: true;
}

export const consumerStarters: Record<string, ConsumerStarter> = {
  typescript: { path: "src/arithmetic.ts", before: "total + value", after: "total - value" },
  javascript: { path: "src/arithmetic.js", before: "total + value", after: "total - value" },
  java: { path: "src/main/java/org/example/workbench/Count.java", before: "count++;", after: "count--;" },
  rust: {
    excludedTool: "miri",
    path: "src/lib.rs",
    before: "left.checked_add(right)",
    after: "left.checked_sub(right)",
  },
  python: {
    path: "src/workbench_python_reference/arithmetic.py",
    before: "return left + right",
    after: "return left - right",
  },
  c: {
    compiler: true,
    path: "src/count.c",
    before: "count += data[index] == needle ? 1U : 0U;",
    after: "count += data[index] == needle ? 0U : 1U;",
  },
  cpp: {
    compiler: true,
    path: "src/count.cpp",
    before: "std::ranges::count(data, needle)",
    after: "std::ranges::count(data, needle) + 1",
  },
  racket: {
    path: "lib/count.rkt",
    before: "(~> text (string-split whitespace) length)",
    after: "(~> text (string-split whitespace) length add1)",
  },
  ocaml: {
    verifyRelocation: true,
    path: "lib/workbench_count.ml",
    before: "(count + 1, true)",
    after: "(count + 2, true)",
  },
  zig: { verifyRelocation: true, path: "src/root.zig", before: "total += 1;", after: "total += 2;" },
  nim: {
    verifyRelocation: true,
    path: "src/workbench_count.nim",
    before: "inc result.words",
    after: "inc result.words, 2",
  },
  haskell: {
    path: "src/Workbench/Count.hs",
    before: "countWords = length . wordsBy isSpace",
    after: "countWords = (+ 1) . length . wordsBy isSpace",
  },
  elixir: {
    path: "lib/workbench_count.ex",
    before: "text |> String.split() |> length()",
    after: "text |> String.split() |> Enum.drop(1) |> length()",
  },
  go: {
    standaloneGate: true,
    path: "count.go",
    before: "return bytes.Count(data, []byte{needle})",
    after: "return bytes.Count(data, []byte{needle}) + 1",
  },
  ruby: {
    policyFile: gemPublisherFile,
    cLocale: true,
    path: "lib/workbench_ruby_reference.rb",
    before: "values.sum",
    after: "-values.sum",
  },
  perl: {
    path: "lib/Workbench/Count.pm",
    before: "scalar @{$items}",
    after: "1 + scalar @{$items}",
  },
  lua: { compiler: true, path: "src/count.lua", before: "words = words + 1", after: "words = words - 1" },
  kotlin: {
    path: "src/main/kotlin/org/example/workbench/Count.kt",
    before: "arguments.sumOf",
    after: "-arguments.sumOf",
  },
  raku: { path: "lib/Workbench/Count.rakumod", before: "$value.elems", after: "$value.elems + 1" },
  php: { path: "src/Arithmetic.php", before: "return array_sum($values);", after: "return -array_sum($values);" },
};

export function consumerFault(language: string, project: string): { path: string; original: string; broken: string } {
  const fault = consumerStarters[language];
  assert.ok(fault, `${language}: add an integration fault for the new language`);
  const path = join(project, fault.path),
    original = readFileSync(path, "utf8");
  assert.equal(original.split(fault.before).length, 2, `${language}: expected exactly one fault location`);
  return { path, original, broken: original.replace(fault.before, fault.after) };
}

export function consumerSnapshot(project: string, paths: string[]): Record<string, string> {
  return Object.fromEntries(
    paths.map((path) => [
      path,
      createHash("sha256")
        .update(readFileSync(join(project, path)))
        .digest("hex"),
    ]),
  );
}

/** Applies only to disposable consumer fixtures; ordinary adoption retains the project's existing policy. */
export function configureConsumerCompiler(
  project: string,
  distribution: string,
  compiler: import("../../../src/core/toolchains/compiler-catalog.mjs").CompilerFamily,
): void {
  const file = join(project, "workbench/projects.toml"),
    contents = readFileSync(file, "utf8");
  const registry = parse(contents);
  for (const raw of (registry.language_root as Record<string, unknown>[] | undefined) ?? []) {
    if (typeof raw.language !== "string" || !consumerStarters[raw.language]?.compiler) continue;
    if (raw.compilers === undefined) {
      const template = parse(
        readFileSync(join(distribution, `languages/${raw.language}/config.toml`), "utf8"),
      ).starter_root;
      assert.ok(template && typeof template === "object" && !Array.isArray(template));
      Object.assign(raw, template);
    }
    raw.compiler = compiler;
  }
  writeFileSync(file, editToml(contents, registry));
}

/** Runs in a child with the fixture's explicit environment, never by replacing the parent's process.env. */
export function approveConsumerFixture(project: string, fixtureCharter: string): void {
  assert.ok(
    existsSync(join(project, ".workbench-consumer-fixture")),
    "Receipt creation requires an owned disposable fixture",
  );
  assert.equal(
    readFileSync(join(project, "workbench/CHARTER.md"), "utf8"),
    readFileSync(fixtureCharter, "utf8"),
    "Fixture charter must match the shipped human-written test charter",
  );
  approveReview(project, proposedReview(project).digest, true);
  const staged = { staged: true };
  const review = proposedAgentReview(project, AgentReviewKind.Changes, staged);
  recordAgentReview(project, AgentReviewKind.Changes, staged, {
    expected: reviewIdentity(review),
    summary: "Disposable starter fixture for testing Git hooks",
    verification: "Verified fixture ownership and the shipped charter",
  });
}

/** Preserve the adopted custom check while adding the real shipped application suite to the disposable fixture. */
export function installedStarter(distribution: string, language: string) {
  const fixture = consumerStarters[language];
  assert.ok(fixture, `Missing consumer starter for ${language}`);
  const metadata = parse(readFileSync(join(distribution, `languages/${language}/config.toml`), "utf8")) as {
    reference: string;
    starter: string[];
  };
  const assets = metadata.starter.filter((file) => !file.startsWith("workbench/"));
  assert.ok(assets.includes(fixture.path), `${language}: faulty source must be a starter asset`);
  return { language, fixture, assets, reference: join(distribution, metadata.reference) };
}

export function enableAdoptedApplicationChecks(
  project: string,
  distribution: string,
  starter: ReturnType<typeof installedStarter>,
): void {
  const { language, reference, fixture } = starter;
  mkdirSync(join(project, "workbench"), { recursive: true });
  for (const path of ["workbench/quality.json", ...(fixture.policyFile ? [fixture.policyFile] : [])]) {
    const policy = join(reference, path);
    if (existsSync(policy)) cpSync(policy, join(project, path));
  }
  const path = join(project, "workbench/automation.toml"),
    contents = readFileSync(path, "utf8"),
    automation = parse(contents);
  automation.check_suite = [...((automation.check_suite as TomlTable[] | undefined) ?? []), { language, path: "." }];
  writeFileSync(path, editToml(contents, automation));
  if (fixture.compiler) {
    const registry = parse(readFileSync(join(project, "workbench/projects.toml"), "utf8"));
    const entry = (registry.language_root as Record<string, unknown>[]).find((entry) => entry.language === language);
    const compiler = entry?.compiler;
    configureConsumerCompiler(project, distribution, isCompilerFamily(compiler) ? compiler : "clang");
  }
}
