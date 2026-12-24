import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readBoundedFile } from "../runtime/file-reads.js";
import { ownedPath } from "../runtime/paths.js";
import { record, records, required, string, strings } from "../runtime/values.mjs";

export const opamMetadataLimit = 4 * 1024 ** 2;
const manifestPattern = /^[A-Za-z0-9][A-Za-z0-9_+-]*\.opam$/;
const packageNamePattern = /^[A-Za-z0-9][A-Za-z0-9_+-]*$/;
const packageVersionPattern = /^[A-Za-z0-9][A-Za-z0-9._+~-]*$/;
export const compilerPattern = /^\d+\.\d+\.\d+$/;

export interface LockedPackage {
  name: string;
  version: string;
}

export function opamPackageIdentity({ name, version }: LockedPackage) {
  return `${name}.${version}`;
}

export function opamText(file: string) {
  return readBoundedFile(file, opamMetadataLimit, "opam metadata").toString("utf8");
}

export function opamDigest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function opamRepositoryPin(commit: string, sha256: string) {
  if (!/^[a-f0-9]{40}$/.test(commit) || !/^[a-f0-9]{64}$/.test(sha256))
    throw new Error("Pin the exact opam repository commit and archive SHA-256");
  return { commit, url: `https://github.com/ocaml/opam-repository/archive/${commit}.tar.gz`, sha256 };
}

function dependencyList(content: string) {
  // Package descriptions may contain apparent fields inside multiline quoted text.
  const tokens = content.matchAll(
    /"""(?:\\[\s\S]|(?!""")[\s\S])*"""|"(?:\\[\s\S]|[^"\\])*"|#[^\r\n]*|[A-Za-z][A-Za-z0-9_-]*\s*:|[[\]{}]/g,
  );
  let depth = 0;
  let declaration: number | undefined;
  let opening: number | undefined;
  for (const match of tokens) {
    const [token] = match;
    const index = match.index;
    if (depth === 0 && /^depends\s*:$/.test(token)) declaration = index;
    else if (declaration !== undefined && opening === undefined && !token.startsWith("#")) {
      if (token !== "[") throw new Error("The opam depends field must contain a dependency list");
      opening = index;
    }
    if (token === "[" || token === "{") depth++;
    if (token === "]" || token === "}") depth--;
    if (declaration !== undefined && opening !== undefined && depth === 0)
      return { start: declaration, end: index + 1, body: content.slice(opening + 1, index) };
  }
  if (declaration !== undefined) throw new Error("The opam dependency list is incomplete");
  return undefined;
}

export function readOpamLock(root: string, name: string) {
  const content = opamText(ownedPath(root, name));
  const block = dependencyList(content)?.body.replace(/#[^\r\n]*/g, "");
  if (!block) throw new Error(`${name}: expected a complete exact opam depends list`);
  const exact = /"([^"]+)"\s+\{\s*=\s*"([^"]+)"\s*\}/g;
  if (block.replace(exact, "").trim()) throw new Error(`${name}: expected exact versions for all locked packages`);
  const packages = [...block.matchAll(exact)].map((dependency) => {
    const namePart = dependency[1] ?? "";
    const version = dependency[2] ?? "";
    if (!packageNamePattern.test(namePart) || !packageVersionPattern.test(version))
      throw new Error(`${name}: invalid locked package identifier ${dependency[0]}`);
    return { name: namePart, version };
  });
  if (!packages.length || new Set(packages.map(({ name }) => name)).size !== packages.length)
    throw new Error(`${name}: incomplete or duplicate locked packages`);
  return { packages, hash: opamDigest(content) };
}

export function readOpamProject(root: string, refresh = false) {
  const path = ownedPath(root, "opam-repository.json");
  const metadata = opamText(path);
  const data = record(JSON.parse(metadata), path);
  if (data.schema_version !== 1) throw new Error(`${path}: unsupported schema version`);
  const manifest = string(data.manifest, `${path}: missing manifest`);
  if (!manifestPattern.test(manifest)) throw new Error(`${path}: invalid opam manifest name`);
  const manifestHash = opamDigest(opamText(ownedPath(root, manifest)));
  if (!refresh && manifestHash !== data.manifest_sha256)
    throw new Error(`${manifest} has changed. Refresh the frozen opam solutions before preparing this project.`);
  const repository = record(data.repository, `${path}: missing repository`);
  const commit = string(repository.commit, `${path}: missing repository commit`);
  const url = string(repository.url, `${path}: missing repository archive`);
  const sha256 = string(repository.sha256, `${path}: missing repository archive digest`);
  if (url !== opamRepositoryPin(commit, sha256).url)
    throw new Error(`${path}: expected an immutable opam repository archive and SHA-256`);
  const profiles = records(data.profiles, `${path}: missing locked profiles`).map((profile) => {
    const compiler = string(profile.compiler, `${path}: missing profile compiler`);
    const targets = strings(profile.targets, `${path}: missing profile targets`);
    const lock = string(profile.lock, `${path}: missing profile lock`);
    if (
      !compilerPattern.test(compiler) ||
      !targets.length ||
      targets.some((target) => !["linux-x64", "linux-arm64", "darwin-arm64", "win32-x64"].includes(target)) ||
      !lock.startsWith(`${manifest}.locked`) ||
      !/^[A-Za-z0-9._+-]+$/.test(lock)
    )
      throw new Error(`${path}: invalid locked compiler profile`);
    return { compiler, targets, lock };
  });
  const pairs = profiles.flatMap(({ compiler, targets }) => targets.map((target) => `${compiler}/${target}`));
  if ((!pairs.length && !refresh) || new Set(pairs).size !== pairs.length)
    throw new Error(`${path}: missing or ambiguous compiler targets`);
  return { manifest, manifestHash, repository: { commit, url, sha256 }, profiles, metadata };
}

export function ocamlLockedPackages(root: string): LockedPackage[] {
  const { profiles } = readOpamProject(root);
  return [
    ...new Map(
      profiles.flatMap(({ lock }) => readOpamLock(root, lock).packages).map((pkg) => [opamPackageIdentity(pkg), pkg]),
    ).values(),
  ];
}

export interface SourceDigest {
  algorithm: "sha256" | "sha512";
  value: string;
}
export interface PackageSource {
  url: string;
  mirrors: string[];
  checksum: SourceDigest;
}

// The selected recipe bytes come from the verified snapshot. Read only the
// supported HTTPS archive declarations and let opam interpret the recipes.
export function opamPackageSources(recipe: string): PackageSource[] {
  return [...recipe.matchAll(/^(?:url|extra-source\s+"[^"\r\n]+")\s*\{([^}]*)\}/gm)].map((match) => {
    const block = match[1] ?? "";
    const url = /^\s*(?:src|archive)\s*:\s*"(https:\/\/[^"\s]+)"/m.exec(block)?.[1];
    const checksums = /^\s*checksum\s*:\s*(?:"([^"]+)"|\[([^\]]+)\])/m.exec(block);
    const checksumValues = checksums?.[1]
      ? [checksums[1]]
      : [...(checksums?.[2] ?? "").matchAll(/"([^"]+)"/g)].map((value) => value[1]);
    const sha512 = checksumValues.find((value) => /^sha512=[a-f0-9]{128}$/.test(value ?? ""));
    const sha256 = checksumValues.find((value) => /^sha256=[a-f0-9]{64}$/.test(value ?? ""));
    if (!url || !(sha512 ?? sha256)) throw new Error("opam archives require HTTPS and a strong source checksum");
    const checksum: SourceDigest = sha512
      ? { algorithm: "sha512", value: sha512.slice(7) }
      : { algorithm: "sha256", value: required(sha256, "Missing source checksum").slice(7) };
    const mirrors = /^\s*mirrors\s*:\s*\[([^\]]+)\]/m.exec(block)?.[1] ?? "";
    const backups = [...mirrors.matchAll(/"(https:\/\/[^"\s]+)"/g)].flatMap((entry) => (entry[1] ? [entry[1]] : []));
    const mirror = `https://opam.ocaml.org/cache/${checksum.algorithm}/${checksum.value.slice(0, 2)}/${checksum.value}`;
    return { url: mirror, mirrors: [url, ...backups], checksum };
  });
}

export function opamProjectManifests(root: string): string[] {
  if (!lstatSync(join(root, "dune-project"), { throwIfNoEntry: false })?.isFile()) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isFile() && manifestPattern.test(entry.name))
    .map((entry) => entry.name)
    .sort();
}

export function opamBuildInputs(root: string): string[] {
  return [
    ".ocaml-version",
    "dune-project",
    "opam-repository.json",
    ...readdirSync(root, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isFile() && /^[A-Za-z0-9][A-Za-z0-9_+-]*\.opam(?:\.locked(?:\.[A-Za-z0-9._+-]+)?)?$/.test(entry.name),
      )
      .map((entry) => entry.name),
  ];
}

export function readOpamPlan(file: string) {
  const plan = record(JSON.parse(opamText(file)), "Invalid opam solver plan");
  const requested = strings(record(plan.request, "Invalid opam solver request").install, "Invalid opam requests");
  const proposed = records(plan.solution ?? [], "Invalid opam solver solution").map((operation) => {
    const entry = record(operation.install, "Unexpected action in the opam solver solution");
    const name = string(entry.name, "Missing package name");
    const version = string(entry.version, "Missing package version");
    if (!packageNamePattern.test(name) || !packageVersionPattern.test(version))
      throw new Error("Invalid solved opam package");
    return { name, version };
  });
  return { requested, proposed };
}

export function opamManifestPlan(file: string): LockedPackage[] {
  const { requested, proposed } = readOpamPlan(file);
  const [manifestRequest] = requested;
  if (requested.length !== 1 || !manifestRequest?.startsWith("deps-of-"))
    throw new Error("opam did not resolve the project as a dependency-only package");
  return proposed.filter((pkg) => opamPackageIdentity(pkg) !== manifestRequest);
}

export function freezeOpamManifest(manifest: string, packages: readonly LockedPackage[]): string {
  const exact = packages
    .map(({ name, version }) => `  "${name}" {= "${version}"}`)
    .sort()
    .join("\n");
  const dependencies = `depends: [\n${exact}\n]`;
  const field = dependencyList(manifest);
  if (field) return manifest.slice(0, field.start) + dependencies + manifest.slice(field.end);
  return `${manifest.trimEnd()}\n\n${dependencies}\n`;
}
