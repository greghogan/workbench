import { assertGradleChecksums, mavenChecksums } from "../../../toolchains/maven/maven-lock.mjs";
import { required, record, records, string, strings, stringRecord } from "../../../runtime/values.mjs";
import { sha256Integrity, dependencyInputHash } from "../../../toolchains/dependency-identity.mjs";
import { type ManagedSource, managedSource, managedDeclaration } from "./managed-source-contract.mjs";
export interface PackagePlatform {
  os?: string[];
  cpu?: string[];
  libc?: string[];
}
export interface NpmLockedPackage extends PackagePlatform {
  resolution?: { tarball?: string; integrity?: string };
}
export interface NpmLock {
  packages?: Record<string, NpmLockedPackage>;
}
export interface BootstrapPackage extends PackagePlatform {
  version: string;
  resolved: string;
  integrity: string;
}
export interface ManagedBootstrap {
  schema_version: number;
  package_json: unknown;
  package_lock: { packages: Record<string, BootstrapPackage> };
  proofs: unknown[];
}
import type { BinaryLike } from "crypto";

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseToml } from "../../../configuration/runtime-parsers.mjs";
import { pnpmPackages, pnpmIdentity } from "../../../toolchains/pnpm-lock.mjs";
import {
  rakuArchiveDestination,
  rakuArchiveIntegrity,
  rakuInputFiles,
  rakuLockFile,
  readRakuLock,
} from "../../../toolchains/raku-lock.mjs";
import {
  racketArchiveDestination,
  racketInputs,
  racketLockFile,
  readRacketLock,
} from "../../../toolchains/racket-lock.mjs";
import { cpanInputFiles, cpanLockFile, readCpanLock } from "../../../toolchains/cpan-lock.mjs";
import {
  luaArchiveDestination,
  luaInputFiles,
  luaLockFile,
  luaRockspecDestination,
  readLuaArchives,
} from "../../../toolchains/lua-lock.mjs";

function packagePlatform(value: Record<string, unknown>): PackagePlatform {
  return Object.fromEntries(
    ["os", "cpu", "libc"].flatMap((key) =>
      value[key] === undefined ? [] : [[key, strings(value[key], "Invalid package platform")]],
    ),
  );
}

export function readNpmLock(value: unknown): NpmLock {
  const document = record(value, "Invalid npm lock document");
  return {
    packages: Object.fromEntries(
      Object.entries(record(document.packages ?? {}, "Invalid npm lock packages")).map(([name, raw]) => {
        const entry = record(raw, "Invalid npm lock package");
        const resolution =
          entry.resolution === undefined ? undefined : record(entry.resolution, "Invalid package resolution");
        return [
          name,
          {
            ...packagePlatform(entry),
            ...(resolution
              ? {
                  resolution: {
                    ...(resolution.tarball === undefined
                      ? {}
                      : { tarball: string(resolution.tarball, "Invalid package tarball") }),
                    ...(resolution.integrity === undefined
                      ? {}
                      : { integrity: string(resolution.integrity, "Invalid package integrity") }),
                  },
                }
              : {}),
          },
        ];
      }),
    ),
  };
}

const sha256 = (bytes: BinaryLike) => createHash("sha256").update(bytes).digest("hex");
const text = (root: string, name: string) => readFileSync(join(root, name), "utf8");

function artifact(url: string, hash: unknown, destination: string, platforms?: string[]) {
  return managedSource({ url, hash, destination, ...(platforms ? { platforms } : {}) });
}

function platforms(entry: PackagePlatform) {
  const accepts = (values: string[] | undefined, selected: string) =>
    !values ||
    (!values.includes(`!${selected}`) &&
      (!values.some((value) => !value.startsWith("!")) || values.includes(selected)));
  return ["x64", "arm64"]
    .filter((arch) => accepts(entry.os, "linux") && accepts(entry.cpu, arch) && accepts(entry.libc, "glibc"))
    .map((arch) => `linux-${arch}`);
}

export function npmCheckInputs(root: string) {
  const packages = readNpmLock({ packages: pnpmPackages(text(root, "pnpm-lock.yaml")) }).packages ?? {};
  return Object.entries(packages).flatMap(([key, entry]) => {
    const selected = platforms(entry);
    if (!selected.length) return [];
    const { name, version } = pnpmIdentity(key);
    if (!/^[A-Za-z0-9.+_-]+$/.test(version) || !/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name))
      throw new Error(`Unsupported locked npm source: ${key}`);
    const url =
      entry.resolution?.tarball ??
      `https://registry.npmjs.org/${name}/-/${String(name.split("/").at(-1))}-${version}.tgz`;
    return [artifact(url, entry.resolution?.integrity, `npm/${name.replaceAll("/", "-")}-${version}.tgz`, selected)];
  });
}

const gradleVerification = "gradle/verification-metadata.xml";

export function mavenCheckInputs(root: string) {
  const checksums = mavenChecksums(text(root, ".mvn/checksums/checksums.sha256"));
  if (existsSync(join(root, gradleVerification))) assertGradleChecksums(text(root, gradleVerification), checksums);
  const originsFile = ".mvn/checksums/origins.json";
  const origins = existsSync(join(root, originsFile))
    ? stringRecord(JSON.parse(text(root, originsFile)), "Invalid Maven artifact origins")
    : {};
  for (const [path, origin] of Object.entries(origins)) {
    if (!checksums.has(path) || !new URL(origin).pathname.endsWith("/" + path))
      throw new Error(`Maven origin does not match a locked artifact: ${path}`);
  }
  return Array.from(checksums, ([path, digest]) =>
    artifact(
      origins[path] ?? `https://maven-central.storage-download.googleapis.com/maven2/${path}`,
      sha256Integrity(digest),
      `maven/${path}`,
    ),
  );
}

export function rubyLockChecksums(root: string) {
  const lock = text(root, "Gemfile.lock").replaceAll("\r\n", "\n");
  const section = /(?:^|\n)CHECKSUMS\n([\s\S]*?)(?=\n[A-Z]|$)/.exec(lock)?.[1];
  if (section === undefined) throw new Error("Prepared gems require the lock's CHECKSUMS section");
  return [...section.matchAll(/^ {2}([A-Za-z0-9._-]+) \(([A-Za-z0-9._-]+)\) sha256=([a-f0-9]{64})$/gm)].map((match) => {
    const version = required(match[2], "Missing gem version");
    return {
      archive: `${String(match[1])}-${version}.gem`,
      version,
      checksum: required(match[3], "Missing gem checksum"),
    };
  });
}

export function lockedBundlerVersion(root: string): string | undefined {
  return /(?:^|\r?\n)BUNDLED WITH\r?\n +([0-9]+(?:\.[0-9]+){2})\s*$/.exec(text(root, "Gemfile.lock"))?.[1];
}

export function verifyBundlerChecksum(root: string, version: string, sha256: string): void {
  if (!/^CHECKSUMS\r?$/m.test(text(root, "Gemfile.lock"))) return;
  const selected = rubyLockChecksums(root).find(({ archive }) => archive === `bundler-${version}.gem`);
  if (selected && selected.checksum !== sha256)
    throw new Error(`Gemfile.lock: Bundler ${version} checksum differs from the trusted bootstrap`);
}

export const gemPublisherFile = "workbench/gem-publishers.json";
export const gemAttestationUrl = (archive: string) =>
  `https://rubygems.org/api/v1/attestations/${archive.slice(0, -4)}.json`;

export function gemPublishers(root: string): Map<string, { publisher: string; proof_sha256: string; bundle?: string }> {
  if (!existsSync(join(root, gemPublisherFile))) return new Map();
  return new Map(
    Object.entries(record(JSON.parse(text(root, gemPublisherFile)), "Invalid gem publishers")).map(([name, value]) => {
      const entry = record(value, "Invalid gem publisher entry");
      const publisher = string(entry.publisher, "Missing gem publisher");
      const proof = string(entry.proof_sha256, "Missing RubyGems proof digest");
      if (!/^https:\/\/github\.com\/[^\s]+$/.test(publisher) || !/^[a-f0-9]{64}$/.test(proof))
        throw new Error(`Invalid publisher or proof digest for ${name}`);
      const bundle =
        entry.bundle === undefined
          ? undefined
          : JSON.stringify(record(entry.bundle, "Invalid RubyGems attestation bundle"));
      if (bundle !== undefined && sha256(bundle) !== proof)
        throw new Error(`Retained RubyGems attestation does not match its digest for ${name}`);
      return [name, { publisher, proof_sha256: proof, ...(bundle === undefined ? {} : { bundle }) }];
    }),
  );
}

/** Registry queries must never send private, Git or path dependency names to RubyGems. */
export function publicGemArchives(root: string): Set<string> {
  const found = new Set<string>();
  for (const section of text(root, "Gemfile.lock")
    .replaceAll("\r\n", "\n")
    .split(/^(?=[A-Z])/m)) {
    if (!section.startsWith("GEM\n")) continue;
    const remotes = [...section.matchAll(/^ {2}remote: (.+)$/gm)];
    if (remotes.length > 1 && remotes.some((m) => /^https:\/\/rubygems\.org\/?$/.test(m[1] ?? "")))
      throw new Error("The lock must distinguish RubyGems from other registries before verifying its publishers");
    if (remotes.length !== 1 || !/^https:\/\/rubygems\.org\/?$/.test(remotes[0]?.[1] ?? "")) continue;
    for (const match of section.matchAll(/^ {4}([A-Za-z0-9._-]+) \(([A-Za-z0-9._-]+)\)$/gm))
      found.add(`${String(match[1])}-${String(match[2])}.gem`);
  }
  return found;
}

export function rubyManagedPlatforms(version: string) {
  const platform = version.replace(/^[0-9]+(?:\.[0-9]+)*(?:\.pre\.[0-9]+)?/, "");
  return !platform
    ? ["linux-x64", "linux-arm64"]
    : platform === "-x86_64-linux-gnu"
      ? ["linux-x64"]
      : platform === "-aarch64-linux-gnu"
        ? ["linux-arm64"]
        : [];
}

export function rubyCheckInputs(root: string) {
  const publishers = gemPublishers(root);
  const publicArchives = publicGemArchives(root);
  // Bundler is in CHECKSUMS and BUNDLED WITH even when it is absent from the project's GEM specs.
  const bootstrap = lockedBundlerVersion(root);
  if (bootstrap) publicArchives.add(`bundler-${bootstrap}.gem`);
  return rubyLockChecksums(root).flatMap(({ archive, version, checksum }) => {
    const selected = rubyManagedPlatforms(version);
    if (!selected.length) return [];
    if (!publicArchives.has(archive)) return [];
    const pin = publishers.get(archive);
    return [
      artifact(`https://rubygems.org/downloads/${archive}`, sha256Integrity(checksum), `gems/${archive}`, selected),
      ...(pin?.bundle === undefined
        ? [
            artifact(
              gemAttestationUrl(archive),
              sha256Integrity(pin?.proof_sha256 ?? sha256("[]")),
              `gem-proofs/${archive}.json`,
              selected,
            ),
          ]
        : []),
    ];
  });
}

export function cargoCheckInputs(root: string) {
  const lock = parseToml(text(root, "Cargo.lock"));
  return records(lock.package, "Invalid Cargo lock packages")
    .filter((entry) => entry.source)
    .map((entry) => {
      if (
        entry.source !== "registry+https://github.com/rust-lang/crates.io-index" ||
        typeof entry.checksum !== "string" ||
        !/^[a-f0-9]{64}$/.test(entry.checksum)
      )
        throw new Error(`Unsupported locked Cargo source: ${String(entry.name)}`);
      const crate = string(entry.name, "Missing crate name"),
        version = string(entry.version, "Missing crate version");
      const name = `${crate}-${version}.crate`;
      return artifact(
        `https://static.crates.io/crates/${crate}/${name}`,
        sha256Integrity(entry.checksum),
        `cargo/${name}`,
      );
    });
}

export function pythonCheckInputs(root: string) {
  const lock = parseToml(text(root, "uv.lock"));
  return records(lock.package, "Invalid Python lock packages").flatMap((entry) =>
    [
      ...(entry.sdist === undefined ? [] : [record(entry.sdist, "Invalid source distribution")]),
      ...records(entry.wheels ?? [], "Invalid locked wheels"),
    ].flatMap((value) => {
      const file = {
        url: string(value.url, "Invalid Python artifact URL"),
        hash: string(value.hash, "Invalid Python artifact hash"),
      };
      const name = basename(new URL(file.url).pathname);
      const selected =
        !name.endsWith(".whl") || name.endsWith("-any.whl")
          ? ["linux-x64", "linux-arm64"]
          : ["x64", "arm64"]
              .filter((arch) => new RegExp(`manylinux[^/]*${arch === "x64" ? "x86_64" : "aarch64"}`).test(name))
              .map((arch) => `linux-${arch}`);
      if (!selected.length) return [];
      if (!/^sha256:[a-f0-9]{64}$/.test(file.hash)) throw new Error(`Invalid locked Python integrity: ${name}`);
      return [artifact(file.url, sha256Integrity(file.hash.slice(7)), `python/${name}`, selected)];
    }),
  );
}

export function composerCheckInputs(root: string) {
  return [".", "tools", "tools/compat"].flatMap((directory) => {
    const base = join(root, directory);
    if (!existsSync(join(base, "composer.lock"))) return [];
    const lock = record(JSON.parse(text(base, "composer.lock")), "Invalid Composer lock");
    const checksums = stringRecord(JSON.parse(text(base, ".composer/checksums.json")), "Invalid Composer checksums");
    return [
      ...records(lock.packages, "Invalid Composer packages"),
      ...records(lock["packages-dev"], "Invalid Composer dev packages"),
    ]
      .map((entry) => ({ entry, dist: record(entry.dist, "Missing Composer distribution") }))
      .filter(({ dist }) => dist.type !== "path")
      .map(({ entry, dist }) => ({
        name: string(entry.name, "Missing Composer package name"),
        version: string(entry.version, "Missing Composer package version"),
        dist,
      }))
      .map((entry) => {
        const reference =
          entry.dist.reference === undefined || entry.dist.reference === null
            ? ""
            : string(entry.dist.reference, "Invalid distribution reference");
        const key = `${entry.name}@${entry.version}#${reference}`;
        const digest = checksums[key];
        if (!digest || !/^[a-f0-9]{64}$/.test(digest)) throw new Error(`Missing reviewed Composer integrity: ${key}`);
        return artifact(
          string(entry.dist.url, "Invalid Composer URL"),
          sha256Integrity(digest),
          `composer/${directory === "." ? "application" : directory}/${entry.name}/${digest}.zip`,
        );
      });
  });
}

interface ManagedExtraInputOverride {
  inventory: Buffer;
  sourceBytes: ReadonlyMap<string, Buffer>;
}

/** A builder consumes these dependency identities; dependency resolution stays in the language's lock. */
export function managedCheckInputs(root: string, registryBytes?: Buffer, proposedExtra?: ManagedExtraInputOverride) {
  const inputs: ManagedSource[] = [];
  const sourceHashes: Record<string, string> = {};
  for (const [file, generate, sources] of [
    [
      "pnpm-lock.yaml",
      npmCheckInputs,
      ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".pnpmfile.cjs", ".npmrc"],
    ],
    [
      racketLockFile,
      (root: string) =>
        readRacketLock(root)
          .filter(({ platforms }) => !platforms || platforms.some((platform) => platform.startsWith("linux-")))
          .map((entry) =>
            artifact(
              entry.url,
              sha256Integrity(entry.sha256),
              racketArchiveDestination(entry),
              entry.platforms?.filter((platform) => platform.startsWith("linux-")),
            ),
          ),
      racketInputs,
    ],
    ["Cargo.lock", cargoCheckInputs, ["Cargo.toml", "Cargo.lock"]],
    ["uv.lock", pythonCheckInputs, ["pyproject.toml", "uv.lock"]],
    ["Gemfile.lock", rubyCheckInputs, ["Gemfile", "Gemfile.lock", gemPublisherFile]],
    [
      cpanLockFile,
      (root: string) =>
        [...readCpanLock(root).archives].map(([path, entry]) =>
          artifact(entry.url, sha256Integrity(entry.sha256), `cpan/${path}`),
        ),
      cpanInputFiles,
    ],
    [
      rakuLockFile,
      (root: string) =>
        readRakuLock(root).map((entry) =>
          artifact(entry.url, rakuArchiveIntegrity(entry), rakuArchiveDestination(entry)),
        ),
      rakuInputFiles,
    ],
    [
      luaLockFile,
      (root: string) =>
        readLuaArchives(root).flatMap((archive) => [
          artifact(archive.url, sha256Integrity(archive.sha256), luaArchiveDestination(archive)),
          ...(archive.rockspec
            ? [
                artifact(
                  archive.rockspec.url,
                  sha256Integrity(archive.rockspec.sha256),
                  luaRockspecDestination(archive),
                ),
              ]
            : []),
          ...(archive.signature
            ? [
                artifact(
                  archive.signature.url,
                  sha256Integrity(archive.signature.sha256),
                  luaArchiveDestination(archive) + ".sig",
                ),
              ]
            : []),
        ]),
      luaInputFiles,
    ],
    [
      ".mvn/checksums/checksums.sha256",
      mavenCheckInputs,
      ["pom.xml", ".mvn/checksums/checksums.sha256", ".mvn/checksums/origins.json", gradleVerification],
    ],
    [
      "composer.lock",
      composerCheckInputs,
      [
        "composer.json",
        "composer.lock",
        ".composer/checksums.json",
        "tools/composer.json",
        "tools/composer.lock",
        "tools/.composer/checksums.json",
        "tools/compat/composer.json",
        "tools/compat/composer.lock",
        "tools/compat/.composer/checksums.json",
      ],
    ],
  ] as const) {
    if (!existsSync(join(root, file))) continue;
    inputs.push(...generate(root));
    for (const source of sources)
      if (existsSync(join(root, source)))
        sourceHashes[source] = dependencyInputHash(source, readFileSync(join(root, source)));
  }
  const extraFile = join(root, "managed-extra-inputs.json");
  const extraBytes = proposedExtra?.inventory ?? (existsSync(extraFile) ? readFileSync(extraFile) : undefined);
  if (extraBytes) {
    const extra = managedDeclaration(JSON.parse(extraBytes.toString("utf8")));
    sourceHashes["managed-extra-inputs.json"] = sha256(extraBytes);
    if (extra.schema_version !== 1) throw new Error("Unknown managed extra-input schema");
    for (const [file, expected] of Object.entries(extra.source_hashes)) {
      if (
        !file ||
        file.startsWith("/") ||
        file.includes("\\") ||
        file.split("/").some((part) => !part || part === ".." || part === ".")
      )
        throw new Error("Unsafe supplemental source path");
      const source = proposedExtra?.sourceBytes.get(file) ?? readFileSync(join(root, file));
      if (dependencyInputHash(file, source) !== expected) throw new Error(`${file}: refresh derived managed inputs`);
      sourceHashes[file] = expected;
    }
    inputs.push(...extra.inputs.map((entry) => artifact(entry.url, entry.hash, entry.destination, entry.platforms)));
  }
  const bootstrapFile = join(root, "managed-bootstrap.json");
  const registryFile = join(root, "managed-registry.sha256");
  const registry = registryBytes ?? (existsSync(registryFile) ? readFileSync(registryFile) : undefined);
  if (registry) {
    if (!/^[a-f0-9]{64}\n$/.test(registry.toString("utf8"))) throw new Error("Invalid managed npm registry pin");
    sourceHashes["managed-registry.sha256"] = sha256(registry);
  }
  const bootstrap = existsSync(bootstrapFile)
    ? record(JSON.parse(readFileSync(bootstrapFile, "utf8")), "Invalid managed bootstrap")
    : undefined;
  if (bootstrap) {
    if (bootstrap.schema_version !== 1) throw new Error("Unknown managed bootstrap schema");
    sourceHashes["managed-bootstrap.json"] = sha256(readFileSync(bootstrapFile));
    for (const [path, entry] of Object.entries(
      record(record(bootstrap.package_lock, "Invalid bootstrap lock").packages, "Invalid bootstrap packages"),
    )) {
      if (!path) continue;
      const value = record(entry, "Invalid bootstrap package");
      const selected = platforms(packagePlatform(value));
      if (selected.length)
        inputs.push(
          artifact(
            string(value.resolved, "Invalid bootstrap URL"),
            value.integrity,
            `bootstrap/${path.replaceAll("/", "-")}.tgz`,
            selected,
          ),
        );
    }
  }
  const destinations = new Map<string, ManagedSource>();
  for (const entry of inputs) {
    const previous = destinations.get(entry.destination);
    if (previous && JSON.stringify(previous) !== JSON.stringify(entry))
      throw new Error(`Conflicting managed input: ${entry.destination}`);
    destinations.set(entry.destination, entry);
  }
  return managedDeclaration({
    schema_version: 1,
    source_hashes: Object.fromEntries(Object.entries(sourceHashes).sort()),
    ...(bootstrap ? { bootstrap: true } : {}),
    ...(registry ? { registry: true } : {}),
    inputs: [...destinations.values()].sort((a, b) =>
      a.destination < b.destination ? -1 : a.destination > b.destination ? 1 : 0,
    ),
  });
}
