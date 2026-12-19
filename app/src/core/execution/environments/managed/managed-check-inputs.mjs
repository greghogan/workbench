// Generated from managed-check-inputs.mts; edit the TypeScript source.
import { required, record, records, string, strings, stringRecord } from "../../../runtime/values.mjs";
import { dependencyInputHash } from "../../../toolchains/dependency-identity.mjs";
import { managedSource, managedDeclaration } from "./managed-source-contract.mjs";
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
  readRakuLock
} from "../../../toolchains/raku-lock.mjs";
import { cpanInputFiles, cpanLockFile, readCpanLock } from "../../../toolchains/cpan-lock.mjs";
function packagePlatform(value) {
  return Object.fromEntries(
    ["os", "cpu", "libc"].flatMap(
      (key) => value[key] === void 0 ? [] : [[key, strings(value[key], "Invalid package platform")]]
    )
  );
}
function readNpmLock(value) {
  const document = record(value, "Invalid npm lock document");
  return {
    packages: Object.fromEntries(
      Object.entries(record(document.packages ?? {}, "Invalid npm lock packages")).map(([name, raw]) => {
        const entry = record(raw, "Invalid npm lock package");
        const resolution = entry.resolution === void 0 ? void 0 : record(entry.resolution, "Invalid package resolution");
        return [
          name,
          {
            ...packagePlatform(entry),
            ...resolution ? {
              resolution: {
                ...resolution.tarball === void 0 ? {} : { tarball: string(resolution.tarball, "Invalid package tarball") },
                ...resolution.integrity === void 0 ? {} : { integrity: string(resolution.integrity, "Invalid package integrity") }
              }
            } : {}
          }
        ];
      })
    )
  };
}
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sri = (hex) => `sha256-${Buffer.from(hex, "hex").toString("base64")}`;
const text = (root, name) => readFileSync(join(root, name), "utf8");
function artifact(url, hash, destination, platforms2) {
  return managedSource({ url, hash, destination, ...platforms2 ? { platforms: platforms2 } : {} });
}
function platforms(entry) {
  const accepts = (values, selected) => !values || !values.includes(`!${selected}`) && (!values.some((value) => !value.startsWith("!")) || values.includes(selected));
  return ["x64", "arm64"].filter((arch) => accepts(entry.os, "linux") && accepts(entry.cpu, arch) && accepts(entry.libc, "glibc")).map((arch) => `linux-${arch}`);
}
function npmCheckInputs(root) {
  const packages = readNpmLock({ packages: pnpmPackages(text(root, "pnpm-lock.yaml")) }).packages ?? {};
  return Object.entries(packages).flatMap(([key, entry]) => {
    const selected = platforms(entry);
    if (!selected.length) return [];
    const { name, version } = pnpmIdentity(key);
    if (!/^[A-Za-z0-9.+_-]+$/.test(version) || !/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name))
      throw new Error(`Unsupported locked npm source: ${key}`);
    const url = entry.resolution?.tarball ?? `https://registry.npmjs.org/${name}/-/${String(name.split("/").at(-1))}-${version}.tgz`;
    return [artifact(url, entry.resolution?.integrity, `npm/${name.replaceAll("/", "-")}-${version}.tgz`, selected)];
  });
}
function mavenCheckInputs(root) {
  return text(root, ".mvn/checksums/checksums.sha256").trim().split("\n").map((line) => {
    const match = /^([a-f0-9]{64}) {2}([A-Za-z0-9._+/-]+)$/.exec(line);
    if (!match) throw new Error("Invalid locked Maven checksum");
    return artifact(
      `https://maven-central.storage-download.googleapis.com/maven2/${String(match[2])}`,
      sri(required(match[1], "Missing Maven checksum")),
      `maven/${String(match[2])}`
    );
  });
}
function rubyLockChecksums(root) {
  const lock = text(root, "Gemfile.lock").replaceAll("\r\n", "\n");
  const section = /(?:^|\n)CHECKSUMS\n([\s\S]*?)(?=\n[A-Z]|$)/.exec(lock)?.[1];
  if (section === void 0) throw new Error("Prepared gems require the lock's CHECKSUMS section");
  return [...section.matchAll(/^ {2}([A-Za-z0-9._-]+) \(([A-Za-z0-9._-]+)\) sha256=([a-f0-9]{64})$/gm)].map((match) => {
    const version = required(match[2], "Missing gem version");
    return {
      archive: `${String(match[1])}-${version}.gem`,
      version,
      checksum: required(match[3], "Missing gem checksum")
    };
  });
}
function lockedBundlerVersion(root) {
  return /(?:^|\r?\n)BUNDLED WITH\r?\n +([0-9]+(?:\.[0-9]+){2})\s*$/.exec(text(root, "Gemfile.lock"))?.[1];
}
function verifyBundlerChecksum(root, version, sha2562) {
  if (!/^CHECKSUMS\r?$/m.test(text(root, "Gemfile.lock"))) return;
  const selected = rubyLockChecksums(root).find(({ archive }) => archive === `bundler-${version}.gem`);
  if (selected && selected.checksum !== sha2562)
    throw new Error(`Gemfile.lock: Bundler ${version} checksum differs from the trusted bootstrap`);
}
const gemPublisherFile = "workbench/gem-publishers.json";
const gemAttestationUrl = (archive) => `https://rubygems.org/api/v1/attestations/${archive.slice(0, -4)}.json`;
function gemPublishers(root) {
  if (!existsSync(join(root, gemPublisherFile))) return /* @__PURE__ */ new Map();
  return new Map(
    Object.entries(record(JSON.parse(text(root, gemPublisherFile)), "Invalid gem publishers")).map(([name, value]) => {
      const entry = record(value, "Invalid gem publisher entry");
      const publisher = string(entry.publisher, "Missing gem publisher");
      const proof = string(entry.proof_sha256, "Missing RubyGems proof digest");
      if (!/^https:\/\/github\.com\/[^\s]+$/.test(publisher) || !/^[a-f0-9]{64}$/.test(proof))
        throw new Error(`Invalid publisher or proof digest for ${name}`);
      const bundle = entry.bundle === void 0 ? void 0 : JSON.stringify(record(entry.bundle, "Invalid RubyGems attestation bundle"));
      if (bundle !== void 0 && sha256(bundle) !== proof)
        throw new Error(`Retained RubyGems attestation does not match its digest for ${name}`);
      return [name, { publisher, proof_sha256: proof, ...bundle === void 0 ? {} : { bundle } }];
    })
  );
}
function publicGemArchives(root) {
  const found = /* @__PURE__ */ new Set();
  for (const section of text(root, "Gemfile.lock").replaceAll("\r\n", "\n").split(/^(?=[A-Z])/m)) {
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
function rubyManagedPlatforms(version) {
  const platform = version.replace(/^[0-9]+(?:\.[0-9]+)*(?:\.pre\.[0-9]+)?/, "");
  return !platform ? ["linux-x64", "linux-arm64"] : platform === "-x86_64-linux-gnu" ? ["linux-x64"] : platform === "-aarch64-linux-gnu" ? ["linux-arm64"] : [];
}
function rubyCheckInputs(root) {
  const publishers = gemPublishers(root);
  const publicArchives = publicGemArchives(root);
  const bootstrap = lockedBundlerVersion(root);
  if (bootstrap) publicArchives.add(`bundler-${bootstrap}.gem`);
  return rubyLockChecksums(root).flatMap(({ archive, version, checksum }) => {
    const selected = rubyManagedPlatforms(version);
    if (!selected.length) return [];
    if (!publicArchives.has(archive)) return [];
    const pin = publishers.get(archive);
    return [
      artifact(`https://rubygems.org/downloads/${archive}`, sri(checksum), `gems/${archive}`, selected),
      ...pin?.bundle === void 0 ? [
        artifact(
          gemAttestationUrl(archive),
          sri(pin?.proof_sha256 ?? sha256("[]")),
          `gem-proofs/${archive}.json`,
          selected
        )
      ] : []
    ];
  });
}
function cargoCheckInputs(root) {
  const lock = parseToml(text(root, "Cargo.lock"));
  return records(lock.package, "Invalid Cargo lock packages").filter((entry) => entry.source).map((entry) => {
    if (entry.source !== "registry+https://github.com/rust-lang/crates.io-index" || typeof entry.checksum !== "string" || !/^[a-f0-9]{64}$/.test(entry.checksum))
      throw new Error(`Unsupported locked Cargo source: ${String(entry.name)}`);
    const crate = string(entry.name, "Missing crate name"), version = string(entry.version, "Missing crate version");
    const name = `${crate}-${version}.crate`;
    return artifact(`https://static.crates.io/crates/${crate}/${name}`, sri(entry.checksum), `cargo/${name}`);
  });
}
function pythonCheckInputs(root) {
  const lock = parseToml(text(root, "uv.lock"));
  return records(lock.package, "Invalid Python lock packages").flatMap(
    (entry) => [
      ...entry.sdist === void 0 ? [] : [record(entry.sdist, "Invalid source distribution")],
      ...records(entry.wheels ?? [], "Invalid locked wheels")
    ].flatMap((value) => {
      const file = {
        url: string(value.url, "Invalid Python artifact URL"),
        hash: string(value.hash, "Invalid Python artifact hash")
      };
      const name = basename(new URL(file.url).pathname);
      const selected = !name.endsWith(".whl") || name.endsWith("-any.whl") ? ["linux-x64", "linux-arm64"] : ["x64", "arm64"].filter((arch) => new RegExp(`manylinux[^/]*${arch === "x64" ? "x86_64" : "aarch64"}`).test(name)).map((arch) => `linux-${arch}`);
      if (!selected.length) return [];
      if (!/^sha256:[a-f0-9]{64}$/.test(file.hash)) throw new Error(`Invalid locked Python integrity: ${name}`);
      return [artifact(file.url, sri(file.hash.slice(7)), `python/${name}`, selected)];
    })
  );
}
function composerCheckInputs(root) {
  return [".", "tools", "tools/compat"].flatMap((directory) => {
    const base = join(root, directory);
    if (!existsSync(join(base, "composer.lock"))) return [];
    const lock = record(JSON.parse(text(base, "composer.lock")), "Invalid Composer lock");
    const checksums = stringRecord(JSON.parse(text(base, ".composer/checksums.json")), "Invalid Composer checksums");
    return [
      ...records(lock.packages, "Invalid Composer packages"),
      ...records(lock["packages-dev"], "Invalid Composer dev packages")
    ].map((entry) => ({ entry, dist: record(entry.dist, "Missing Composer distribution") })).filter(({ dist }) => dist.type !== "path").map(({ entry, dist }) => ({
      name: string(entry.name, "Missing Composer package name"),
      version: string(entry.version, "Missing Composer package version"),
      dist
    })).map((entry) => {
      const reference = entry.dist.reference === void 0 || entry.dist.reference === null ? "" : string(entry.dist.reference, "Invalid distribution reference");
      const key = `${entry.name}@${entry.version}#${reference}`;
      const digest = checksums[key];
      if (!digest || !/^[a-f0-9]{64}$/.test(digest)) throw new Error(`Missing reviewed Composer integrity: ${key}`);
      return artifact(
        string(entry.dist.url, "Invalid Composer URL"),
        sri(digest),
        `composer/${directory === "." ? "application" : directory}/${entry.name}/${digest}.zip`
      );
    });
  });
}
function managedCheckInputs(root, registryBytes) {
  const inputs = [];
  const sourceHashes = {};
  for (const [file, generate, sources] of [
    [
      "pnpm-lock.yaml",
      npmCheckInputs,
      ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", ".pnpmfile.cjs", ".npmrc"]
    ],
    ["Cargo.lock", cargoCheckInputs, ["Cargo.toml", "Cargo.lock"]],
    ["uv.lock", pythonCheckInputs, ["pyproject.toml", "uv.lock"]],
    ["Gemfile.lock", rubyCheckInputs, ["Gemfile", "Gemfile.lock", gemPublisherFile]],
    [
      cpanLockFile,
      (root2) => [...readCpanLock(root2).archives].map(([path, entry]) => artifact(entry.url, sri(entry.sha256), `cpan/${path}`)),
      cpanInputFiles
    ],
    [
      rakuLockFile,
      (root2) => readRakuLock(root2).map(
        (entry) => artifact(entry.url, rakuArchiveIntegrity(entry), rakuArchiveDestination(entry))
      ),
      rakuInputFiles
    ],
    [".mvn/checksums/checksums.sha256", mavenCheckInputs, ["pom.xml", ".mvn/checksums/checksums.sha256"]],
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
        "tools/compat/.composer/checksums.json"
      ]
    ]
  ]) {
    if (!existsSync(join(root, file))) continue;
    inputs.push(...generate(root));
    for (const source of sources)
      if (existsSync(join(root, source)))
        sourceHashes[source] = dependencyInputHash(source, readFileSync(join(root, source)));
  }
  const extraFile = join(root, "managed-extra-inputs.json");
  if (existsSync(extraFile)) {
    const extra = managedDeclaration(JSON.parse(readFileSync(extraFile, "utf8")));
    sourceHashes["managed-extra-inputs.json"] = sha256(readFileSync(extraFile));
    if (extra.schema_version !== 1) throw new Error("Unknown managed extra-input schema");
    for (const [file, expected] of Object.entries(extra.source_hashes)) {
      if (!file || file.startsWith("/") || file.includes("\\") || file.split("/").some((part) => !part || part === ".." || part === "."))
        throw new Error("Unsafe supplemental source path");
      if (dependencyInputHash(file, readFileSync(join(root, file))) !== expected)
        throw new Error(`${file}: refresh derived managed inputs`);
      sourceHashes[file] = expected;
    }
    inputs.push(...extra.inputs.map((entry) => artifact(entry.url, entry.hash, entry.destination, entry.platforms)));
  }
  const bootstrapFile = join(root, "managed-bootstrap.json");
  const registryFile = join(root, "managed-registry.json.br");
  const registry = registryBytes ?? (existsSync(registryFile) ? readFileSync(registryFile) : void 0);
  if (registry) sourceHashes["managed-registry.json.br"] = sha256(registry);
  const bootstrap = existsSync(bootstrapFile) ? record(JSON.parse(readFileSync(bootstrapFile, "utf8")), "Invalid managed bootstrap") : void 0;
  if (bootstrap) {
    if (bootstrap.schema_version !== 1) throw new Error("Unknown managed bootstrap schema");
    sourceHashes["managed-bootstrap.json"] = sha256(readFileSync(bootstrapFile));
    for (const [path, entry] of Object.entries(
      record(record(bootstrap.package_lock, "Invalid bootstrap lock").packages, "Invalid bootstrap packages")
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
            selected
          )
        );
    }
  }
  const destinations = /* @__PURE__ */ new Map();
  for (const entry of inputs) {
    const previous = destinations.get(entry.destination);
    if (previous && JSON.stringify(previous) !== JSON.stringify(entry))
      throw new Error(`Conflicting managed input: ${entry.destination}`);
    destinations.set(entry.destination, entry);
  }
  return managedDeclaration({
    schema_version: 1,
    source_hashes: Object.fromEntries(Object.entries(sourceHashes).sort()),
    ...bootstrap ? { bootstrap: true } : {},
    ...registry ? { registry: true } : {},
    inputs: [...destinations.values()].sort(
      (a, b) => a.destination < b.destination ? -1 : a.destination > b.destination ? 1 : 0
    )
  });
}
export {
  cargoCheckInputs,
  composerCheckInputs,
  gemAttestationUrl,
  gemPublisherFile,
  gemPublishers,
  lockedBundlerVersion,
  managedCheckInputs,
  mavenCheckInputs,
  npmCheckInputs,
  publicGemArchives,
  pythonCheckInputs,
  readNpmLock,
  rubyCheckInputs,
  rubyLockChecksums,
  rubyManagedPlatforms,
  verifyBundlerChecksum
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtY2hlY2staW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyByZXF1aXJlZCwgcmVjb3JkLCByZWNvcmRzLCBzdHJpbmcsIHN0cmluZ3MsIHN0cmluZ1JlY29yZCB9IGZyb20gXCIuLi8uLi8uLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IGRlcGVuZGVuY3lJbnB1dEhhc2ggfSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9kZXBlbmRlbmN5LWlkZW50aXR5Lm1qc1wiO1xuaW1wb3J0IHsgdHlwZSBNYW5hZ2VkU291cmNlLCBtYW5hZ2VkU291cmNlLCBtYW5hZ2VkRGVjbGFyYXRpb24gfSBmcm9tIFwiLi9tYW5hZ2VkLXNvdXJjZS1jb250cmFjdC5tanNcIjtcbmV4cG9ydCBpbnRlcmZhY2UgUGFja2FnZVBsYXRmb3JtIHtcbiAgb3M/OiBzdHJpbmdbXTtcbiAgY3B1Pzogc3RyaW5nW107XG4gIGxpYmM/OiBzdHJpbmdbXTtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgTnBtTG9ja2VkUGFja2FnZSBleHRlbmRzIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHJlc29sdXRpb24/OiB7IHRhcmJhbGw/OiBzdHJpbmc7IGludGVncml0eT86IHN0cmluZyB9O1xufVxuZXhwb3J0IGludGVyZmFjZSBOcG1Mb2NrIHtcbiAgcGFja2FnZXM/OiBSZWNvcmQ8c3RyaW5nLCBOcG1Mb2NrZWRQYWNrYWdlPjtcbn1cbmV4cG9ydCBpbnRlcmZhY2UgQm9vdHN0cmFwUGFja2FnZSBleHRlbmRzIFBhY2thZ2VQbGF0Zm9ybSB7XG4gIHZlcnNpb246IHN0cmluZztcbiAgcmVzb2x2ZWQ6IHN0cmluZztcbiAgaW50ZWdyaXR5OiBzdHJpbmc7XG59XG5leHBvcnQgaW50ZXJmYWNlIE1hbmFnZWRCb290c3RyYXAge1xuICBzY2hlbWFfdmVyc2lvbjogbnVtYmVyO1xuICBwYWNrYWdlX2pzb246IHVua25vd247XG4gIHBhY2thZ2VfbG9jazogeyBwYWNrYWdlczogUmVjb3JkPHN0cmluZywgQm9vdHN0cmFwUGFja2FnZT4gfTtcbiAgcHJvb2ZzOiB1bmtub3duW107XG59XG5pbXBvcnQgdHlwZSB7IEJpbmFyeUxpa2UgfSBmcm9tIFwiY3J5cHRvXCI7XG5cbmltcG9ydCB7IGNyZWF0ZUhhc2ggfSBmcm9tIFwibm9kZTpjcnlwdG9cIjtcbmltcG9ydCB7IGV4aXN0c1N5bmMsIHJlYWRGaWxlU3luYyB9IGZyb20gXCJub2RlOmZzXCI7XG5pbXBvcnQgeyBiYXNlbmFtZSwgam9pbiB9IGZyb20gXCJub2RlOnBhdGhcIjtcbmltcG9ydCB7IHBhcnNlVG9tbCB9IGZyb20gXCIuLi8uLi8uLi9jb25maWd1cmF0aW9uL3J1bnRpbWUtcGFyc2Vycy5tanNcIjtcbmltcG9ydCB7IHBucG1QYWNrYWdlcywgcG5wbUlkZW50aXR5IH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcG5wbS1sb2NrLm1qc1wiO1xuaW1wb3J0IHtcbiAgcmFrdUFyY2hpdmVEZXN0aW5hdGlvbixcbiAgcmFrdUFyY2hpdmVJbnRlZ3JpdHksXG4gIHJha3VJbnB1dEZpbGVzLFxuICByYWt1TG9ja0ZpbGUsXG4gIHJlYWRSYWt1TG9jayxcbn0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcmFrdS1sb2NrLm1qc1wiO1xuaW1wb3J0IHsgY3BhbklucHV0RmlsZXMsIGNwYW5Mb2NrRmlsZSwgcmVhZENwYW5Mb2NrIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvY3Bhbi1sb2NrLm1qc1wiO1xuXG5mdW5jdGlvbiBwYWNrYWdlUGxhdGZvcm0odmFsdWU6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogUGFja2FnZVBsYXRmb3JtIHtcbiAgcmV0dXJuIE9iamVjdC5mcm9tRW50cmllcyhcbiAgICBbXCJvc1wiLCBcImNwdVwiLCBcImxpYmNcIl0uZmxhdE1hcCgoa2V5KSA9PlxuICAgICAgdmFsdWVba2V5XSA9PT0gdW5kZWZpbmVkID8gW10gOiBbW2tleSwgc3RyaW5ncyh2YWx1ZVtrZXldLCBcIkludmFsaWQgcGFja2FnZSBwbGF0Zm9ybVwiKV1dLFxuICAgICksXG4gICk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkTnBtTG9jayh2YWx1ZTogdW5rbm93bik6IE5wbUxvY2sge1xuICBjb25zdCBkb2N1bWVudCA9IHJlY29yZCh2YWx1ZSwgXCJJbnZhbGlkIG5wbSBsb2NrIGRvY3VtZW50XCIpO1xuICByZXR1cm4ge1xuICAgIHBhY2thZ2VzOiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgICBPYmplY3QuZW50cmllcyhyZWNvcmQoZG9jdW1lbnQucGFja2FnZXMgPz8ge30sIFwiSW52YWxpZCBucG0gbG9jayBwYWNrYWdlc1wiKSkubWFwKChbbmFtZSwgcmF3XSkgPT4ge1xuICAgICAgICBjb25zdCBlbnRyeSA9IHJlY29yZChyYXcsIFwiSW52YWxpZCBucG0gbG9jayBwYWNrYWdlXCIpO1xuICAgICAgICBjb25zdCByZXNvbHV0aW9uID1cbiAgICAgICAgICBlbnRyeS5yZXNvbHV0aW9uID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiByZWNvcmQoZW50cnkucmVzb2x1dGlvbiwgXCJJbnZhbGlkIHBhY2thZ2UgcmVzb2x1dGlvblwiKTtcbiAgICAgICAgcmV0dXJuIFtcbiAgICAgICAgICBuYW1lLFxuICAgICAgICAgIHtcbiAgICAgICAgICAgIC4uLnBhY2thZ2VQbGF0Zm9ybShlbnRyeSksXG4gICAgICAgICAgICAuLi4ocmVzb2x1dGlvblxuICAgICAgICAgICAgICA/IHtcbiAgICAgICAgICAgICAgICAgIHJlc29sdXRpb246IHtcbiAgICAgICAgICAgICAgICAgICAgLi4uKHJlc29sdXRpb24udGFyYmFsbCA9PT0gdW5kZWZpbmVkXG4gICAgICAgICAgICAgICAgICAgICAgPyB7fVxuICAgICAgICAgICAgICAgICAgICAgIDogeyB0YXJiYWxsOiBzdHJpbmcocmVzb2x1dGlvbi50YXJiYWxsLCBcIkludmFsaWQgcGFja2FnZSB0YXJiYWxsXCIpIH0pLFxuICAgICAgICAgICAgICAgICAgICAuLi4ocmVzb2x1dGlvbi5pbnRlZ3JpdHkgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgICAgICAgID8ge31cbiAgICAgICAgICAgICAgICAgICAgICA6IHsgaW50ZWdyaXR5OiBzdHJpbmcocmVzb2x1dGlvbi5pbnRlZ3JpdHksIFwiSW52YWxpZCBwYWNrYWdlIGludGVncml0eVwiKSB9KSxcbiAgICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICA6IHt9KSxcbiAgICAgICAgICB9LFxuICAgICAgICBdO1xuICAgICAgfSksXG4gICAgKSxcbiAgfTtcbn1cblxuY29uc3Qgc2hhMjU2ID0gKGJ5dGVzOiBCaW5hcnlMaWtlKSA9PiBjcmVhdGVIYXNoKFwic2hhMjU2XCIpLnVwZGF0ZShieXRlcykuZGlnZXN0KFwiaGV4XCIpO1xuY29uc3Qgc3JpID0gKGhleDogc3RyaW5nKSA9PiBgc2hhMjU2LSR7QnVmZmVyLmZyb20oaGV4LCBcImhleFwiKS50b1N0cmluZyhcImJhc2U2NFwiKX1gO1xuY29uc3QgdGV4dCA9IChyb290OiBzdHJpbmcsIG5hbWU6IHN0cmluZykgPT4gcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgbmFtZSksIFwidXRmOFwiKTtcblxuZnVuY3Rpb24gYXJ0aWZhY3QodXJsOiBzdHJpbmcsIGhhc2g6IHVua25vd24sIGRlc3RpbmF0aW9uOiBzdHJpbmcsIHBsYXRmb3Jtcz86IHN0cmluZ1tdKSB7XG4gIHJldHVybiBtYW5hZ2VkU291cmNlKHsgdXJsLCBoYXNoLCBkZXN0aW5hdGlvbiwgLi4uKHBsYXRmb3JtcyA/IHsgcGxhdGZvcm1zIH0gOiB7fSkgfSk7XG59XG5cbmZ1bmN0aW9uIHBsYXRmb3JtcyhlbnRyeTogUGFja2FnZVBsYXRmb3JtKSB7XG4gIGNvbnN0IGFjY2VwdHMgPSAodmFsdWVzOiBzdHJpbmdbXSB8IHVuZGVmaW5lZCwgc2VsZWN0ZWQ6IHN0cmluZykgPT5cbiAgICAhdmFsdWVzIHx8XG4gICAgKCF2YWx1ZXMuaW5jbHVkZXMoYCEke3NlbGVjdGVkfWApICYmXG4gICAgICAoIXZhbHVlcy5zb21lKCh2YWx1ZTogc3RyaW5nKSA9PiAhdmFsdWUuc3RhcnRzV2l0aChcIiFcIikpIHx8IHZhbHVlcy5pbmNsdWRlcyhzZWxlY3RlZCkpKTtcbiAgcmV0dXJuIFtcIng2NFwiLCBcImFybTY0XCJdXG4gICAgLmZpbHRlcigoYXJjaCkgPT4gYWNjZXB0cyhlbnRyeS5vcywgXCJsaW51eFwiKSAmJiBhY2NlcHRzKGVudHJ5LmNwdSwgYXJjaCkgJiYgYWNjZXB0cyhlbnRyeS5saWJjLCBcImdsaWJjXCIpKVxuICAgIC5tYXAoKGFyY2gpID0+IGBsaW51eC0ke2FyY2h9YCk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBucG1DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgcGFja2FnZXMgPSByZWFkTnBtTG9jayh7IHBhY2thZ2VzOiBwbnBtUGFja2FnZXModGV4dChyb290LCBcInBucG0tbG9jay55YW1sXCIpKSB9KS5wYWNrYWdlcyA/PyB7fTtcbiAgcmV0dXJuIE9iamVjdC5lbnRyaWVzKHBhY2thZ2VzKS5mbGF0TWFwKChba2V5LCBlbnRyeV0pID0+IHtcbiAgICBjb25zdCBzZWxlY3RlZCA9IHBsYXRmb3JtcyhlbnRyeSk7XG4gICAgaWYgKCFzZWxlY3RlZC5sZW5ndGgpIHJldHVybiBbXTtcbiAgICBjb25zdCB7IG5hbWUsIHZlcnNpb24gfSA9IHBucG1JZGVudGl0eShrZXkpO1xuICAgIGlmICghL15bQS1aYS16MC05LitfLV0rJC8udGVzdCh2ZXJzaW9uKSB8fCAhL14oQFthLXowLTkuXy1dK1xcLyk/W2EtejAtOS5fLV0rJC8udGVzdChuYW1lKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgVW5zdXBwb3J0ZWQgbG9ja2VkIG5wbSBzb3VyY2U6ICR7a2V5fWApO1xuICAgIGNvbnN0IHVybCA9XG4gICAgICBlbnRyeS5yZXNvbHV0aW9uPy50YXJiYWxsID8/XG4gICAgICBgaHR0cHM6Ly9yZWdpc3RyeS5ucG1qcy5vcmcvJHtuYW1lfS8tLyR7U3RyaW5nKG5hbWUuc3BsaXQoXCIvXCIpLmF0KC0xKSl9LSR7dmVyc2lvbn0udGd6YDtcbiAgICByZXR1cm4gW2FydGlmYWN0KHVybCwgZW50cnkucmVzb2x1dGlvbj8uaW50ZWdyaXR5LCBgbnBtLyR7bmFtZS5yZXBsYWNlQWxsKFwiL1wiLCBcIi1cIil9LSR7dmVyc2lvbn0udGd6YCwgc2VsZWN0ZWQpXTtcbiAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBtYXZlbkNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICByZXR1cm4gdGV4dChyb290LCBcIi5tdm4vY2hlY2tzdW1zL2NoZWNrc3Vtcy5zaGEyNTZcIilcbiAgICAudHJpbSgpXG4gICAgLnNwbGl0KFwiXFxuXCIpXG4gICAgLm1hcCgobGluZSkgPT4ge1xuICAgICAgY29uc3QgbWF0Y2ggPSAvXihbYS1mMC05XXs2NH0pIHsyfShbQS1aYS16MC05Ll8rLy1dKykkLy5leGVjKGxpbmUpO1xuICAgICAgaWYgKCFtYXRjaCkgdGhyb3cgbmV3IEVycm9yKFwiSW52YWxpZCBsb2NrZWQgTWF2ZW4gY2hlY2tzdW1cIik7XG4gICAgICByZXR1cm4gYXJ0aWZhY3QoXG4gICAgICAgIGBodHRwczovL21hdmVuLWNlbnRyYWwuc3RvcmFnZS1kb3dubG9hZC5nb29nbGVhcGlzLmNvbS9tYXZlbjIvJHtTdHJpbmcobWF0Y2hbMl0pfWAsXG4gICAgICAgIHNyaShyZXF1aXJlZChtYXRjaFsxXSwgXCJNaXNzaW5nIE1hdmVuIGNoZWNrc3VtXCIpKSxcbiAgICAgICAgYG1hdmVuLyR7U3RyaW5nKG1hdGNoWzJdKX1gLFxuICAgICAgKTtcbiAgICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1YnlMb2NrQ2hlY2tzdW1zKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gdGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKS5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpO1xuICBjb25zdCBzZWN0aW9uID0gLyg/Ol58XFxuKUNIRUNLU1VNU1xcbihbXFxzXFxTXSo/KSg/PVxcbltBLVpdfCQpLy5leGVjKGxvY2spPy5bMV07XG4gIGlmIChzZWN0aW9uID09PSB1bmRlZmluZWQpIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmVkIGdlbXMgcmVxdWlyZSB0aGUgbG9jaydzIENIRUNLU1VNUyBzZWN0aW9uXCIpO1xuICByZXR1cm4gWy4uLnNlY3Rpb24ubWF0Y2hBbGwoL14gezJ9KFtBLVphLXowLTkuXy1dKykgXFwoKFtBLVphLXowLTkuXy1dKylcXCkgc2hhMjU2PShbYS1mMC05XXs2NH0pJC9nbSldLm1hcCgobWF0Y2gpID0+IHtcbiAgICBjb25zdCB2ZXJzaW9uID0gcmVxdWlyZWQobWF0Y2hbMl0sIFwiTWlzc2luZyBnZW0gdmVyc2lvblwiKTtcbiAgICByZXR1cm4ge1xuICAgICAgYXJjaGl2ZTogYCR7U3RyaW5nKG1hdGNoWzFdKX0tJHt2ZXJzaW9ufS5nZW1gLFxuICAgICAgdmVyc2lvbixcbiAgICAgIGNoZWNrc3VtOiByZXF1aXJlZChtYXRjaFszXSwgXCJNaXNzaW5nIGdlbSBjaGVja3N1bVwiKSxcbiAgICB9O1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGxvY2tlZEJ1bmRsZXJWZXJzaW9uKHJvb3Q6IHN0cmluZyk6IHN0cmluZyB8IHVuZGVmaW5lZCB7XG4gIHJldHVybiAvKD86XnxcXHI/XFxuKUJVTkRMRUQgV0lUSFxccj9cXG4gKyhbMC05XSsoPzpcXC5bMC05XSspezJ9KVxccyokLy5leGVjKHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIikpPy5bMV07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB2ZXJpZnlCdW5kbGVyQ2hlY2tzdW0ocm9vdDogc3RyaW5nLCB2ZXJzaW9uOiBzdHJpbmcsIHNoYTI1Njogc3RyaW5nKTogdm9pZCB7XG4gIGlmICghL15DSEVDS1NVTVNcXHI/JC9tLnRlc3QodGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKSkpIHJldHVybjtcbiAgY29uc3Qgc2VsZWN0ZWQgPSBydWJ5TG9ja0NoZWNrc3Vtcyhyb290KS5maW5kKCh7IGFyY2hpdmUgfSkgPT4gYXJjaGl2ZSA9PT0gYGJ1bmRsZXItJHt2ZXJzaW9ufS5nZW1gKTtcbiAgaWYgKHNlbGVjdGVkICYmIHNlbGVjdGVkLmNoZWNrc3VtICE9PSBzaGEyNTYpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBHZW1maWxlLmxvY2s6IEJ1bmRsZXIgJHt2ZXJzaW9ufSBjaGVja3N1bSBkaWZmZXJzIGZyb20gdGhlIHRydXN0ZWQgYm9vdHN0cmFwYCk7XG59XG5cbmV4cG9ydCBjb25zdCBnZW1QdWJsaXNoZXJGaWxlID0gXCJ3b3JrYmVuY2gvZ2VtLXB1Ymxpc2hlcnMuanNvblwiO1xuZXhwb3J0IGNvbnN0IGdlbUF0dGVzdGF0aW9uVXJsID0gKGFyY2hpdmU6IHN0cmluZykgPT5cbiAgYGh0dHBzOi8vcnVieWdlbXMub3JnL2FwaS92MS9hdHRlc3RhdGlvbnMvJHthcmNoaXZlLnNsaWNlKDAsIC00KX0uanNvbmA7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZW1QdWJsaXNoZXJzKHJvb3Q6IHN0cmluZyk6IE1hcDxzdHJpbmcsIHsgcHVibGlzaGVyOiBzdHJpbmc7IHByb29mX3NoYTI1Njogc3RyaW5nOyBidW5kbGU/OiBzdHJpbmcgfT4ge1xuICBpZiAoIWV4aXN0c1N5bmMoam9pbihyb290LCBnZW1QdWJsaXNoZXJGaWxlKSkpIHJldHVybiBuZXcgTWFwKCk7XG4gIHJldHVybiBuZXcgTWFwKFxuICAgIE9iamVjdC5lbnRyaWVzKHJlY29yZChKU09OLnBhcnNlKHRleHQocm9vdCwgZ2VtUHVibGlzaGVyRmlsZSkpLCBcIkludmFsaWQgZ2VtIHB1Ymxpc2hlcnNcIikpLm1hcCgoW25hbWUsIHZhbHVlXSkgPT4ge1xuICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBnZW0gcHVibGlzaGVyIGVudHJ5XCIpO1xuICAgICAgY29uc3QgcHVibGlzaGVyID0gc3RyaW5nKGVudHJ5LnB1Ymxpc2hlciwgXCJNaXNzaW5nIGdlbSBwdWJsaXNoZXJcIik7XG4gICAgICBjb25zdCBwcm9vZiA9IHN0cmluZyhlbnRyeS5wcm9vZl9zaGEyNTYsIFwiTWlzc2luZyBSdWJ5R2VtcyBwcm9vZiBkaWdlc3RcIik7XG4gICAgICBpZiAoIS9eaHR0cHM6XFwvXFwvZ2l0aHViXFwuY29tXFwvW15cXHNdKyQvLnRlc3QocHVibGlzaGVyKSB8fCAhL15bYS1mMC05XXs2NH0kLy50ZXN0KHByb29mKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIHB1Ymxpc2hlciBvciBwcm9vZiBkaWdlc3QgZm9yICR7bmFtZX1gKTtcbiAgICAgIGNvbnN0IGJ1bmRsZSA9XG4gICAgICAgIGVudHJ5LmJ1bmRsZSA9PT0gdW5kZWZpbmVkXG4gICAgICAgICAgPyB1bmRlZmluZWRcbiAgICAgICAgICA6IEpTT04uc3RyaW5naWZ5KHJlY29yZChlbnRyeS5idW5kbGUsIFwiSW52YWxpZCBSdWJ5R2VtcyBhdHRlc3RhdGlvbiBidW5kbGVcIikpO1xuICAgICAgaWYgKGJ1bmRsZSAhPT0gdW5kZWZpbmVkICYmIHNoYTI1NihidW5kbGUpICE9PSBwcm9vZilcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBSZXRhaW5lZCBSdWJ5R2VtcyBhdHRlc3RhdGlvbiBkb2VzIG5vdCBtYXRjaCBpdHMgZGlnZXN0IGZvciAke25hbWV9YCk7XG4gICAgICByZXR1cm4gW25hbWUsIHsgcHVibGlzaGVyLCBwcm9vZl9zaGEyNTY6IHByb29mLCAuLi4oYnVuZGxlID09PSB1bmRlZmluZWQgPyB7fSA6IHsgYnVuZGxlIH0pIH1dO1xuICAgIH0pLFxuICApO1xufVxuXG4vKiogUmVnaXN0cnkgcXVlcmllcyBtdXN0IG5ldmVyIHNlbmQgcHJpdmF0ZSwgR2l0IG9yIHBhdGggZGVwZW5kZW5jeSBuYW1lcyB0byBSdWJ5R2Vtcy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBwdWJsaWNHZW1BcmNoaXZlcyhyb290OiBzdHJpbmcpOiBTZXQ8c3RyaW5nPiB7XG4gIGNvbnN0IGZvdW5kID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGZvciAoY29uc3Qgc2VjdGlvbiBvZiB0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpXG4gICAgLnJlcGxhY2VBbGwoXCJcXHJcXG5cIiwgXCJcXG5cIilcbiAgICAuc3BsaXQoL14oPz1bQS1aXSkvbSkpIHtcbiAgICBpZiAoIXNlY3Rpb24uc3RhcnRzV2l0aChcIkdFTVxcblwiKSkgY29udGludWU7XG4gICAgY29uc3QgcmVtb3RlcyA9IFsuLi5zZWN0aW9uLm1hdGNoQWxsKC9eIHsyfXJlbW90ZTogKC4rKSQvZ20pXTtcbiAgICBpZiAocmVtb3Rlcy5sZW5ndGggPiAxICYmIHJlbW90ZXMuc29tZSgobSkgPT4gL15odHRwczpcXC9cXC9ydWJ5Z2Vtc1xcLm9yZ1xcLz8kLy50ZXN0KG1bMV0gPz8gXCJcIikpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIGxvY2sgbXVzdCBkaXN0aW5ndWlzaCBSdWJ5R2VtcyBmcm9tIG90aGVyIHJlZ2lzdHJpZXMgYmVmb3JlIHZlcmlmeWluZyBpdHMgcHVibGlzaGVyc1wiKTtcbiAgICBpZiAocmVtb3Rlcy5sZW5ndGggIT09IDEgfHwgIS9eaHR0cHM6XFwvXFwvcnVieWdlbXNcXC5vcmdcXC8/JC8udGVzdChyZW1vdGVzWzBdPy5bMV0gPz8gXCJcIikpIGNvbnRpbnVlO1xuICAgIGZvciAoY29uc3QgbWF0Y2ggb2Ygc2VjdGlvbi5tYXRjaEFsbCgvXiB7NH0oW0EtWmEtejAtOS5fLV0rKSBcXCgoW0EtWmEtejAtOS5fLV0rKVxcKSQvZ20pKVxuICAgICAgZm91bmQuYWRkKGAke1N0cmluZyhtYXRjaFsxXSl9LSR7U3RyaW5nKG1hdGNoWzJdKX0uZ2VtYCk7XG4gIH1cbiAgcmV0dXJuIGZvdW5kO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieU1hbmFnZWRQbGF0Zm9ybXModmVyc2lvbjogc3RyaW5nKSB7XG4gIGNvbnN0IHBsYXRmb3JtID0gdmVyc2lvbi5yZXBsYWNlKC9eWzAtOV0rKD86XFwuWzAtOV0rKSooPzpcXC5wcmVcXC5bMC05XSspPy8sIFwiXCIpO1xuICByZXR1cm4gIXBsYXRmb3JtXG4gICAgPyBbXCJsaW51eC14NjRcIiwgXCJsaW51eC1hcm02NFwiXVxuICAgIDogcGxhdGZvcm0gPT09IFwiLXg4Nl82NC1saW51eC1nbnVcIlxuICAgICAgPyBbXCJsaW51eC14NjRcIl1cbiAgICAgIDogcGxhdGZvcm0gPT09IFwiLWFhcmNoNjQtbGludXgtZ251XCJcbiAgICAgICAgPyBbXCJsaW51eC1hcm02NFwiXVxuICAgICAgICA6IFtdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieUNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBwdWJsaXNoZXJzID0gZ2VtUHVibGlzaGVycyhyb290KTtcbiAgY29uc3QgcHVibGljQXJjaGl2ZXMgPSBwdWJsaWNHZW1BcmNoaXZlcyhyb290KTtcbiAgLy8gQnVuZGxlciBpcyBpbiBDSEVDS1NVTVMgYW5kIEJVTkRMRUQgV0lUSCBldmVuIHdoZW4gaXQgaXMgYWJzZW50IGZyb20gdGhlIHByb2plY3QncyBHRU0gc3BlY3MuXG4gIGNvbnN0IGJvb3RzdHJhcCA9IGxvY2tlZEJ1bmRsZXJWZXJzaW9uKHJvb3QpO1xuICBpZiAoYm9vdHN0cmFwKSBwdWJsaWNBcmNoaXZlcy5hZGQoYGJ1bmRsZXItJHtib290c3RyYXB9LmdlbWApO1xuICByZXR1cm4gcnVieUxvY2tDaGVja3N1bXMocm9vdCkuZmxhdE1hcCgoeyBhcmNoaXZlLCB2ZXJzaW9uLCBjaGVja3N1bSB9KSA9PiB7XG4gICAgY29uc3Qgc2VsZWN0ZWQgPSBydWJ5TWFuYWdlZFBsYXRmb3Jtcyh2ZXJzaW9uKTtcbiAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgIGlmICghcHVibGljQXJjaGl2ZXMuaGFzKGFyY2hpdmUpKSByZXR1cm4gW107XG4gICAgY29uc3QgcGluID0gcHVibGlzaGVycy5nZXQoYXJjaGl2ZSk7XG4gICAgcmV0dXJuIFtcbiAgICAgIGFydGlmYWN0KGBodHRwczovL3J1YnlnZW1zLm9yZy9kb3dubG9hZHMvJHthcmNoaXZlfWAsIHNyaShjaGVja3N1bSksIGBnZW1zLyR7YXJjaGl2ZX1gLCBzZWxlY3RlZCksXG4gICAgICAuLi4ocGluPy5idW5kbGUgPT09IHVuZGVmaW5lZFxuICAgICAgICA/IFtcbiAgICAgICAgICAgIGFydGlmYWN0KFxuICAgICAgICAgICAgICBnZW1BdHRlc3RhdGlvblVybChhcmNoaXZlKSxcbiAgICAgICAgICAgICAgc3JpKHBpbj8ucHJvb2Zfc2hhMjU2ID8/IHNoYTI1NihcIltdXCIpKSxcbiAgICAgICAgICAgICAgYGdlbS1wcm9vZnMvJHthcmNoaXZlfS5qc29uYCxcbiAgICAgICAgICAgICAgc2VsZWN0ZWQsXG4gICAgICAgICAgICApLFxuICAgICAgICAgIF1cbiAgICAgICAgOiBbXSksXG4gICAgXTtcbiAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjYXJnb0NoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gcGFyc2VUb21sKHRleHQocm9vdCwgXCJDYXJnby5sb2NrXCIpKTtcbiAgcmV0dXJuIHJlY29yZHMobG9jay5wYWNrYWdlLCBcIkludmFsaWQgQ2FyZ28gbG9jayBwYWNrYWdlc1wiKVxuICAgIC5maWx0ZXIoKGVudHJ5KSA9PiBlbnRyeS5zb3VyY2UpXG4gICAgLm1hcCgoZW50cnkpID0+IHtcbiAgICAgIGlmIChcbiAgICAgICAgZW50cnkuc291cmNlICE9PSBcInJlZ2lzdHJ5K2h0dHBzOi8vZ2l0aHViLmNvbS9ydXN0LWxhbmcvY3JhdGVzLmlvLWluZGV4XCIgfHxcbiAgICAgICAgdHlwZW9mIGVudHJ5LmNoZWNrc3VtICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAgICEvXlthLWYwLTldezY0fSQvLnRlc3QoZW50cnkuY2hlY2tzdW0pXG4gICAgICApXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgVW5zdXBwb3J0ZWQgbG9ja2VkIENhcmdvIHNvdXJjZTogJHtTdHJpbmcoZW50cnkubmFtZSl9YCk7XG4gICAgICBjb25zdCBjcmF0ZSA9IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgY3JhdGUgbmFtZVwiKSxcbiAgICAgICAgdmVyc2lvbiA9IHN0cmluZyhlbnRyeS52ZXJzaW9uLCBcIk1pc3NpbmcgY3JhdGUgdmVyc2lvblwiKTtcbiAgICAgIGNvbnN0IG5hbWUgPSBgJHtjcmF0ZX0tJHt2ZXJzaW9ufS5jcmF0ZWA7XG4gICAgICByZXR1cm4gYXJ0aWZhY3QoYGh0dHBzOi8vc3RhdGljLmNyYXRlcy5pby9jcmF0ZXMvJHtjcmF0ZX0vJHtuYW1lfWAsIHNyaShlbnRyeS5jaGVja3N1bSksIGBjYXJnby8ke25hbWV9YCk7XG4gICAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBweXRob25DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbG9jayA9IHBhcnNlVG9tbCh0ZXh0KHJvb3QsIFwidXYubG9ja1wiKSk7XG4gIHJldHVybiByZWNvcmRzKGxvY2sucGFja2FnZSwgXCJJbnZhbGlkIFB5dGhvbiBsb2NrIHBhY2thZ2VzXCIpLmZsYXRNYXAoKGVudHJ5KSA9PlxuICAgIFtcbiAgICAgIC4uLihlbnRyeS5zZGlzdCA9PT0gdW5kZWZpbmVkID8gW10gOiBbcmVjb3JkKGVudHJ5LnNkaXN0LCBcIkludmFsaWQgc291cmNlIGRpc3RyaWJ1dGlvblwiKV0pLFxuICAgICAgLi4ucmVjb3JkcyhlbnRyeS53aGVlbHMgPz8gW10sIFwiSW52YWxpZCBsb2NrZWQgd2hlZWxzXCIpLFxuICAgIF0uZmxhdE1hcCgodmFsdWUpID0+IHtcbiAgICAgIGNvbnN0IGZpbGUgPSB7XG4gICAgICAgIHVybDogc3RyaW5nKHZhbHVlLnVybCwgXCJJbnZhbGlkIFB5dGhvbiBhcnRpZmFjdCBVUkxcIiksXG4gICAgICAgIGhhc2g6IHN0cmluZyh2YWx1ZS5oYXNoLCBcIkludmFsaWQgUHl0aG9uIGFydGlmYWN0IGhhc2hcIiksXG4gICAgICB9O1xuICAgICAgY29uc3QgbmFtZSA9IGJhc2VuYW1lKG5ldyBVUkwoZmlsZS51cmwpLnBhdGhuYW1lKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID1cbiAgICAgICAgIW5hbWUuZW5kc1dpdGgoXCIud2hsXCIpIHx8IG5hbWUuZW5kc1dpdGgoXCItYW55LndobFwiKVxuICAgICAgICAgID8gW1wibGludXgteDY0XCIsIFwibGludXgtYXJtNjRcIl1cbiAgICAgICAgICA6IFtcIng2NFwiLCBcImFybTY0XCJdXG4gICAgICAgICAgICAgIC5maWx0ZXIoKGFyY2gpID0+IG5ldyBSZWdFeHAoYG1hbnlsaW51eFteL10qJHthcmNoID09PSBcIng2NFwiID8gXCJ4ODZfNjRcIiA6IFwiYWFyY2g2NFwifWApLnRlc3QobmFtZSkpXG4gICAgICAgICAgICAgIC5tYXAoKGFyY2gpID0+IGBsaW51eC0ke2FyY2h9YCk7XG4gICAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgICAgaWYgKCEvXnNoYTI1NjpbYS1mMC05XXs2NH0kLy50ZXN0KGZpbGUuaGFzaCkpIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBsb2NrZWQgUHl0aG9uIGludGVncml0eTogJHtuYW1lfWApO1xuICAgICAgcmV0dXJuIFthcnRpZmFjdChmaWxlLnVybCwgc3JpKGZpbGUuaGFzaC5zbGljZSg3KSksIGBweXRob24vJHtuYW1lfWAsIHNlbGVjdGVkKV07XG4gICAgfSksXG4gICk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb21wb3NlckNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICByZXR1cm4gW1wiLlwiLCBcInRvb2xzXCIsIFwidG9vbHMvY29tcGF0XCJdLmZsYXRNYXAoKGRpcmVjdG9yeSkgPT4ge1xuICAgIGNvbnN0IGJhc2UgPSBqb2luKHJvb3QsIGRpcmVjdG9yeSk7XG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4oYmFzZSwgXCJjb21wb3Nlci5sb2NrXCIpKSkgcmV0dXJuIFtdO1xuICAgIGNvbnN0IGxvY2sgPSByZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KGJhc2UsIFwiY29tcG9zZXIubG9ja1wiKSksIFwiSW52YWxpZCBDb21wb3NlciBsb2NrXCIpO1xuICAgIGNvbnN0IGNoZWNrc3VtcyA9IHN0cmluZ1JlY29yZChKU09OLnBhcnNlKHRleHQoYmFzZSwgXCIuY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIikpLCBcIkludmFsaWQgQ29tcG9zZXIgY2hlY2tzdW1zXCIpO1xuICAgIHJldHVybiBbXG4gICAgICAuLi5yZWNvcmRzKGxvY2sucGFja2FnZXMsIFwiSW52YWxpZCBDb21wb3NlciBwYWNrYWdlc1wiKSxcbiAgICAgIC4uLnJlY29yZHMobG9ja1tcInBhY2thZ2VzLWRldlwiXSwgXCJJbnZhbGlkIENvbXBvc2VyIGRldiBwYWNrYWdlc1wiKSxcbiAgICBdXG4gICAgICAubWFwKChlbnRyeSkgPT4gKHsgZW50cnksIGRpc3Q6IHJlY29yZChlbnRyeS5kaXN0LCBcIk1pc3NpbmcgQ29tcG9zZXIgZGlzdHJpYnV0aW9uXCIpIH0pKVxuICAgICAgLmZpbHRlcigoeyBkaXN0IH0pID0+IGRpc3QudHlwZSAhPT0gXCJwYXRoXCIpXG4gICAgICAubWFwKCh7IGVudHJ5LCBkaXN0IH0pID0+ICh7XG4gICAgICAgIG5hbWU6IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgQ29tcG9zZXIgcGFja2FnZSBuYW1lXCIpLFxuICAgICAgICB2ZXJzaW9uOiBzdHJpbmcoZW50cnkudmVyc2lvbiwgXCJNaXNzaW5nIENvbXBvc2VyIHBhY2thZ2UgdmVyc2lvblwiKSxcbiAgICAgICAgZGlzdCxcbiAgICAgIH0pKVxuICAgICAgLm1hcCgoZW50cnkpID0+IHtcbiAgICAgICAgY29uc3QgcmVmZXJlbmNlID1cbiAgICAgICAgICBlbnRyeS5kaXN0LnJlZmVyZW5jZSA9PT0gdW5kZWZpbmVkIHx8IGVudHJ5LmRpc3QucmVmZXJlbmNlID09PSBudWxsXG4gICAgICAgICAgICA/IFwiXCJcbiAgICAgICAgICAgIDogc3RyaW5nKGVudHJ5LmRpc3QucmVmZXJlbmNlLCBcIkludmFsaWQgZGlzdHJpYnV0aW9uIHJlZmVyZW5jZVwiKTtcbiAgICAgICAgY29uc3Qga2V5ID0gYCR7ZW50cnkubmFtZX1AJHtlbnRyeS52ZXJzaW9ufSMke3JlZmVyZW5jZX1gO1xuICAgICAgICBjb25zdCBkaWdlc3QgPSBjaGVja3N1bXNba2V5XTtcbiAgICAgICAgaWYgKCFkaWdlc3QgfHwgIS9eW2EtZjAtOV17NjR9JC8udGVzdChkaWdlc3QpKSB0aHJvdyBuZXcgRXJyb3IoYE1pc3NpbmcgcmV2aWV3ZWQgQ29tcG9zZXIgaW50ZWdyaXR5OiAke2tleX1gKTtcbiAgICAgICAgcmV0dXJuIGFydGlmYWN0KFxuICAgICAgICAgIHN0cmluZyhlbnRyeS5kaXN0LnVybCwgXCJJbnZhbGlkIENvbXBvc2VyIFVSTFwiKSxcbiAgICAgICAgICBzcmkoZGlnZXN0KSxcbiAgICAgICAgICBgY29tcG9zZXIvJHtkaXJlY3RvcnkgPT09IFwiLlwiID8gXCJhcHBsaWNhdGlvblwiIDogZGlyZWN0b3J5fS8ke2VudHJ5Lm5hbWV9LyR7ZGlnZXN0fS56aXBgLFxuICAgICAgICApO1xuICAgICAgfSk7XG4gIH0pO1xufVxuXG4vKiogQSBidWlsZGVyIGNvbnN1bWVzIHRoZXNlIGRlcGVuZGVuY3kgaWRlbnRpdGllczsgZGVwZW5kZW5jeSByZXNvbHV0aW9uIHN0YXlzIGluIHRoZSBsYW5ndWFnZSdzIGxvY2suICovXG5leHBvcnQgZnVuY3Rpb24gbWFuYWdlZENoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZywgcmVnaXN0cnlCeXRlcz86IEJ1ZmZlcikge1xuICBjb25zdCBpbnB1dHM6IE1hbmFnZWRTb3VyY2VbXSA9IFtdO1xuICBjb25zdCBzb3VyY2VIYXNoZXM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7fTtcbiAgZm9yIChjb25zdCBbZmlsZSwgZ2VuZXJhdGUsIHNvdXJjZXNdIG9mIFtcbiAgICBbXG4gICAgICBcInBucG0tbG9jay55YW1sXCIsXG4gICAgICBucG1DaGVja0lucHV0cyxcbiAgICAgIFtcInBhY2thZ2UuanNvblwiLCBcInBucG0tbG9jay55YW1sXCIsIFwicG5wbS13b3Jrc3BhY2UueWFtbFwiLCBcIi5wbnBtZmlsZS5janNcIiwgXCIubnBtcmNcIl0sXG4gICAgXSxcbiAgICBbXCJDYXJnby5sb2NrXCIsIGNhcmdvQ2hlY2tJbnB1dHMsIFtcIkNhcmdvLnRvbWxcIiwgXCJDYXJnby5sb2NrXCJdXSxcbiAgICBbXCJ1di5sb2NrXCIsIHB5dGhvbkNoZWNrSW5wdXRzLCBbXCJweXByb2plY3QudG9tbFwiLCBcInV2LmxvY2tcIl1dLFxuICAgIFtcIkdlbWZpbGUubG9ja1wiLCBydWJ5Q2hlY2tJbnB1dHMsIFtcIkdlbWZpbGVcIiwgXCJHZW1maWxlLmxvY2tcIiwgZ2VtUHVibGlzaGVyRmlsZV1dLFxuICAgIFtcbiAgICAgIGNwYW5Mb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIFsuLi5yZWFkQ3BhbkxvY2socm9vdCkuYXJjaGl2ZXNdLm1hcCgoW3BhdGgsIGVudHJ5XSkgPT4gYXJ0aWZhY3QoZW50cnkudXJsLCBzcmkoZW50cnkuc2hhMjU2KSwgYGNwYW4vJHtwYXRofWApKSxcbiAgICAgIGNwYW5JbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1xuICAgICAgcmFrdUxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgcmVhZFJha3VMb2NrKHJvb3QpLm1hcCgoZW50cnkpID0+XG4gICAgICAgICAgYXJ0aWZhY3QoZW50cnkudXJsLCByYWt1QXJjaGl2ZUludGVncml0eShlbnRyeSksIHJha3VBcmNoaXZlRGVzdGluYXRpb24oZW50cnkpKSxcbiAgICAgICAgKSxcbiAgICAgIHJha3VJbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1wiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiLCBtYXZlbkNoZWNrSW5wdXRzLCBbXCJwb20ueG1sXCIsIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiXV0sXG4gICAgW1xuICAgICAgXCJjb21wb3Nlci5sb2NrXCIsXG4gICAgICBjb21wb3NlckNoZWNrSW5wdXRzLFxuICAgICAgW1xuICAgICAgICBcImNvbXBvc2VyLmpzb25cIixcbiAgICAgICAgXCJjb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwiLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCJ0b29scy8uY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wYXQvY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBhdC9jb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwidG9vbHMvY29tcGF0Ly5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiLFxuICAgICAgXSxcbiAgICBdLFxuICBdIGFzIGNvbnN0KSB7XG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4ocm9vdCwgZmlsZSkpKSBjb250aW51ZTtcbiAgICBpbnB1dHMucHVzaCguLi5nZW5lcmF0ZShyb290KSk7XG4gICAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcylcbiAgICAgIGlmIChleGlzdHNTeW5jKGpvaW4ocm9vdCwgc291cmNlKSkpXG4gICAgICAgIHNvdXJjZUhhc2hlc1tzb3VyY2VdID0gZGVwZW5kZW5jeUlucHV0SGFzaChzb3VyY2UsIHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIHNvdXJjZSkpKTtcbiAgfVxuICBjb25zdCBleHRyYUZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiKTtcbiAgaWYgKGV4aXN0c1N5bmMoZXh0cmFGaWxlKSkge1xuICAgIGNvbnN0IGV4dHJhID0gbWFuYWdlZERlY2xhcmF0aW9uKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGV4dHJhRmlsZSwgXCJ1dGY4XCIpKSk7XG4gICAgc291cmNlSGFzaGVzW1wibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiXSA9IHNoYTI1NihyZWFkRmlsZVN5bmMoZXh0cmFGaWxlKSk7XG4gICAgaWYgKGV4dHJhLnNjaGVtYV92ZXJzaW9uICE9PSAxKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmtub3duIG1hbmFnZWQgZXh0cmEtaW5wdXQgc2NoZW1hXCIpO1xuICAgIGZvciAoY29uc3QgW2ZpbGUsIGV4cGVjdGVkXSBvZiBPYmplY3QuZW50cmllcyhleHRyYS5zb3VyY2VfaGFzaGVzKSkge1xuICAgICAgaWYgKFxuICAgICAgICAhZmlsZSB8fFxuICAgICAgICBmaWxlLnN0YXJ0c1dpdGgoXCIvXCIpIHx8XG4gICAgICAgIGZpbGUuaW5jbHVkZXMoXCJcXFxcXCIpIHx8XG4gICAgICAgIGZpbGUuc3BsaXQoXCIvXCIpLnNvbWUoKHBhcnQpID0+ICFwYXJ0IHx8IHBhcnQgPT09IFwiLi5cIiB8fCBwYXJ0ID09PSBcIi5cIilcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVW5zYWZlIHN1cHBsZW1lbnRhbCBzb3VyY2UgcGF0aFwiKTtcbiAgICAgIGlmIChkZXBlbmRlbmN5SW5wdXRIYXNoKGZpbGUsIHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIGZpbGUpKSkgIT09IGV4cGVjdGVkKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYCR7ZmlsZX06IHJlZnJlc2ggZGVyaXZlZCBtYW5hZ2VkIGlucHV0c2ApO1xuICAgICAgc291cmNlSGFzaGVzW2ZpbGVdID0gZXhwZWN0ZWQ7XG4gICAgfVxuICAgIGlucHV0cy5wdXNoKC4uLmV4dHJhLmlucHV0cy5tYXAoKGVudHJ5KSA9PiBhcnRpZmFjdChlbnRyeS51cmwsIGVudHJ5Lmhhc2gsIGVudHJ5LmRlc3RpbmF0aW9uLCBlbnRyeS5wbGF0Zm9ybXMpKSk7XG4gIH1cbiAgY29uc3QgYm9vdHN0cmFwRmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLWJvb3RzdHJhcC5qc29uXCIpO1xuICBjb25zdCByZWdpc3RyeUZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1yZWdpc3RyeS5qc29uLmJyXCIpO1xuICBjb25zdCByZWdpc3RyeSA9IHJlZ2lzdHJ5Qnl0ZXMgPz8gKGV4aXN0c1N5bmMocmVnaXN0cnlGaWxlKSA/IHJlYWRGaWxlU3luYyhyZWdpc3RyeUZpbGUpIDogdW5kZWZpbmVkKTtcbiAgaWYgKHJlZ2lzdHJ5KSBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLXJlZ2lzdHJ5Lmpzb24uYnJcIl0gPSBzaGEyNTYocmVnaXN0cnkpO1xuICBjb25zdCBib290c3RyYXAgPSBleGlzdHNTeW5jKGJvb3RzdHJhcEZpbGUpXG4gICAgPyByZWNvcmQoSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoYm9vdHN0cmFwRmlsZSwgXCJ1dGY4XCIpKSwgXCJJbnZhbGlkIG1hbmFnZWQgYm9vdHN0cmFwXCIpXG4gICAgOiB1bmRlZmluZWQ7XG4gIGlmIChib290c3RyYXApIHtcbiAgICBpZiAoYm9vdHN0cmFwLnNjaGVtYV92ZXJzaW9uICE9PSAxKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmtub3duIG1hbmFnZWQgYm9vdHN0cmFwIHNjaGVtYVwiKTtcbiAgICBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLWJvb3RzdHJhcC5qc29uXCJdID0gc2hhMjU2KHJlYWRGaWxlU3luYyhib290c3RyYXBGaWxlKSk7XG4gICAgZm9yIChjb25zdCBbcGF0aCwgZW50cnldIG9mIE9iamVjdC5lbnRyaWVzKFxuICAgICAgcmVjb3JkKHJlY29yZChib290c3RyYXAucGFja2FnZV9sb2NrLCBcIkludmFsaWQgYm9vdHN0cmFwIGxvY2tcIikucGFja2FnZXMsIFwiSW52YWxpZCBib290c3RyYXAgcGFja2FnZXNcIiksXG4gICAgKSkge1xuICAgICAgaWYgKCFwYXRoKSBjb250aW51ZTtcbiAgICAgIGNvbnN0IHZhbHVlID0gcmVjb3JkKGVudHJ5LCBcIkludmFsaWQgYm9vdHN0cmFwIHBhY2thZ2VcIik7XG4gICAgICBjb25zdCBzZWxlY3RlZCA9IHBsYXRmb3JtcyhwYWNrYWdlUGxhdGZvcm0odmFsdWUpKTtcbiAgICAgIGlmIChzZWxlY3RlZC5sZW5ndGgpXG4gICAgICAgIGlucHV0cy5wdXNoKFxuICAgICAgICAgIGFydGlmYWN0KFxuICAgICAgICAgICAgc3RyaW5nKHZhbHVlLnJlc29sdmVkLCBcIkludmFsaWQgYm9vdHN0cmFwIFVSTFwiKSxcbiAgICAgICAgICAgIHZhbHVlLmludGVncml0eSxcbiAgICAgICAgICAgIGBib290c3RyYXAvJHtwYXRoLnJlcGxhY2VBbGwoXCIvXCIsIFwiLVwiKX0udGd6YCxcbiAgICAgICAgICAgIHNlbGVjdGVkLFxuICAgICAgICAgICksXG4gICAgICAgICk7XG4gICAgfVxuICB9XG4gIGNvbnN0IGRlc3RpbmF0aW9ucyA9IG5ldyBNYXA8c3RyaW5nLCBNYW5hZ2VkU291cmNlPigpO1xuICBmb3IgKGNvbnN0IGVudHJ5IG9mIGlucHV0cykge1xuICAgIGNvbnN0IHByZXZpb3VzID0gZGVzdGluYXRpb25zLmdldChlbnRyeS5kZXN0aW5hdGlvbik7XG4gICAgaWYgKHByZXZpb3VzICYmIEpTT04uc3RyaW5naWZ5KHByZXZpb3VzKSAhPT0gSlNPTi5zdHJpbmdpZnkoZW50cnkpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBDb25mbGljdGluZyBtYW5hZ2VkIGlucHV0OiAke2VudHJ5LmRlc3RpbmF0aW9ufWApO1xuICAgIGRlc3RpbmF0aW9ucy5zZXQoZW50cnkuZGVzdGluYXRpb24sIGVudHJ5KTtcbiAgfVxuICByZXR1cm4gbWFuYWdlZERlY2xhcmF0aW9uKHtcbiAgICBzY2hlbWFfdmVyc2lvbjogMSxcbiAgICBzb3VyY2VfaGFzaGVzOiBPYmplY3QuZnJvbUVudHJpZXMoT2JqZWN0LmVudHJpZXMoc291cmNlSGFzaGVzKS5zb3J0KCkpLFxuICAgIC4uLihib290c3RyYXAgPyB7IGJvb3RzdHJhcDogdHJ1ZSB9IDoge30pLFxuICAgIC4uLihyZWdpc3RyeSA/IHsgcmVnaXN0cnk6IHRydWUgfSA6IHt9KSxcbiAgICBpbnB1dHM6IFsuLi5kZXN0aW5hdGlvbnMudmFsdWVzKCldLnNvcnQoKGEsIGIpID0+XG4gICAgICBhLmRlc3RpbmF0aW9uIDwgYi5kZXN0aW5hdGlvbiA/IC0xIDogYS5kZXN0aW5hdGlvbiA+IGIuZGVzdGluYXRpb24gPyAxIDogMCxcbiAgICApLFxuICB9KTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsVUFBVSxRQUFRLFNBQVMsUUFBUSxTQUFTLG9CQUFvQjtBQUN6RSxTQUFTLDJCQUEyQjtBQUNwQyxTQUE2QixlQUFlLDBCQUEwQjtBQXlCdEUsU0FBUyxrQkFBa0I7QUFDM0IsU0FBUyxZQUFZLG9CQUFvQjtBQUN6QyxTQUFTLFVBQVUsWUFBWTtBQUMvQixTQUFTLGlCQUFpQjtBQUMxQixTQUFTLGNBQWMsb0JBQW9CO0FBQzNDO0FBQUEsRUFDRTtBQUFBLEVBQ0E7QUFBQSxFQUNBO0FBQUEsRUFDQTtBQUFBLEVBQ0E7QUFBQSxPQUNLO0FBQ1AsU0FBUyxnQkFBZ0IsY0FBYyxvQkFBb0I7QUFFM0QsU0FBUyxnQkFBZ0IsT0FBaUQ7QUFDeEUsU0FBTyxPQUFPO0FBQUEsSUFDWixDQUFDLE1BQU0sT0FBTyxNQUFNLEVBQUU7QUFBQSxNQUFRLENBQUMsUUFDN0IsTUFBTSxHQUFHLE1BQU0sU0FBWSxDQUFDLElBQUksQ0FBQyxDQUFDLEtBQUssUUFBUSxNQUFNLEdBQUcsR0FBRywwQkFBMEIsQ0FBQyxDQUFDO0FBQUEsSUFDekY7QUFBQSxFQUNGO0FBQ0Y7QUFFTyxTQUFTLFlBQVksT0FBeUI7QUFDbkQsUUFBTSxXQUFXLE9BQU8sT0FBTywyQkFBMkI7QUFDMUQsU0FBTztBQUFBLElBQ0wsVUFBVSxPQUFPO0FBQUEsTUFDZixPQUFPLFFBQVEsT0FBTyxTQUFTLFlBQVksQ0FBQyxHQUFHLDJCQUEyQixDQUFDLEVBQUUsSUFBSSxDQUFDLENBQUMsTUFBTSxHQUFHLE1BQU07QUFDaEcsY0FBTSxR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SyxVQUFVLFFBQVEsTUFBTSxLQUFLLFVBQVUsS0FBSztBQUMvRCxZQUFNLElBQUksTUFBTSw4QkFBOEIsTUFBTSxXQUFXLEVBQUU7QUFDbkUsaUJBQWEsSUFBSSxNQUFNLGFBQWEsS0FBSztBQUFBLEVBQzNDO0FBQ0EsU0FBTyxtQkFBbUI7QUFBQSxJQUN4QixnQkFBZ0I7QUFBQSxJQUNoQixlQUFlLE9BQU8sWUFBWSxPQUFPLFFBQVEsWUFBWSxFQUFFLEtBQUssQ0FBQztBQUFBLElBQ3JFLEdBQUksWUFBWSxFQUFFLFdBQVcsS0FBSyxJQUFJLENBQUM7QUFBQSxJQUN2QyxHQUFJLFdBQVcsRUFBRSxVQUFVLEtBQUssSUFBSSxDQUFDO0FBQUEsSUFDckMsUUFBUSxDQUFDLEdBQUcsYUFBYSxPQUFPLENBQUMsRUFBRTtBQUFBLE1BQUssQ0FBQyxHQUFHLE1BQzFDLEVBQUUsY0FBYyxFQUFFLGNBQWMsS0FBSyxFQUFFLGNBQWMsRUFBRSxjQUFjLElBQUk7QUFBQSxJQUMzRTtBQUFBLEVBQ0YsQ0FBQztBQUNIOyIsIm5hbWVzIjpbInBsYXRmb3JtcyIsInNoYTI1NiIsInJvb3QiXSwiZmlsZSI6ImFwcC9zcmMvY29yZS9leGVjdXRpb24vZW52aXJvbm1lbnRzL21hbmFnZWQvbWFuYWdlZC1jaGVjay1pbnB1dHMubWpzIn0=
