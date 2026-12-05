import { readdirSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { readBoundedFile } from "../app/src/core/runtime/file-reads.ts";
import { record, records, string } from "../app/src/core/runtime/values.mjs";
import { platformQualification, qualificationPlan, readHostedPlan } from "./ci-plan-contract.mts";

export interface ReportOwner {
  producer: string;
  target: string;
  attempt: number;
  workflows: readonly string[];
}
export interface Attempt {
  name: string;
  attempt: number;
  outcome: string;
}
const platformJob = (os: string, arch: string) =>
  (({ macos: "macOS", windows: "Windows", linux: "Linux" })[os] ?? os) + " " + arch;
function nativeTarget(value: unknown) {
  return (
    string(value, "Missing qualification platform")
      .replace(/^darwin-/, "macos-")
      .replace(/^win32-/, "windows-") + "-native"
  );
}

/** An attempted rerun supersedes only its own older uploads. */
function attemptsFor(root: string) {
  const file = join(root, "attempts.json");
  if (!existsSync(file)) return;
  const attempts = new Map<string, Attempt>();
  for (const job of records(
    JSON.parse(readBoundedFile(file, 16 * 1024 ** 2, "job attempts").toString()),
    "Invalid job attempts",
  )) {
    const name = string(job.name, "Missing job"),
      attempt = Number(job.attempt);
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("Invalid job attempt");
    if (attempts.get(name)?.attempt === attempt) throw new Error("Ambiguous hosted job attempt: " + name);
    if ((attempts.get(name)?.attempt ?? 0) < attempt)
      attempts.set(name, { name, attempt, outcome: string(job.outcome, "Missing job outcome") });
  }
  return attempts;
}

interface Artifact {
  path: string;
  attempt: number;
}
interface Producer {
  name: string;
  job?: string;
  jobOutcome?: string;
  reason?: string;
  operation?: string;
  attempt?: number;
  state: "failed" | "missing" | "skipped" | "measured" | "unavailable";
  detail?: string;
  language?: string;
  target?: string;
  inputs?: string[];
  collector?: boolean;
}
function metadata(path: string) {
  return record(
    JSON.parse(readBoundedFile(path, 16 * 1024 ** 2, "CI producer").toString("utf8")),
    "Invalid producer metadata",
  );
}

// Choose an attempt before opening its contents. A failed rerun supersedes its own
// earlier evidence but cannot retire a different shard that did not run again.
export function latestArtifacts(root: string, run: string) {
  const selected = new Map<string, Artifact>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const match = /^(.+)-(\d+)-(\d+)$/.exec(entry.name);
    if (!match?.[1] || match[2] !== run) continue;
    const attempt = Number(match[3]);
    if (!Number.isSafeInteger(attempt) || attempt < 1) throw new Error("Invalid CI attempt: " + entry.name);
    if ((selected.get(match[1])?.attempt ?? 0) < attempt)
      selected.set(match[1], { attempt, path: join(root, entry.name) });
  }
  return selected;
}

export function coverageProducers(
  root: string,
  revision: string,
  run: string,
  references: readonly { reference: string; id: string; omitted: string[] }[] = [],
) {
  const registry = new Map(references.map((item) => [item.reference, item]));
  const artifacts = latestArtifacts(root, run);
  const producers: Producer[] = [];
  const attempts = attemptsFor(root);
  const owners = new Map<string, ReportOwner>();
  const nativePlans = new Map<string, ReturnType<typeof platformQualification>>();
  const paths: string[] = [];
  function retain(path: string, producer: string, target: string | undefined, attempt: number, workflows: string[]) {
    if (!target || owners.has(path)) throw new Error("Missing or ambiguous evidence identity: " + path);
    owners.set(path, { producer, target, attempt, workflows });
    paths.push(path);
  }
  const qualifications: {
    producer: string;
    target: string;
    path: string;
    omitted?: string[];
    id?: string;
    status: string;
    inputs?: string[];
    language?: string;
    operation?: string;
    attempt?: number;
  }[] = [];
  const planned = new Map<string, { roots: string[]; digests: string[] }>();
  const targetIds = new Map<string, Map<string, string>>();
  const workflows = new Map<string, string[]>();
  const expected = new Map<string, Partial<Producer>>();
  const plan = artifacts.get("ci-plan");
  if (plan) {
    const matrix = readHostedPlan(metadata(join(plan.path, "workbench-ci-plan.json")));
    if (matrix.devcontainer.paths.length) {
      expected.set("coverage-devcontainer", {
        target: "linux-x64-devcontainer",
        job: "Configured Dev Container",
        operation: "environment",
      });
      planned.set("coverage-devcontainer", { roots: matrix.devcontainer.paths, digests: [] });
    }
    function digests(images: unknown, profile: string) {
      return records(images ?? [], "Invalid image inventory").flatMap((item) =>
        item.profile === profile && typeof item.inputs === "string" ? [item.inputs] : [],
      );
    }
    for (const { architecture, environment, paths, images } of matrix.environments.include) {
      const key = "coverage-environment-" + environment + "-" + architecture;
      expected.set(key, {
        target: "linux-" + architecture + "-" + environment,
        job:
          (environment === "nix" ? "Nix" : environment === "guix" ? "Guix" : environment) +
          " / Linux " +
          architecture +
          " / All examples",
        operation: "environment",
      });
      planned.set(key, { roots: paths, digests: digests(images, environment === "nix-docker" ? "nix" : environment) });
    }
    for (const { architecture, os, images, paths: platformPaths } of matrix.native.include) {
      const platform = os + "-" + architecture;
      const name = "platform-inputs-" + platform;
      const selection = artifacts.get(name);
      const jobPrefix = platformJob(os, architecture) + " / ";
      nativePlans.set("native-qualification-" + platform, platformQualification({ os, architecture }));
      expected.set("native-qualification-" + platform, {
        target: platform + "-native",
        job: jobPrefix + "Qualify services and signed imports",
      });
      if (!selection) {
        producers.push({ name, state: "missing" });
        for (const path of platformPaths) {
          const reference = registry.get(path);
          qualifications.push({
            producer: name,
            target: platform + "-native",
            path,
            operation: "checks",
            status: "unobserved",
            ...(reference ? { language: reference.id, omitted: reference.omitted } : {}),
          });
        }
        continue;
      }
      const info = metadata(join(selection.path, "plan.json"));
      if (info.revision !== revision || info.os !== os || info.architecture !== architecture)
        throw new Error(name + ": inconsistent plan");
      const assigned = new Set<string>();
      for (const job of records(info.jobs, "Invalid platform jobs")) {
        const targets = records(job.targets, "Missing targets");
        const collector =
          Boolean(job.consumer) ||
          (job.operation === "checks" && targets.some((target) => target.path === "." && target.kind === "native"));
        const inputs = targets.map((target) => string(target.id, "Missing target ID"));
        const key = "coverage-native-" + platform + "-" + string(job.artifact, "Missing operation");
        const roots = targets.flatMap((item) =>
          item.kind === "native" && !item.toolchain ? [string(item.path, "Missing root")] : [],
        );
        if (job.operation === "checks" && roots.length) {
          const ids = new Map<string, string>();
          for (const item of targets)
            if (item.kind === "native" && !item.toolchain) {
              const path = string(item.path, "Missing root");
              if (assigned.has(path) || !platformPaths.includes(path))
                throw new Error(name + ": unexpected or duplicate native root " + path);
              assigned.add(path);
              ids.set(path, string(item.id, "Missing target ID"));
            }
          targetIds.set(key, ids);
          planned.set(key, { roots, digests: digests(images, String(info.profile)) });
        }
        workflows.set(key, [
          ...(job.consumer ? ["consumer-integration"] : []),
          ...(roots.includes(".") && job.operation === "checks" ? ["application-gate", "browser-integration"] : []),
        ]);
        expected.set(key, {
          target: platform + "-native",
          inputs,
          job: jobPrefix + string(job.label, "Missing job label"),
          operation: string(job.operation, "Missing operation"),
          collector,
          ...(typeof job.language === "string" ? { language: job.language } : {}),
        });
      }
      for (const path of platformPaths)
        if (!assigned.has(path)) {
          const reference = registry.get(path);
          qualifications.push({
            producer: name,
            target: platform + "-native",
            path,
            operation: "checks",
            status: "unobserved",
            ...(reference ? { language: reference.id, omitted: reference.omitted } : {}),
          });
        }
    }
  } else producers.push({ name: "ci-plan", state: "missing" });

  for (const [name, identity] of expected) {
    const uploaded = artifacts.get(name);
    const job = identity.job ? attempts?.get(identity.job) : undefined;
    const stale = job && (!uploaded || job.attempt > uploaded.attempt);
    const artifact = stale ? undefined : uploaded;
    const producer: Producer = {
      ...identity,
      name,
      state: "missing",
      ...(job ? { jobOutcome: job.outcome } : {}),
      ...(stale ? { attempt: job.attempt, detail: "No evidence from latest attempt" } : {}),
    };
    const nativePlan = nativePlans.get(name);
    if (nativePlan) {
      const stamp = artifact && join(artifact.path, "native-qualification.json");
      const info = stamp && existsSync(stamp) ? metadata(stamp) : undefined;
      if (
        info &&
        (info.revision !== revision ||
          nativeTarget(info.platform) !== identity.target ||
          String(info.run) !== run ||
          Number(info.attempt) !== artifact?.attempt ||
          typeof info.hosted !== "boolean")
      )
        throw new Error(name + ": wrong qualification revision, platform or attempt");
      const results = records(info?.results ?? [], "Invalid qualification outcomes");
      const plan = qualificationPlan(nativePlan, info?.hosted !== false);
      if (results.some((row) => !plan.some((item) => item.check === row.check)))
        throw new Error("Unknown qualification check");
      for (const { check, expected, applicability } of plan) {
        const matching = results.filter((row) => row.check === check);
        const row = matching[0];
        if (
          matching.length > 1 ||
          (row &&
            (row.expected !== expected ||
              row.applicability !== applicability ||
              !["success", "skipped", "cancelled", "failure", "missing"].includes(String(row.outcome))))
        )
          throw new Error(name + ": invalid qualification for " + check);
        const sub: Producer = {
          ...producer,
          name: name + "-" + check,
          operation: check,
          reason: applicability,
          ...(artifact ? { attempt: artifact.attempt } : {}),
        };
        if (row && artifact) {
          const report = join(artifact.path, "qualification-coverage", check + ".json");
          if (row.outcome !== expected) sub.state = "failed";
          else if (expected === "skipped") sub.state = "skipped";
          else if (existsSync(report) || existsSync(report + ".unavailable.json")) {
            const observed = existsSync(report);
            sub.state = observed ? "measured" : "unavailable";
            retain(observed ? report : report + ".unavailable.json", sub.name, identity.target, artifact.attempt, [
              check === "services" ? "installed-services" : "native-archive",
            ]);
          }
        }
        producers.push(sub);
      }
      continue;
    }
    const selection = planned.get(name);
    if (selection && producer.target) {
      const file = artifact && join(artifact.path, "check-qualification.json");
      const proof = file && existsSync(file) ? metadata(file) : undefined;
      if (
        proof &&
        (proof.revision !== revision ||
          proof.version !== 1 ||
          proof.operation !== identity.operation ||
          proof.run !== run ||
          Number(proof.attempt) !== artifact?.attempt)
      )
        throw new Error(name + ": inconsistent qualification revision, operation or attempt");
      const results = records(proof?.targets ?? [], "Invalid qualification evidence");
      for (const row of results) {
        if (
          typeof row.id !== "string" ||
          !row.id ||
          row.kind !== (identity.operation === "environment" ? "environment" : "native") ||
          !selection.roots.includes(String(row.path)) ||
          row.id !==
            (row.kind === "environment"
              ? [row.kind, row.os, row.architecture, row.environment, row.path]
                  .map((p) => encodeURIComponent(String(p)))
                  .join(":")
              : targetIds.get(name)?.get(String(row.path))) ||
          [row.os, row.architecture, row.environment].join("-") !== producer.target ||
          !["passed", "failed", "not-run"].includes(String(row.status)) ||
          (identity.inputs && !identity.inputs.includes(row.id))
        )
          throw new Error(name + ": unexpected qualification target or result");
      }
      if (new Set(results.map((item) => item.id)).size !== results.length)
        throw new Error(name + ": duplicate qualification target");
      for (const path of selection.roots) {
        const reference = registry.get(path);
        const matches = results.filter(
          (item) =>
            item.path === path &&
            [item.os, item.architecture, item.environment].join("-") === producer.target &&
            (item.kind === "environment" || (item.kind === "native" && identity.inputs?.includes(String(item.id)))),
        );
        const status = !matches.length
          ? "unobserved"
          : matches.some((row) => row.status === "failed")
            ? "failed"
            : matches.every((row) => row.status === "passed")
              ? "passed"
              : "not-run";
        qualifications.push({
          producer: name,
          target: producer.target,
          path,
          status,
          inputs: selection.digests,
          operation: identity.operation ?? "checks",
          ...(reference
            ? { language: reference.id, omitted: reference.omitted }
            : identity.language
              ? { language: identity.language }
              : {}),
          ...(artifact ? { attempt: artifact.attempt } : {}),
          ...(matches.length ? { id: String(matches[0]?.id) } : {}),
        });
      }
    }
    if (!artifact) {
      producers.push(producer);
      continue;
    }
    const { path, attempt } = artifact;
    producer.attempt = attempt;
    const stamp = join(path, "coverage-producer.json");
    if (!existsSync(stamp)) {
      producers.push(producer);
      continue;
    }
    const info = metadata(stamp);
    if (info.revision !== revision) throw new Error(name + ": coverage belongs to a different revision");
    producers.push(producer);
    if ("coverage-" + String(info.name) !== name || String(info.run) !== run || Number(info.attempt) !== attempt)
      throw new Error(name + ": invalid attempt identity");
    if (info.status !== "success") {
      producer.state = "failed";
      continue;
    }
    const reports = readdirSync(path, { recursive: true, encoding: "utf8" })
      .filter((item) =>
        /(?:line-coverage|client-coverage)\.json(?:\.unavailable\.json)?$|(?:^|[/\\])skipped-tests\.json$/.test(item),
      )
      .map((item) => join(path, item));
    for (const file of reports) {
      const allowed = name.startsWith("coverage-environment-")
        ? [identity.target?.endsWith("-guix") ? "guix-managed-store" : "nix-managed-store", "application-gate"]
        : (workflows.get(name) ?? ["application-gate", "browser-integration", "consumer-integration"]);
      retain(file, name, identity.target, attempt, allowed);
    }
    producer.state = reports.some((item) => item.endsWith(".unavailable.json"))
      ? "unavailable"
      : reports.some((item) => !item.endsWith("skipped-tests.json"))
        ? "measured"
        : producer.collector === false
          ? "skipped"
          : "missing";
  }
  for (const [name, item] of artifacts) {
    if (!expected.has(name) && /^(coverage-|native-qualification-)/.test(name))
      producers.push({
        name,
        attempt: item.attempt,
        state: "unavailable",
        detail: "Unassociated evidence in " + relative(root, item.path),
      });
  }
  return {
    paths,
    owners,
    producers,
    qualifications,
    basis: attempts ? "latest attempted jobs where identified" : "latest uploaded evidence",
  };
}
