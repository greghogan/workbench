// Generated from managed-check-inputs.mts; edit the TypeScript source.
import { assertGradleChecksums, mavenChecksums } from "../../../toolchains/maven/maven-lock.mjs";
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
import {
  luaArchiveDestination,
  luaInputFiles,
  luaLockFile,
  luaRockspecDestination,
  readLuaArchives
} from "../../../toolchains/lua-lock.mjs";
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
const gradleVerification = "gradle/verification-metadata.xml";
function mavenCheckInputs(root) {
  const checksums = mavenChecksums(text(root, ".mvn/checksums/checksums.sha256"));
  if (existsSync(join(root, gradleVerification))) assertGradleChecksums(text(root, gradleVerification), checksums);
  const originsFile = ".mvn/checksums/origins.json";
  const origins = existsSync(join(root, originsFile)) ? stringRecord(JSON.parse(text(root, originsFile)), "Invalid Maven artifact origins") : {};
  for (const [path, origin] of Object.entries(origins)) {
    if (!checksums.has(path) || !new URL(origin).pathname.endsWith("/" + path))
      throw new Error(`Maven origin does not match a locked artifact: ${path}`);
  }
  return Array.from(
    checksums,
    ([path, digest]) => artifact(
      origins[path] ?? `https://maven-central.storage-download.googleapis.com/maven2/${path}`,
      sri(digest),
      `maven/${path}`
    )
  );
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
    [
      luaLockFile,
      (root2) => readLuaArchives(root2).flatMap((archive) => [
        artifact(archive.url, sri(archive.sha256), luaArchiveDestination(archive)),
        ...archive.rockspec ? [artifact(archive.rockspec.url, sri(archive.rockspec.sha256), luaRockspecDestination(archive))] : [],
        ...archive.signature ? [artifact(archive.signature.url, sri(archive.signature.sha256), luaArchiveDestination(archive) + ".sig")] : []
      ]),
      luaInputFiles
    ],
    [
      ".mvn/checksums/checksums.sha256",
      mavenCheckInputs,
      ["pom.xml", ".mvn/checksums/checksums.sha256", ".mvn/checksums/origins.json", gradleVerification]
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtY2hlY2staW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBhc3NlcnRHcmFkbGVDaGVja3N1bXMsIG1hdmVuQ2hlY2tzdW1zIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvbWF2ZW4vbWF2ZW4tbG9jay5tanNcIjtcbmltcG9ydCB7IHJlcXVpcmVkLCByZWNvcmQsIHJlY29yZHMsIHN0cmluZywgc3RyaW5ncywgc3RyaW5nUmVjb3JkIH0gZnJvbSBcIi4uLy4uLy4uL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgZGVwZW5kZW5jeUlucHV0SGFzaCB9IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL2RlcGVuZGVuY3ktaWRlbnRpdHkubWpzXCI7XG5pbXBvcnQgeyB0eXBlIE1hbmFnZWRTb3VyY2UsIG1hbmFnZWRTb3VyY2UsIG1hbmFnZWREZWNsYXJhdGlvbiB9IGZyb20gXCIuL21hbmFnZWQtc291cmNlLWNvbnRyYWN0Lm1qc1wiO1xuZXhwb3J0IGludGVyZmFjZSBQYWNrYWdlUGxhdGZvcm0ge1xuICBvcz86IHN0cmluZ1tdO1xuICBjcHU/OiBzdHJpbmdbXTtcbiAgbGliYz86IHN0cmluZ1tdO1xufVxuZXhwb3J0IGludGVyZmFjZSBOcG1Mb2NrZWRQYWNrYWdlIGV4dGVuZHMgUGFja2FnZVBsYXRmb3JtIHtcbiAgcmVzb2x1dGlvbj86IHsgdGFyYmFsbD86IHN0cmluZzsgaW50ZWdyaXR5Pzogc3RyaW5nIH07XG59XG5leHBvcnQgaW50ZXJmYWNlIE5wbUxvY2sge1xuICBwYWNrYWdlcz86IFJlY29yZDxzdHJpbmcsIE5wbUxvY2tlZFBhY2thZ2U+O1xufVxuZXhwb3J0IGludGVyZmFjZSBCb290c3RyYXBQYWNrYWdlIGV4dGVuZHMgUGFja2FnZVBsYXRmb3JtIHtcbiAgdmVyc2lvbjogc3RyaW5nO1xuICByZXNvbHZlZDogc3RyaW5nO1xuICBpbnRlZ3JpdHk6IHN0cmluZztcbn1cbmV4cG9ydCBpbnRlcmZhY2UgTWFuYWdlZEJvb3RzdHJhcCB7XG4gIHNjaGVtYV92ZXJzaW9uOiBudW1iZXI7XG4gIHBhY2thZ2VfanNvbjogdW5rbm93bjtcbiAgcGFja2FnZV9sb2NrOiB7IHBhY2thZ2VzOiBSZWNvcmQ8c3RyaW5nLCBCb290c3RyYXBQYWNrYWdlPiB9O1xuICBwcm9vZnM6IHVua25vd25bXTtcbn1cbmltcG9ydCB0eXBlIHsgQmluYXJ5TGlrZSB9IGZyb20gXCJjcnlwdG9cIjtcblxuaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGJhc2VuYW1lLCBqb2luIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgcGFyc2VUb21sIH0gZnJvbSBcIi4uLy4uLy4uL2NvbmZpZ3VyYXRpb24vcnVudGltZS1wYXJzZXJzLm1qc1wiO1xuaW1wb3J0IHsgcG5wbVBhY2thZ2VzLCBwbnBtSWRlbnRpdHkgfSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9wbnBtLWxvY2subWpzXCI7XG5pbXBvcnQge1xuICByYWt1QXJjaGl2ZURlc3RpbmF0aW9uLFxuICByYWt1QXJjaGl2ZUludGVncml0eSxcbiAgcmFrdUlucHV0RmlsZXMsXG4gIHJha3VMb2NrRmlsZSxcbiAgcmVhZFJha3VMb2NrLFxufSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9yYWt1LWxvY2subWpzXCI7XG5pbXBvcnQgeyBjcGFuSW5wdXRGaWxlcywgY3BhbkxvY2tGaWxlLCByZWFkQ3BhbkxvY2sgfSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9jcGFuLWxvY2subWpzXCI7XG5pbXBvcnQge1xuICBsdWFBcmNoaXZlRGVzdGluYXRpb24sXG4gIGx1YUlucHV0RmlsZXMsXG4gIGx1YUxvY2tGaWxlLFxuICBsdWFSb2Nrc3BlY0Rlc3RpbmF0aW9uLFxuICByZWFkTHVhQXJjaGl2ZXMsXG59IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL2x1YS1sb2NrLm1qc1wiO1xuXG5mdW5jdGlvbiBwYWNrYWdlUGxhdGZvcm0odmFsdWU6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogUGFja2FnZVBsYXRmb3JtIHtcbiAgcmV0dXJuIE9iamVjdC5mcm9tRW50cmllcyhcbiAgICBbXCJvc1wiLCBcImNwdVwiLCBcImxpYmNcIl0uZmxhdE1hcCgoa2V5KSA9PlxuICAgICAgdmFsdWVba2V5XSA9PT0gdW5kZWZpbmVkID8gW10gOiBbW2tleSwgc3RyaW5ncyh2YWx1ZVtrZXldLCBcIkludmFsaWQgcGFja2FnZSBwbGF0Zm9ybVwiKV1dLFxuICAgICksXG4gICk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkTnBtTG9jayh2YWx1ZTogdW5rbm93bik6IE5wbUxvY2sge1xuICBjb25zdCBkb2N1bWVudCA9IHJlY29yZCh2YWx1ZSwgXCJJbnZhbGlkIG5wbSBsb2NrIGRvY3VtZW50XCIpO1xuICByZXR1cm4ge1xuICAgIHBhY2thZ2VzOiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgICBPYmplY3QuZW50cmllcyhyZWNvcmQoZG9jdW1lbnQucGFja2FnZXMgPz8ge30sIFwiSW52YWxpZCBucG0gbG9jayBwYWNrYWdlc1wiKSkubWFwKChbbmFtZSwgcmF3XSkgPT4ge1xuICAgICAgICBjb25zdCBlbnRyeSA9IHJlY29yZChyYXcsIFwiSW52YWxpZCBucG0gbG9jayBwYWNrYWdlXCIpO1xuICAgICAgICBjb25zdCByZXNvbHV0aW9uID1cbiAgICAgICAgICBlbnRyeS5yZXNvbHV0aW9uID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiByZWNvcmQoZW50cnkucmVzb2x1dGlvbiwgXCJJbnZhbGlkIHBhY2thZ2UgcmVzb2x1dGlvblwiKTtcbiAgICAgICAgcmV0dXJuIFtcbiAgICAgICAgICBuYW1lLFxuICAgICAgICAgIHtcbiAgICAgICAgICAgIC4uLnBhY2thZ2VQbGF0Zm9ybShlbnRyeSksXG4gICAgICAgICAgICAuLi4ocmVzb2x1dGlvblxuICAgICAgICAgICAgICA/IHtcbiAgICAgICAgICAgICAgICAgIHJlc29sdXRpb246IHtcbiAgICAgICAgICAgICAgICAgICAgLi4uKHJlc29sdXRpb24udGFyYmFsbCA9PT0gdW5kZWZpbmVkXG4gICAgICAgICAgICAgICAgICAgICAgPyB7fVxuICAgICAgICAgICAgICAgICAgICAgIDogeyB0YXJiYWxsOiBzdHJpbmcocmVzb2x1dGlvbi50YXJiYWxsLCBcIkludmFsaWQgcGFja2FnZSB0YXJiYWxsXCIpIH0pLFxuICAgICAgICAgICAgICAgICAgICAuLi4ocmVzb2x1dGlvbi5pbnRlZ3JpdHkgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgICAgICAgID8ge31cbiAgICAgICAgICAgICAgICAgICAgICA6IHsgaW50ZWdyaXR5OiBzdHJpbmcocmVzb2x1dGlvbi5pbnRlZ3JpdHksIFwiSW52YWxpZCBwYWNrYWdlIGludGVncml0eVwiKSB9KSxcbiAgICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICA6IHt9KSxcbiAgICAgICAgICB9LFxuICAgICAgICBdO1xuICAgICAgfSksXG4gICAgKSxcbiAgfTtcbn1cblxuY29uc3Qgc2hhMjU2ID0gKGJ5dGVzOiBCaW5hcnlMaWtlKSA9PiBjcmVhdGVIYXNoKFwic2hhMjU2XCIpLnVwZGF0ZShieXRlcykuZGlnZXN0KFwiaGV4XCIpO1xuY29uc3Qgc3JpID0gKGhleDogc3RyaW5nKSA9PiBgc2hhMjU2LSR7QnVmZmVyLmZyb20oaGV4LCBcImhleFwiKS50b1N0cmluZyhcImJhc2U2NFwiKX1gO1xuY29uc3QgdGV4dCA9IChyb290OiBzdHJpbmcsIG5hbWU6IHN0cmluZykgPT4gcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgbmFtZSksIFwidXRmOFwiKTtcblxuZnVuY3Rpb24gYXJ0aWZhY3QodXJsOiBzdHJpbmcsIGhhc2g6IHVua25vd24sIGRlc3RpbmF0aW9uOiBzdHJpbmcsIHBsYXRmb3Jtcz86IHN0cmluZ1tdKSB7XG4gIHJldHVybiBtYW5hZ2VkU291cmNlKHsgdXJsLCBoYXNoLCBkZXN0aW5hdGlvbiwgLi4uKHBsYXRmb3JtcyA/IHsgcGxhdGZvcm1zIH0gOiB7fSkgfSk7XG59XG5cbmZ1bmN0aW9uIHBsYXRmb3JtcyhlbnRyeTogUGFja2FnZVBsYXRmb3JtKSB7XG4gIGNvbnN0IGFjY2VwdHMgPSAodmFsdWVzOiBzdHJpbmdbXSB8IHVuZGVmaW5lZCwgc2VsZWN0ZWQ6IHN0cmluZykgPT5cbiAgICAhdmFsdWVzIHx8XG4gICAgKCF2YWx1ZXMuaW5jbHVkZXMoYCEke3NlbGVjdGVkfWApICYmXG4gICAgICAoIXZhbHVlcy5zb21lKCh2YWx1ZTogc3RyaW5nKSA9PiAhdmFsdWUuc3RhcnRzV2l0aChcIiFcIikpIHx8IHZhbHVlcy5pbmNsdWRlcyhzZWxlY3RlZCkpKTtcbiAgcmV0dXJuIFtcIng2NFwiLCBcImFybTY0XCJdXG4gICAgLmZpbHRlcigoYXJjaCkgPT4gYWNjZXB0cyhlbnRyeS5vcywgXCJsaW51eFwiKSAmJiBhY2NlcHRzKGVudHJ5LmNwdSwgYXJjaCkgJiYgYWNjZXB0cyhlbnRyeS5saWJjLCBcImdsaWJjXCIpKVxuICAgIC5tYXAoKGFyY2gpID0+IGBsaW51eC0ke2FyY2h9YCk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBucG1DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgcGFja2FnZXMgPSByZWFkTnBtTG9jayh7IHBhY2thZ2VzOiBwbnBtUGFja2FnZXModGV4dChyb290LCBcInBucG0tbG9jay55YW1sXCIpKSB9KS5wYWNrYWdlcyA/PyB7fTtcbiAgcmV0dXJuIE9iamVjdC5lbnRyaWVzKHBhY2thZ2VzKS5mbGF0TWFwKChba2V5LCBlbnRyeV0pID0+IHtcbiAgICBjb25zdCBzZWxlY3RlZCA9IHBsYXRmb3JtcyhlbnRyeSk7XG4gICAgaWYgKCFzZWxlY3RlZC5sZW5ndGgpIHJldHVybiBbXTtcbiAgICBjb25zdCB7IG5hbWUsIHZlcnNpb24gfSA9IHBucG1JZGVudGl0eShrZXkpO1xuICAgIGlmICghL15bQS1aYS16MC05LitfLV0rJC8udGVzdCh2ZXJzaW9uKSB8fCAhL14oQFthLXowLTkuXy1dK1xcLyk/W2EtejAtOS5fLV0rJC8udGVzdChuYW1lKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgVW5zdXBwb3J0ZWQgbG9ja2VkIG5wbSBzb3VyY2U6ICR7a2V5fWApO1xuICAgIGNvbnN0IHVybCA9XG4gICAgICBlbnRyeS5yZXNvbHV0aW9uPy50YXJiYWxsID8/XG4gICAgICBgaHR0cHM6Ly9yZWdpc3RyeS5ucG1qcy5vcmcvJHtuYW1lfS8tLyR7U3RyaW5nKG5hbWUuc3BsaXQoXCIvXCIpLmF0KC0xKSl9LSR7dmVyc2lvbn0udGd6YDtcbiAgICByZXR1cm4gW2FydGlmYWN0KHVybCwgZW50cnkucmVzb2x1dGlvbj8uaW50ZWdyaXR5LCBgbnBtLyR7bmFtZS5yZXBsYWNlQWxsKFwiL1wiLCBcIi1cIil9LSR7dmVyc2lvbn0udGd6YCwgc2VsZWN0ZWQpXTtcbiAgfSk7XG59XG5cbmNvbnN0IGdyYWRsZVZlcmlmaWNhdGlvbiA9IFwiZ3JhZGxlL3ZlcmlmaWNhdGlvbi1tZXRhZGF0YS54bWxcIjtcblxuZXhwb3J0IGZ1bmN0aW9uIG1hdmVuQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IGNoZWNrc3VtcyA9IG1hdmVuQ2hlY2tzdW1zKHRleHQocm9vdCwgXCIubXZuL2NoZWNrc3Vtcy9jaGVja3N1bXMuc2hhMjU2XCIpKTtcbiAgaWYgKGV4aXN0c1N5bmMoam9pbihyb290LCBncmFkbGVWZXJpZmljYXRpb24pKSkgYXNzZXJ0R3JhZGxlQ2hlY2tzdW1zKHRleHQocm9vdCwgZ3JhZGxlVmVyaWZpY2F0aW9uKSwgY2hlY2tzdW1zKTtcbiAgY29uc3Qgb3JpZ2luc0ZpbGUgPSBcIi5tdm4vY2hlY2tzdW1zL29yaWdpbnMuanNvblwiO1xuICBjb25zdCBvcmlnaW5zID0gZXhpc3RzU3luYyhqb2luKHJvb3QsIG9yaWdpbnNGaWxlKSlcbiAgICA/IHN0cmluZ1JlY29yZChKU09OLnBhcnNlKHRleHQocm9vdCwgb3JpZ2luc0ZpbGUpKSwgXCJJbnZhbGlkIE1hdmVuIGFydGlmYWN0IG9yaWdpbnNcIilcbiAgICA6IHt9O1xuICBmb3IgKGNvbnN0IFtwYXRoLCBvcmlnaW5dIG9mIE9iamVjdC5lbnRyaWVzKG9yaWdpbnMpKSB7XG4gICAgaWYgKCFjaGVja3N1bXMuaGFzKHBhdGgpIHx8ICFuZXcgVVJMKG9yaWdpbikucGF0aG5hbWUuZW5kc1dpdGgoXCIvXCIgKyBwYXRoKSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgTWF2ZW4gb3JpZ2luIGRvZXMgbm90IG1hdGNoIGEgbG9ja2VkIGFydGlmYWN0OiAke3BhdGh9YCk7XG4gIH1cbiAgcmV0dXJuIEFycmF5LmZyb20oY2hlY2tzdW1zLCAoW3BhdGgsIGRpZ2VzdF0pID0+XG4gICAgYXJ0aWZhY3QoXG4gICAgICBvcmlnaW5zW3BhdGhdID8/IGBodHRwczovL21hdmVuLWNlbnRyYWwuc3RvcmFnZS1kb3dubG9hZC5nb29nbGVhcGlzLmNvbS9tYXZlbjIvJHtwYXRofWAsXG4gICAgICBzcmkoZGlnZXN0KSxcbiAgICAgIGBtYXZlbi8ke3BhdGh9YCxcbiAgICApLFxuICApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieUxvY2tDaGVja3N1bXMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IGxvY2sgPSB0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpLnJlcGxhY2VBbGwoXCJcXHJcXG5cIiwgXCJcXG5cIik7XG4gIGNvbnN0IHNlY3Rpb24gPSAvKD86XnxcXG4pQ0hFQ0tTVU1TXFxuKFtcXHNcXFNdKj8pKD89XFxuW0EtWl18JCkvLmV4ZWMobG9jayk/LlsxXTtcbiAgaWYgKHNlY3Rpb24gPT09IHVuZGVmaW5lZCkgdGhyb3cgbmV3IEVycm9yKFwiUHJlcGFyZWQgZ2VtcyByZXF1aXJlIHRoZSBsb2NrJ3MgQ0hFQ0tTVU1TIHNlY3Rpb25cIik7XG4gIHJldHVybiBbLi4uc2VjdGlvbi5tYXRjaEFsbCgvXiB7Mn0oW0EtWmEtejAtOS5fLV0rKSBcXCgoW0EtWmEtejAtOS5fLV0rKVxcKSBzaGEyNTY9KFthLWYwLTldezY0fSkkL2dtKV0ubWFwKChtYXRjaCkgPT4ge1xuICAgIGNvbnN0IHZlcnNpb24gPSByZXF1aXJlZChtYXRjaFsyXSwgXCJNaXNzaW5nIGdlbSB2ZXJzaW9uXCIpO1xuICAgIHJldHVybiB7XG4gICAgICBhcmNoaXZlOiBgJHtTdHJpbmcobWF0Y2hbMV0pfS0ke3ZlcnNpb259LmdlbWAsXG4gICAgICB2ZXJzaW9uLFxuICAgICAgY2hlY2tzdW06IHJlcXVpcmVkKG1hdGNoWzNdLCBcIk1pc3NpbmcgZ2VtIGNoZWNrc3VtXCIpLFxuICAgIH07XG4gIH0pO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbG9ja2VkQnVuZGxlclZlcnNpb24ocm9vdDogc3RyaW5nKTogc3RyaW5nIHwgdW5kZWZpbmVkIHtcbiAgcmV0dXJuIC8oPzpefFxccj9cXG4pQlVORExFRCBXSVRIXFxyP1xcbiArKFswLTldKyg/OlxcLlswLTldKyl7Mn0pXFxzKiQvLmV4ZWModGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKSk/LlsxXTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHZlcmlmeUJ1bmRsZXJDaGVja3N1bShyb290OiBzdHJpbmcsIHZlcnNpb246IHN0cmluZywgc2hhMjU2OiBzdHJpbmcpOiB2b2lkIHtcbiAgaWYgKCEvXkNIRUNLU1VNU1xccj8kL20udGVzdCh0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpKSkgcmV0dXJuO1xuICBjb25zdCBzZWxlY3RlZCA9IHJ1YnlMb2NrQ2hlY2tzdW1zKHJvb3QpLmZpbmQoKHsgYXJjaGl2ZSB9KSA9PiBhcmNoaXZlID09PSBgYnVuZGxlci0ke3ZlcnNpb259LmdlbWApO1xuICBpZiAoc2VsZWN0ZWQgJiYgc2VsZWN0ZWQuY2hlY2tzdW0gIT09IHNoYTI1NilcbiAgICB0aHJvdyBuZXcgRXJyb3IoYEdlbWZpbGUubG9jazogQnVuZGxlciAke3ZlcnNpb259IGNoZWNrc3VtIGRpZmZlcnMgZnJvbSB0aGUgdHJ1c3RlZCBib290c3RyYXBgKTtcbn1cblxuZXhwb3J0IGNvbnN0IGdlbVB1Ymxpc2hlckZpbGUgPSBcIndvcmtiZW5jaC9nZW0tcHVibGlzaGVycy5qc29uXCI7XG5leHBvcnQgY29uc3QgZ2VtQXR0ZXN0YXRpb25VcmwgPSAoYXJjaGl2ZTogc3RyaW5nKSA9PlxuICBgaHR0cHM6Ly9ydWJ5Z2Vtcy5vcmcvYXBpL3YxL2F0dGVzdGF0aW9ucy8ke2FyY2hpdmUuc2xpY2UoMCwgLTQpfS5qc29uYDtcblxuZXhwb3J0IGZ1bmN0aW9uIGdlbVB1Ymxpc2hlcnMocm9vdDogc3RyaW5nKTogTWFwPHN0cmluZywgeyBwdWJsaXNoZXI6IHN0cmluZzsgcHJvb2Zfc2hhMjU2OiBzdHJpbmc7IGJ1bmRsZT86IHN0cmluZyB9PiB7XG4gIGlmICghZXhpc3RzU3luYyhqb2luKHJvb3QsIGdlbVB1Ymxpc2hlckZpbGUpKSkgcmV0dXJuIG5ldyBNYXAoKTtcbiAgcmV0dXJuIG5ldyBNYXAoXG4gICAgT2JqZWN0LmVudHJpZXMocmVjb3JkKEpTT04ucGFyc2UodGV4dChyb290LCBnZW1QdWJsaXNoZXJGaWxlKSksIFwiSW52YWxpZCBnZW0gcHVibGlzaGVyc1wiKSkubWFwKChbbmFtZSwgdmFsdWVdKSA9PiB7XG4gICAgICBjb25zdCBlbnRyeSA9IHJlY29yZCh2YWx1ZSwgXCJJbnZhbGlkIGdlbSBwdWJsaXNoZXIgZW50cnlcIik7XG4gICAgICBjb25zdCBwdWJsaXNoZXIgPSBzdHJpbmcoZW50cnkucHVibGlzaGVyLCBcIk1pc3NpbmcgZ2VtIHB1Ymxpc2hlclwiKTtcbiAgICAgIGNvbnN0IHByb29mID0gc3RyaW5nKGVudHJ5LnByb29mX3NoYTI1NiwgXCJNaXNzaW5nIFJ1YnlHZW1zIHByb29mIGRpZ2VzdFwiKTtcbiAgICAgIGlmICghL15odHRwczpcXC9cXC9naXRodWJcXC5jb21cXC9bXlxcc10rJC8udGVzdChwdWJsaXNoZXIpIHx8ICEvXlthLWYwLTldezY0fSQvLnRlc3QocHJvb2YpKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYEludmFsaWQgcHVibGlzaGVyIG9yIHByb29mIGRpZ2VzdCBmb3IgJHtuYW1lfWApO1xuICAgICAgY29uc3QgYnVuZGxlID1cbiAgICAgICAgZW50cnkuYnVuZGxlID09PSB1bmRlZmluZWRcbiAgICAgICAgICA/IHVuZGVmaW5lZFxuICAgICAgICAgIDogSlNPTi5zdHJpbmdpZnkocmVjb3JkKGVudHJ5LmJ1bmRsZSwgXCJJbnZhbGlkIFJ1YnlHZW1zIGF0dGVzdGF0aW9uIGJ1bmRsZVwiKSk7XG4gICAgICBpZiAoYnVuZGxlICE9PSB1bmRlZmluZWQgJiYgc2hhMjU2KGJ1bmRsZSkgIT09IHByb29mKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYFJldGFpbmVkIFJ1YnlHZW1zIGF0dGVzdGF0aW9uIGRvZXMgbm90IG1hdGNoIGl0cyBkaWdlc3QgZm9yICR7bmFtZX1gKTtcbiAgICAgIHJldHVybiBbbmFtZSwgeyBwdWJsaXNoZXIsIHByb29mX3NoYTI1NjogcHJvb2YsIC4uLihidW5kbGUgPT09IHVuZGVmaW5lZCA/IHt9IDogeyBidW5kbGUgfSkgfV07XG4gICAgfSksXG4gICk7XG59XG5cbi8qKiBSZWdpc3RyeSBxdWVyaWVzIG11c3QgbmV2ZXIgc2VuZCBwcml2YXRlLCBHaXQgb3IgcGF0aCBkZXBlbmRlbmN5IG5hbWVzIHRvIFJ1YnlHZW1zLiAqL1xuZXhwb3J0IGZ1bmN0aW9uIHB1YmxpY0dlbUFyY2hpdmVzKHJvb3Q6IHN0cmluZyk6IFNldDxzdHJpbmc+IHtcbiAgY29uc3QgZm91bmQgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgZm9yIChjb25zdCBzZWN0aW9uIG9mIHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIilcbiAgICAucmVwbGFjZUFsbChcIlxcclxcblwiLCBcIlxcblwiKVxuICAgIC5zcGxpdCgvXig/PVtBLVpdKS9tKSkge1xuICAgIGlmICghc2VjdGlvbi5zdGFydHNXaXRoKFwiR0VNXFxuXCIpKSBjb250aW51ZTtcbiAgICBjb25zdCByZW1vdGVzID0gWy4uLnNlY3Rpb24ubWF0Y2hBbGwoL14gezJ9cmVtb3RlOiAoLispJC9nbSldO1xuICAgIGlmIChyZW1vdGVzLmxlbmd0aCA+IDEgJiYgcmVtb3Rlcy5zb21lKChtKSA9PiAvXmh0dHBzOlxcL1xcL3J1YnlnZW1zXFwub3JnXFwvPyQvLnRlc3QobVsxXSA/PyBcIlwiKSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoXCJUaGUgbG9jayBtdXN0IGRpc3Rpbmd1aXNoIFJ1YnlHZW1zIGZyb20gb3RoZXIgcmVnaXN0cmllcyBiZWZvcmUgdmVyaWZ5aW5nIGl0cyBwdWJsaXNoZXJzXCIpO1xuICAgIGlmIChyZW1vdGVzLmxlbmd0aCAhPT0gMSB8fCAhL15odHRwczpcXC9cXC9ydWJ5Z2Vtc1xcLm9yZ1xcLz8kLy50ZXN0KHJlbW90ZXNbMF0/LlsxXSA/PyBcIlwiKSkgY29udGludWU7XG4gICAgZm9yIChjb25zdCBtYXRjaCBvZiBzZWN0aW9uLm1hdGNoQWxsKC9eIHs0fShbQS1aYS16MC05Ll8tXSspIFxcKChbQS1aYS16MC05Ll8tXSspXFwpJC9nbSkpXG4gICAgICBmb3VuZC5hZGQoYCR7U3RyaW5nKG1hdGNoWzFdKX0tJHtTdHJpbmcobWF0Y2hbMl0pfS5nZW1gKTtcbiAgfVxuICByZXR1cm4gZm91bmQ7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBydWJ5TWFuYWdlZFBsYXRmb3Jtcyh2ZXJzaW9uOiBzdHJpbmcpIHtcbiAgY29uc3QgcGxhdGZvcm0gPSB2ZXJzaW9uLnJlcGxhY2UoL15bMC05XSsoPzpcXC5bMC05XSspKig/OlxcLnByZVxcLlswLTldKyk/LywgXCJcIik7XG4gIHJldHVybiAhcGxhdGZvcm1cbiAgICA/IFtcImxpbnV4LXg2NFwiLCBcImxpbnV4LWFybTY0XCJdXG4gICAgOiBwbGF0Zm9ybSA9PT0gXCIteDg2XzY0LWxpbnV4LWdudVwiXG4gICAgICA/IFtcImxpbnV4LXg2NFwiXVxuICAgICAgOiBwbGF0Zm9ybSA9PT0gXCItYWFyY2g2NC1saW51eC1nbnVcIlxuICAgICAgICA/IFtcImxpbnV4LWFybTY0XCJdXG4gICAgICAgIDogW107XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBydWJ5Q2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IHB1Ymxpc2hlcnMgPSBnZW1QdWJsaXNoZXJzKHJvb3QpO1xuICBjb25zdCBwdWJsaWNBcmNoaXZlcyA9IHB1YmxpY0dlbUFyY2hpdmVzKHJvb3QpO1xuICAvLyBCdW5kbGVyIGlzIGluIENIRUNLU1VNUyBhbmQgQlVORExFRCBXSVRIIGV2ZW4gd2hlbiBpdCBpcyBhYnNlbnQgZnJvbSB0aGUgcHJvamVjdCdzIEdFTSBzcGVjcy5cbiAgY29uc3QgYm9vdHN0cmFwID0gbG9ja2VkQnVuZGxlclZlcnNpb24ocm9vdCk7XG4gIGlmIChib290c3RyYXApIHB1YmxpY0FyY2hpdmVzLmFkZChgYnVuZGxlci0ke2Jvb3RzdHJhcH0uZ2VtYCk7XG4gIHJldHVybiBydWJ5TG9ja0NoZWNrc3Vtcyhyb290KS5mbGF0TWFwKCh7IGFyY2hpdmUsIHZlcnNpb24sIGNoZWNrc3VtIH0pID0+IHtcbiAgICBjb25zdCBzZWxlY3RlZCA9IHJ1YnlNYW5hZ2VkUGxhdGZvcm1zKHZlcnNpb24pO1xuICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgaWYgKCFwdWJsaWNBcmNoaXZlcy5oYXMoYXJjaGl2ZSkpIHJldHVybiBbXTtcbiAgICBjb25zdCBwaW4gPSBwdWJsaXNoZXJzLmdldChhcmNoaXZlKTtcbiAgICByZXR1cm4gW1xuICAgICAgYXJ0aWZhY3QoYGh0dHBzOi8vcnVieWdlbXMub3JnL2Rvd25sb2Fkcy8ke2FyY2hpdmV9YCwgc3JpKGNoZWNrc3VtKSwgYGdlbXMvJHthcmNoaXZlfWAsIHNlbGVjdGVkKSxcbiAgICAgIC4uLihwaW4/LmJ1bmRsZSA9PT0gdW5kZWZpbmVkXG4gICAgICAgID8gW1xuICAgICAgICAgICAgYXJ0aWZhY3QoXG4gICAgICAgICAgICAgIGdlbUF0dGVzdGF0aW9uVXJsKGFyY2hpdmUpLFxuICAgICAgICAgICAgICBzcmkocGluPy5wcm9vZl9zaGEyNTYgPz8gc2hhMjU2KFwiW11cIikpLFxuICAgICAgICAgICAgICBgZ2VtLXByb29mcy8ke2FyY2hpdmV9Lmpzb25gLFxuICAgICAgICAgICAgICBzZWxlY3RlZCxcbiAgICAgICAgICAgICksXG4gICAgICAgICAgXVxuICAgICAgICA6IFtdKSxcbiAgICBdO1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNhcmdvQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IGxvY2sgPSBwYXJzZVRvbWwodGV4dChyb290LCBcIkNhcmdvLmxvY2tcIikpO1xuICByZXR1cm4gcmVjb3Jkcyhsb2NrLnBhY2thZ2UsIFwiSW52YWxpZCBDYXJnbyBsb2NrIHBhY2thZ2VzXCIpXG4gICAgLmZpbHRlcigoZW50cnkpID0+IGVudHJ5LnNvdXJjZSlcbiAgICAubWFwKChlbnRyeSkgPT4ge1xuICAgICAgaWYgKFxuICAgICAgICBlbnRyeS5zb3VyY2UgIT09IFwicmVnaXN0cnkraHR0cHM6Ly9naXRodWIuY29tL3J1c3QtbGFuZy9jcmF0ZXMuaW8taW5kZXhcIiB8fFxuICAgICAgICB0eXBlb2YgZW50cnkuY2hlY2tzdW0gIT09IFwic3RyaW5nXCIgfHxcbiAgICAgICAgIS9eW2EtZjAtOV17NjR9JC8udGVzdChlbnRyeS5jaGVja3N1bSlcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBVbnN1cHBvcnRlZCBsb2NrZWQgQ2FyZ28gc291cmNlOiAke1N0cmluZyhlbnRyeS5uYW1lKX1gKTtcbiAgICAgIGNvbnN0IGNyYXRlID0gc3RyaW5nKGVudHJ5Lm5hbWUsIFwiTWlzc2luZyBjcmF0ZSBuYW1lXCIpLFxuICAgICAgICB2ZXJzaW9uID0gc3RyaW5nKGVudHJ5LnZlcnNpb24sIFwiTWlzc2luZyBjcmF0ZSB2ZXJzaW9uXCIpO1xuICAgICAgY29uc3QgbmFtZSA9IGAke2NyYXRlfS0ke3ZlcnNpb259LmNyYXRlYDtcbiAgICAgIHJldHVybiBhcnRpZmFjdChgaHR0cHM6Ly9zdGF0aWMuY3JhdGVzLmlvL2NyYXRlcy8ke2NyYXRlfS8ke25hbWV9YCwgc3JpKGVudHJ5LmNoZWNrc3VtKSwgYGNhcmdvLyR7bmFtZX1gKTtcbiAgICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHB5dGhvbkNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gcGFyc2VUb21sKHRleHQocm9vdCwgXCJ1di5sb2NrXCIpKTtcbiAgcmV0dXJuIHJlY29yZHMobG9jay5wYWNrYWdlLCBcIkludmFsaWQgUHl0aG9uIGxvY2sgcGFja2FnZXNcIikuZmxhdE1hcCgoZW50cnkpID0+XG4gICAgW1xuICAgICAgLi4uKGVudHJ5LnNkaXN0ID09PSB1bmRlZmluZWQgPyBbXSA6IFtyZWNvcmQoZW50cnkuc2Rpc3QsIFwiSW52YWxpZCBzb3VyY2UgZGlzdHJpYnV0aW9uXCIpXSksXG4gICAgICAuLi5yZWNvcmRzKGVudHJ5LndoZWVscyA/PyBbXSwgXCJJbnZhbGlkIGxvY2tlZCB3aGVlbHNcIiksXG4gICAgXS5mbGF0TWFwKCh2YWx1ZSkgPT4ge1xuICAgICAgY29uc3QgZmlsZSA9IHtcbiAgICAgICAgdXJsOiBzdHJpbmcodmFsdWUudXJsLCBcIkludmFsaWQgUHl0aG9uIGFydGlmYWN0IFVSTFwiKSxcbiAgICAgICAgaGFzaDogc3RyaW5nKHZhbHVlLmhhc2gsIFwiSW52YWxpZCBQeXRob24gYXJ0aWZhY3QgaGFzaFwiKSxcbiAgICAgIH07XG4gICAgICBjb25zdCBuYW1lID0gYmFzZW5hbWUobmV3IFVSTChmaWxlLnVybCkucGF0aG5hbWUpO1xuICAgICAgY29uc3Qgc2VsZWN0ZWQgPVxuICAgICAgICAhbmFtZS5lbmRzV2l0aChcIi53aGxcIikgfHwgbmFtZS5lbmRzV2l0aChcIi1hbnkud2hsXCIpXG4gICAgICAgICAgPyBbXCJsaW51eC14NjRcIiwgXCJsaW51eC1hcm02NFwiXVxuICAgICAgICAgIDogW1wieDY0XCIsIFwiYXJtNjRcIl1cbiAgICAgICAgICAgICAgLmZpbHRlcigoYXJjaCkgPT4gbmV3IFJlZ0V4cChgbWFueWxpbnV4W14vXSoke2FyY2ggPT09IFwieDY0XCIgPyBcIng4Nl82NFwiIDogXCJhYXJjaDY0XCJ9YCkudGVzdChuYW1lKSlcbiAgICAgICAgICAgICAgLm1hcCgoYXJjaCkgPT4gYGxpbnV4LSR7YXJjaH1gKTtcbiAgICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgICBpZiAoIS9ec2hhMjU2OlthLWYwLTldezY0fSQvLnRlc3QoZmlsZS5oYXNoKSkgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIGxvY2tlZCBQeXRob24gaW50ZWdyaXR5OiAke25hbWV9YCk7XG4gICAgICByZXR1cm4gW2FydGlmYWN0KGZpbGUudXJsLCBzcmkoZmlsZS5oYXNoLnNsaWNlKDcpKSwgYHB5dGhvbi8ke25hbWV9YCwgc2VsZWN0ZWQpXTtcbiAgICB9KSxcbiAgKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGNvbXBvc2VyQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIHJldHVybiBbXCIuXCIsIFwidG9vbHNcIiwgXCJ0b29scy9jb21wYXRcIl0uZmxhdE1hcCgoZGlyZWN0b3J5KSA9PiB7XG4gICAgY29uc3QgYmFzZSA9IGpvaW4ocm9vdCwgZGlyZWN0b3J5KTtcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihiYXNlLCBcImNvbXBvc2VyLmxvY2tcIikpKSByZXR1cm4gW107XG4gICAgY29uc3QgbG9jayA9IHJlY29yZChKU09OLnBhcnNlKHRleHQoYmFzZSwgXCJjb21wb3Nlci5sb2NrXCIpKSwgXCJJbnZhbGlkIENvbXBvc2VyIGxvY2tcIik7XG4gICAgY29uc3QgY2hlY2tzdW1zID0gc3RyaW5nUmVjb3JkKEpTT04ucGFyc2UodGV4dChiYXNlLCBcIi5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiKSksIFwiSW52YWxpZCBDb21wb3NlciBjaGVja3N1bXNcIik7XG4gICAgcmV0dXJuIFtcbiAgICAgIC4uLnJlY29yZHMobG9jay5wYWNrYWdlcywgXCJJbnZhbGlkIENvbXBvc2VyIHBhY2thZ2VzXCIpLFxuICAgICAgLi4ucmVjb3Jkcyhsb2NrW1wicGFja2FnZXMtZGV2XCJdLCBcIkludmFsaWQgQ29tcG9zZXIgZGV2IHBhY2thZ2VzXCIpLFxuICAgIF1cbiAgICAgIC5tYXAoKGVudHJ5KSA9PiAoeyBlbnRyeSwgZGlzdDogcmVjb3JkKGVudHJ5LmRpc3QsIFwiTWlzc2luZyBDb21wb3NlciBkaXN0cmlidXRpb25cIikgfSkpXG4gICAgICAuZmlsdGVyKCh7IGRpc3QgfSkgPT4gZGlzdC50eXBlICE9PSBcInBhdGhcIilcbiAgICAgIC5tYXAoKHsgZW50cnksIGRpc3QgfSkgPT4gKHtcbiAgICAgICAgbmFtZTogc3RyaW5nKGVudHJ5Lm5hbWUsIFwiTWlzc2luZyBDb21wb3NlciBwYWNrYWdlIG5hbWVcIiksXG4gICAgICAgIHZlcnNpb246IHN0cmluZyhlbnRyeS52ZXJzaW9uLCBcIk1pc3NpbmcgQ29tcG9zZXIgcGFja2FnZSB2ZXJzaW9uXCIpLFxuICAgICAgICBkaXN0LFxuICAgICAgfSkpXG4gICAgICAubWFwKChlbnRyeSkgPT4ge1xuICAgICAgICBjb25zdCByZWZlcmVuY2UgPVxuICAgICAgICAgIGVudHJ5LmRpc3QucmVmZXJlbmNlID09PSB1bmRlZmluZWQgfHwgZW50cnkuZGlzdC5yZWZlcmVuY2UgPT09IG51bGxcbiAgICAgICAgICAgID8gXCJcIlxuICAgICAgICAgICAgOiBzdHJpbmcoZW50cnkuZGlzdC5yZWZlcmVuY2UsIFwiSW52YWxpZCBkaXN0cmlidXRpb24gcmVmZXJlbmNlXCIpO1xuICAgICAgICBjb25zdCBrZXkgPSBgJHtlbnRyeS5uYW1lfUAke2VudHJ5LnZlcnNpb259IyR7cmVmZXJlbmNlfWA7XG4gICAgICAgIGNvbnN0IGRpZ2VzdCA9IGNoZWNrc3Vtc1trZXldO1xuICAgICAgICBpZiAoIWRpZ2VzdCB8fCAhL15bYS1mMC05XXs2NH0kLy50ZXN0KGRpZ2VzdCkpIHRocm93IG5ldyBFcnJvcihgTWlzc2luZyByZXZpZXdlZCBDb21wb3NlciBpbnRlZ3JpdHk6ICR7a2V5fWApO1xuICAgICAgICByZXR1cm4gYXJ0aWZhY3QoXG4gICAgICAgICAgc3RyaW5nKGVudHJ5LmRpc3QudXJsLCBcIkludmFsaWQgQ29tcG9zZXIgVVJMXCIpLFxuICAgICAgICAgIHNyaShkaWdlc3QpLFxuICAgICAgICAgIGBjb21wb3Nlci8ke2RpcmVjdG9yeSA9PT0gXCIuXCIgPyBcImFwcGxpY2F0aW9uXCIgOiBkaXJlY3Rvcnl9LyR7ZW50cnkubmFtZX0vJHtkaWdlc3R9LnppcGAsXG4gICAgICAgICk7XG4gICAgICB9KTtcbiAgfSk7XG59XG5cbi8qKiBBIGJ1aWxkZXIgY29uc3VtZXMgdGhlc2UgZGVwZW5kZW5jeSBpZGVudGl0aWVzOyBkZXBlbmRlbmN5IHJlc29sdXRpb24gc3RheXMgaW4gdGhlIGxhbmd1YWdlJ3MgbG9jay4gKi9cbmV4cG9ydCBmdW5jdGlvbiBtYW5hZ2VkQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nLCByZWdpc3RyeUJ5dGVzPzogQnVmZmVyKSB7XG4gIGNvbnN0IGlucHV0czogTWFuYWdlZFNvdXJjZVtdID0gW107XG4gIGNvbnN0IHNvdXJjZUhhc2hlczogUmVjb3JkPHN0cmluZywgc3RyaW5nPiA9IHt9O1xuICBmb3IgKGNvbnN0IFtmaWxlLCBnZW5lcmF0ZSwgc291cmNlc10gb2YgW1xuICAgIFtcbiAgICAgIFwicG5wbS1sb2NrLnlhbWxcIixcbiAgICAgIG5wbUNoZWNrSW5wdXRzLFxuICAgICAgW1wicGFja2FnZS5qc29uXCIsIFwicG5wbS1sb2NrLnlhbWxcIiwgXCJwbnBtLXdvcmtzcGFjZS55YW1sXCIsIFwiLnBucG1maWxlLmNqc1wiLCBcIi5ucG1yY1wiXSxcbiAgICBdLFxuICAgIFtcIkNhcmdvLmxvY2tcIiwgY2FyZ29DaGVja0lucHV0cywgW1wiQ2FyZ28udG9tbFwiLCBcIkNhcmdvLmxvY2tcIl1dLFxuICAgIFtcInV2LmxvY2tcIiwgcHl0aG9uQ2hlY2tJbnB1dHMsIFtcInB5cHJvamVjdC50b21sXCIsIFwidXYubG9ja1wiXV0sXG4gICAgW1wiR2VtZmlsZS5sb2NrXCIsIHJ1YnlDaGVja0lucHV0cywgW1wiR2VtZmlsZVwiLCBcIkdlbWZpbGUubG9ja1wiLCBnZW1QdWJsaXNoZXJGaWxlXV0sXG4gICAgW1xuICAgICAgY3BhbkxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgWy4uLnJlYWRDcGFuTG9jayhyb290KS5hcmNoaXZlc10ubWFwKChbcGF0aCwgZW50cnldKSA9PiBhcnRpZmFjdChlbnRyeS51cmwsIHNyaShlbnRyeS5zaGEyNTYpLCBgY3Bhbi8ke3BhdGh9YCkpLFxuICAgICAgY3BhbklucHV0RmlsZXMsXG4gICAgXSxcbiAgICBbXG4gICAgICByYWt1TG9ja0ZpbGUsXG4gICAgICAocm9vdDogc3RyaW5nKSA9PlxuICAgICAgICByZWFkUmFrdUxvY2socm9vdCkubWFwKChlbnRyeSkgPT5cbiAgICAgICAgICBhcnRpZmFjdChlbnRyeS51cmwsIHJha3VBcmNoaXZlSW50ZWdyaXR5KGVudHJ5KSwgcmFrdUFyY2hpdmVEZXN0aW5hdGlvbihlbnRyeSkpLFxuICAgICAgICApLFxuICAgICAgcmFrdUlucHV0RmlsZXMsXG4gICAgXSxcbiAgICBbXG4gICAgICBsdWFMb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIHJlYWRMdWFBcmNoaXZlcyhyb290KS5mbGF0TWFwKChhcmNoaXZlKSA9PiBbXG4gICAgICAgICAgYXJ0aWZhY3QoYXJjaGl2ZS51cmwsIHNyaShhcmNoaXZlLnNoYTI1NiksIGx1YUFyY2hpdmVEZXN0aW5hdGlvbihhcmNoaXZlKSksXG4gICAgICAgICAgLi4uKGFyY2hpdmUucm9ja3NwZWNcbiAgICAgICAgICAgID8gW2FydGlmYWN0KGFyY2hpdmUucm9ja3NwZWMudXJsLCBzcmkoYXJjaGl2ZS5yb2Nrc3BlYy5zaGEyNTYpLCBsdWFSb2Nrc3BlY0Rlc3RpbmF0aW9uKGFyY2hpdmUpKV1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICAgIC4uLihhcmNoaXZlLnNpZ25hdHVyZVxuICAgICAgICAgICAgPyBbYXJ0aWZhY3QoYXJjaGl2ZS5zaWduYXR1cmUudXJsLCBzcmkoYXJjaGl2ZS5zaWduYXR1cmUuc2hhMjU2KSwgbHVhQXJjaGl2ZURlc3RpbmF0aW9uKGFyY2hpdmUpICsgXCIuc2lnXCIpXVxuICAgICAgICAgICAgOiBbXSksXG4gICAgICAgIF0pLFxuICAgICAgbHVhSW5wdXRGaWxlcyxcbiAgICBdLFxuICAgIFtcbiAgICAgIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiLFxuICAgICAgbWF2ZW5DaGVja0lucHV0cyxcbiAgICAgIFtcInBvbS54bWxcIiwgXCIubXZuL2NoZWNrc3Vtcy9jaGVja3N1bXMuc2hhMjU2XCIsIFwiLm12bi9jaGVja3N1bXMvb3JpZ2lucy5qc29uXCIsIGdyYWRsZVZlcmlmaWNhdGlvbl0sXG4gICAgXSxcbiAgICBbXG4gICAgICBcImNvbXBvc2VyLmxvY2tcIixcbiAgICAgIGNvbXBvc2VyQ2hlY2tJbnB1dHMsXG4gICAgICBbXG4gICAgICAgIFwiY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcImNvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCIuY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wb3Nlci5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcG9zZXIubG9ja1wiLFxuICAgICAgICBcInRvb2xzLy5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBhdC9jb21wb3Nlci5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcGF0L2NvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCJ0b29scy9jb21wYXQvLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIsXG4gICAgICBdLFxuICAgIF0sXG4gIF0gYXMgY29uc3QpIHtcbiAgICBpZiAoIWV4aXN0c1N5bmMoam9pbihyb290LCBmaWxlKSkpIGNvbnRpbnVlO1xuICAgIGlucHV0cy5wdXNoKC4uLmdlbmVyYXRlKHJvb3QpKTtcbiAgICBmb3IgKGNvbnN0IHNvdXJjZSBvZiBzb3VyY2VzKVxuICAgICAgaWYgKGV4aXN0c1N5bmMoam9pbihyb290LCBzb3VyY2UpKSlcbiAgICAgICAgc291cmNlSGFzaGVzW3NvdXJjZV0gPSBkZXBlbmRlbmN5SW5wdXRIYXNoKHNvdXJjZSwgcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgc291cmNlKSkpO1xuICB9XG4gIGNvbnN0IGV4dHJhRmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLWV4dHJhLWlucHV0cy5qc29uXCIpO1xuICBpZiAoZXhpc3RzU3luYyhleHRyYUZpbGUpKSB7XG4gICAgY29uc3QgZXh0cmEgPSBtYW5hZ2VkRGVjbGFyYXRpb24oSlNPTi5wYXJzZShyZWFkRmlsZVN5bmMoZXh0cmFGaWxlLCBcInV0ZjhcIikpKTtcbiAgICBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLWV4dHJhLWlucHV0cy5qc29uXCJdID0gc2hhMjU2KHJlYWRGaWxlU3luYyhleHRyYUZpbGUpKTtcbiAgICBpZiAoZXh0cmEuc2NoZW1hX3ZlcnNpb24gIT09IDEpIHRocm93IG5ldyBFcnJvcihcIlVua25vd24gbWFuYWdlZCBleHRyYS1pbnB1dCBzY2hlbWFcIik7XG4gICAgZm9yIChjb25zdCBbZmlsZSwgZXhwZWN0ZWRdIG9mIE9iamVjdC5lbnRyaWVzKGV4dHJhLnNvdXJjZV9oYXNoZXMpKSB7XG4gICAgICBpZiAoXG4gICAgICAgICFmaWxlIHx8XG4gICAgICAgIGZpbGUuc3RhcnRzV2l0aChcIi9cIikgfHxcbiAgICAgICAgZmlsZS5pbmNsdWRlcyhcIlxcXFxcIikgfHxcbiAgICAgICAgZmlsZS5zcGxpdChcIi9cIikuc29tZSgocGFydCkgPT4gIXBhcnQgfHwgcGFydCA9PT0gXCIuLlwiIHx8IHBhcnQgPT09IFwiLlwiKVxuICAgICAgKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoXCJVbnNhZmUgc3VwcGxlbWVudGFsIHNvdXJjZSBwYXRoXCIpO1xuICAgICAgaWYgKGRlcGVuZGVuY3lJbnB1dEhhc2goZmlsZSwgcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgZmlsZSkpKSAhPT0gZXhwZWN0ZWQpXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgJHtmaWxlfTogcmVmcmVzaCBkZXJpdmVkIG1hbmFnZWQgaW5wdXRzYCk7XG4gICAgICBzb3VyY2VIYXNoZXNbZmlsZV0gPSBleHBlY3RlZDtcbiAgICB9XG4gICAgaW5wdXRzLnB1c2goLi4uZXh0cmEuaW5wdXRzLm1hcCgoZW50cnkpID0+IGFydGlmYWN0KGVudHJ5LnVybCwgZW50cnkuaGFzaCwgZW50cnkuZGVzdGluYXRpb24sIGVudHJ5LnBsYXRmb3JtcykpKTtcbiAgfVxuICBjb25zdCBib290c3RyYXBGaWxlID0gam9pbihyb290LCBcIm1hbmFnZWQtYm9vdHN0cmFwLmpzb25cIik7XG4gIGNvbnN0IHJlZ2lzdHJ5RmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLXJlZ2lzdHJ5Lmpzb24uYnJcIik7XG4gIGNvbnN0IHJlZ2lzdHJ5ID0gcmVnaXN0cnlCeXRlcyA/PyAoZXhpc3RzU3luYyhyZWdpc3RyeUZpbGUpID8gcmVhZEZpbGVTeW5jKHJlZ2lzdHJ5RmlsZSkgOiB1bmRlZmluZWQpO1xuICBpZiAocmVnaXN0cnkpIHNvdXJjZUhhc2hlc1tcIm1hbmFnZWQtcmVnaXN0cnkuanNvbi5iclwiXSA9IHNoYTI1NihyZWdpc3RyeSk7XG4gIGNvbnN0IGJvb3RzdHJhcCA9IGV4aXN0c1N5bmMoYm9vdHN0cmFwRmlsZSlcbiAgICA/IHJlY29yZChKU09OLnBhcnNlKHJlYWRGaWxlU3luYyhib290c3RyYXBGaWxlLCBcInV0ZjhcIikpLCBcIkludmFsaWQgbWFuYWdlZCBib290c3RyYXBcIilcbiAgICA6IHVuZGVmaW5lZDtcbiAgaWYgKGJvb3RzdHJhcCkge1xuICAgIGlmIChib290c3RyYXAuc2NoZW1hX3ZlcnNpb24gIT09IDEpIHRocm93IG5ldyBFcnJvcihcIlVua25vd24gbWFuYWdlZCBib290c3RyYXAgc2NoZW1hXCIpO1xuICAgIHNvdXJjZUhhc2hlc1tcIm1hbmFnZWQtYm9vdHN0cmFwLmpzb25cIl0gPSBzaGEyNTYocmVhZEZpbGVTeW5jKGJvb3RzdHJhcEZpbGUpKTtcbiAgICBmb3IgKGNvbnN0IFtwYXRoLCBlbnRyeV0gb2YgT2JqZWN0LmVudHJpZXMoXG4gICAgICByZWNvcmQocmVjb3JkKGJvb3RzdHJhcC5wYWNrYWdlX2xvY2ssIFwiSW52YWxpZCBib290c3RyYXAgbG9ja1wiKS5wYWNrYWdlcywgXCJJbnZhbGlkIGJvb3RzdHJhcCBwYWNrYWdlc1wiKSxcbiAgICApKSB7XG4gICAgICBpZiAoIXBhdGgpIGNvbnRpbnVlO1xuICAgICAgY29uc3QgdmFsdWUgPSByZWNvcmQoZW50cnksIFwiSW52YWxpZCBib290c3RyYXAgcGFja2FnZVwiKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID0gcGxhdGZvcm1zKHBhY2thZ2VQbGF0Zm9ybSh2YWx1ZSkpO1xuICAgICAgaWYgKHNlbGVjdGVkLmxlbmd0aClcbiAgICAgICAgaW5wdXRzLnB1c2goXG4gICAgICAgICAgYXJ0aWZhY3QoXG4gICAgICAgICAgICBzdHJpbmcodmFsdWUucmVzb2x2ZWQsIFwiSW52YWxpZCBib290c3RyYXAgVVJMXCIpLFxuICAgICAgICAgICAgdmFsdWUuaW50ZWdyaXR5LFxuICAgICAgICAgICAgYGJvb3RzdHJhcC8ke3BhdGgucmVwbGFjZUFsbChcIi9cIiwgXCItXCIpfS50Z3pgLFxuICAgICAgICAgICAgc2VsZWN0ZWQsXG4gICAgICAgICAgKSxcbiAgICAgICAgKTtcbiAgICB9XG4gIH1cbiAgY29uc3QgZGVzdGluYXRpb25zID0gbmV3IE1hcDxzdHJpbmcsIE1hbmFnZWRTb3VyY2U+KCk7XG4gIGZvciAoY29uc3QgZW50cnkgb2YgaW5wdXRzKSB7XG4gICAgY29uc3QgcHJldmlvdXMgPSBkZXN0aW5hdGlvbnMuZ2V0KGVudHJ5LmRlc3RpbmF0aW9uKTtcbiAgICBpZiAocHJldmlvdXMgJiYgSlNPTi5zdHJpbmdpZnkocHJldmlvdXMpICE9PSBKU09OLnN0cmluZ2lmeShlbnRyeSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYENvbmZsaWN0aW5nIG1hbmFnZWQgaW5wdXQ6ICR7ZW50cnkuZGVzdGluYXRpb259YCk7XG4gICAgZGVzdGluYXRpb25zLnNldChlbnRyeS5kZXN0aW5hdGlvbiwgZW50cnkpO1xuICB9XG4gIHJldHVybiBtYW5hZ2VkRGVjbGFyYXRpb24oe1xuICAgIHNjaGVtYV92ZXJzaW9uOiAxLFxuICAgIHNvdXJjZV9oYXNoZXM6IE9iamVjdC5mcm9tRW50cmllcyhPYmplY3QuZW50cmllcyhzb3VyY2VIYXNoZXMpLnNvcnQoKSksXG4gICAgLi4uKGJvb3RzdHJhcCA/IHsgYm9vdHN0cmFwOiB0cnVlIH0gOiB7fSksXG4gICAgLi4uKHJlZ2lzdHJ5ID8geyByZWdpc3RyeTogdHJ1ZSB9IDoge30pLFxuICAgIGlucHV0czogWy4uLmRlc3RpbmF0aW9ucy52YWx1ZXMoKV0uc29ydCgoYSwgYikgPT5cbiAgICAgIGEuZGVzdGluYXRpb24gPCBiLmRlc3RpbmF0aW9uID8gLTEgOiBhLmRlc3RpbmF0aW9uID4gYi5kZXN0aW5hdGlvbiA/IDEgOiAwLFxuICAgICksXG4gIH0pO1xufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsU0FBUyx1QkFBdUIsc0JBQXNCO0FBQ3RELFNBQVMsVUFBVSxRQUFRLFNBQVMsUUFBUSxTQUFTLG9CQUFvQjtBQUN6RSxTQUFTLDJCQUEyQjtBQUNwQyxTQUE2QixlQUFlLDBCQUEwQjtBQXlCdEUsU0FBUyxrQkFBa0I7QUFDM0IsU0FBUyxZQUFZLG9CQUFvQjtBQUN6QyxTQUFTLFVBQVUsWUFBWTtBQUMvQixTQUFTLGlCQUFpQjtBQUMxQixTQUFTLGNBQWMsb0JBQW9CO0FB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QUMsS0FBTTtBQUNYLFlBQU0sUUFBUSxPQUFPLE9BQU8sMkJBQTJCO0FBQ3ZELFlBQU0sV0FBVyxVQUFVLGdCQUFnQixLQUFLLENBQUM7QUFDakQsVUFBSSxTQUFTO0FBQ1gsZUFBTztBQUFBLFVBQ0w7QUFBQSxZQUNFLE9BQU8sTUFBTSxVQUFVLHVCQUF1QjtBQUFBLFlBQzlDLE1BQU07QUFBQSxZQUNOLGFBQWEsS0FBSyxXQUFXLEtBQUssR0FBRyxDQUFDO0FBQUEsWUFDdEM7QUFBQSxVQUNGO0FBQUEsUUFDRjtBQUFBLElBQ0o7QUFBQSxFQUNGO0FBQ0EsUUFBTSxlQUFlLG9CQUFJLElBQTJCO0FBQ3BELGFBQVcsU0FBUyxRQUFRO0FBQzFCLFVBQU0sV0FBVyxhQUFhLElBQUksTUFBTSxXQUFXO0FBQ25ELFFBQUksWUFBWSxLQUFLLFVBQVUsUUFBUSxNQUFNLEtBQUssVUFBVSxLQUFLO0FBQy9ELFlBQU0sSUFBSSxNQUFNLDhCQUE4QixNQUFNLFdBQVcsRUFBRTtBQUNuRSxpQkFBYSxJQUFJLE1BQU0sYUFBYSxLQUFLO0FBQUEsRUFDM0M7QUFDQSxTQUFPLG1CQUFtQjtBQUFBLElBQ3hCLGdCQUFnQjtBQUFBLElBQ2hCLGVBQWUsT0FBTyxZQUFZLE9BQU8sUUFBUSxZQUFZLEVBQUUsS0FBSyxDQUFDO0FBQUEsSUFDckUsR0FBSSxZQUFZLEVBQUUsV0FBVyxLQUFLLElBQUksQ0FBQztBQUFBLElBQ3ZDLEdBQUksV0FBVyxFQUFFLFVBQVUsS0FBSyxJQUFJLENBQUM7QUFBQSxJQUNyQyxRQUFRLENBQUMsR0FBRyxhQUFhLE9BQU8sQ0FBQyxFQUFFO0FBQUEsTUFBSyxDQUFDLEdBQUcsTUFDMUMsRUFBRSxjQUFjLEVBQUUsY0FBYyxLQUFLLEVBQUUsY0FBYyxFQUFFLGNBQWMsSUFBSTtBQUFBLElBQzNFO0FBQUEsRUFDRixDQUFDO0FBQ0g7IiwibmFtZXMiOlsicGxhdGZvcm1zIiwic2hhMjU2Iiwicm9vdCJdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9tYW5hZ2VkLWNoZWNrLWlucHV0cy5tanMifQ==
