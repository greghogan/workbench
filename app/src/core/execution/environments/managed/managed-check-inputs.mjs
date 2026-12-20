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
  const registryFile = join(root, "managed-registry.sha256");
  const registry = registryBytes ?? (existsSync(registryFile) ? readFileSync(registryFile) : void 0);
  if (registry) {
    if (!/^[a-f0-9]{64}\n$/.test(registry.toString("utf8"))) throw new Error("Invalid managed npm registry pin");
    sourceHashes["managed-registry.sha256"] = sha256(registry);
  }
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
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm1hbmFnZWQtY2hlY2staW5wdXRzLm10cyJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgeyBhc3NlcnRHcmFkbGVDaGVja3N1bXMsIG1hdmVuQ2hlY2tzdW1zIH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvbWF2ZW4vbWF2ZW4tbG9jay5tanNcIjtcbmltcG9ydCB7IHJlcXVpcmVkLCByZWNvcmQsIHJlY29yZHMsIHN0cmluZywgc3RyaW5ncywgc3RyaW5nUmVjb3JkIH0gZnJvbSBcIi4uLy4uLy4uL3J1bnRpbWUvdmFsdWVzLm1qc1wiO1xuaW1wb3J0IHsgZGVwZW5kZW5jeUlucHV0SGFzaCB9IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL2RlcGVuZGVuY3ktaWRlbnRpdHkubWpzXCI7XG5pbXBvcnQgeyB0eXBlIE1hbmFnZWRTb3VyY2UsIG1hbmFnZWRTb3VyY2UsIG1hbmFnZWREZWNsYXJhdGlvbiB9IGZyb20gXCIuL21hbmFnZWQtc291cmNlLWNvbnRyYWN0Lm1qc1wiO1xuZXhwb3J0IGludGVyZmFjZSBQYWNrYWdlUGxhdGZvcm0ge1xuICBvcz86IHN0cmluZ1tdO1xuICBjcHU/OiBzdHJpbmdbXTtcbiAgbGliYz86IHN0cmluZ1tdO1xufVxuZXhwb3J0IGludGVyZmFjZSBOcG1Mb2NrZWRQYWNrYWdlIGV4dGVuZHMgUGFja2FnZVBsYXRmb3JtIHtcbiAgcmVzb2x1dGlvbj86IHsgdGFyYmFsbD86IHN0cmluZzsgaW50ZWdyaXR5Pzogc3RyaW5nIH07XG59XG5leHBvcnQgaW50ZXJmYWNlIE5wbUxvY2sge1xuICBwYWNrYWdlcz86IFJlY29yZDxzdHJpbmcsIE5wbUxvY2tlZFBhY2thZ2U+O1xufVxuZXhwb3J0IGludGVyZmFjZSBCb290c3RyYXBQYWNrYWdlIGV4dGVuZHMgUGFja2FnZVBsYXRmb3JtIHtcbiAgdmVyc2lvbjogc3RyaW5nO1xuICByZXNvbHZlZDogc3RyaW5nO1xuICBpbnRlZ3JpdHk6IHN0cmluZztcbn1cbmV4cG9ydCBpbnRlcmZhY2UgTWFuYWdlZEJvb3RzdHJhcCB7XG4gIHNjaGVtYV92ZXJzaW9uOiBudW1iZXI7XG4gIHBhY2thZ2VfanNvbjogdW5rbm93bjtcbiAgcGFja2FnZV9sb2NrOiB7IHBhY2thZ2VzOiBSZWNvcmQ8c3RyaW5nLCBCb290c3RyYXBQYWNrYWdlPiB9O1xuICBwcm9vZnM6IHVua25vd25bXTtcbn1cbmltcG9ydCB0eXBlIHsgQmluYXJ5TGlrZSB9IGZyb20gXCJjcnlwdG9cIjtcblxuaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHsgZXhpc3RzU3luYywgcmVhZEZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGJhc2VuYW1lLCBqb2luIH0gZnJvbSBcIm5vZGU6cGF0aFwiO1xuaW1wb3J0IHsgcGFyc2VUb21sIH0gZnJvbSBcIi4uLy4uLy4uL2NvbmZpZ3VyYXRpb24vcnVudGltZS1wYXJzZXJzLm1qc1wiO1xuaW1wb3J0IHsgcG5wbVBhY2thZ2VzLCBwbnBtSWRlbnRpdHkgfSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9wbnBtLWxvY2subWpzXCI7XG5pbXBvcnQge1xuICByYWt1QXJjaGl2ZURlc3RpbmF0aW9uLFxuICByYWt1QXJjaGl2ZUludGVncml0eSxcbiAgcmFrdUlucHV0RmlsZXMsXG4gIHJha3VMb2NrRmlsZSxcbiAgcmVhZFJha3VMb2NrLFxufSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9yYWt1LWxvY2subWpzXCI7XG5pbXBvcnQgeyBjcGFuSW5wdXRGaWxlcywgY3BhbkxvY2tGaWxlLCByZWFkQ3BhbkxvY2sgfSBmcm9tIFwiLi4vLi4vLi4vdG9vbGNoYWlucy9jcGFuLWxvY2subWpzXCI7XG5pbXBvcnQge1xuICBsdWFBcmNoaXZlRGVzdGluYXRpb24sXG4gIGx1YUlucHV0RmlsZXMsXG4gIGx1YUxvY2tGaWxlLFxuICBsdWFSb2Nrc3BlY0Rlc3RpbmF0aW9uLFxuICByZWFkTHVhQXJjaGl2ZXMsXG59IGZyb20gXCIuLi8uLi8uLi90b29sY2hhaW5zL2x1YS1sb2NrLm1qc1wiO1xuXG5mdW5jdGlvbiBwYWNrYWdlUGxhdGZvcm0odmFsdWU6IFJlY29yZDxzdHJpbmcsIHVua25vd24+KTogUGFja2FnZVBsYXRmb3JtIHtcbiAgcmV0dXJuIE9iamVjdC5mcm9tRW50cmllcyhcbiAgICBbXCJvc1wiLCBcImNwdVwiLCBcImxpYmNcIl0uZmxhdE1hcCgoa2V5KSA9PlxuICAgICAgdmFsdWVba2V5XSA9PT0gdW5kZWZpbmVkID8gW10gOiBbW2tleSwgc3RyaW5ncyh2YWx1ZVtrZXldLCBcIkludmFsaWQgcGFja2FnZSBwbGF0Zm9ybVwiKV1dLFxuICAgICksXG4gICk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWFkTnBtTG9jayh2YWx1ZTogdW5rbm93bik6IE5wbUxvY2sge1xuICBjb25zdCBkb2N1bWVudCA9IHJlY29yZCh2YWx1ZSwgXCJJbnZhbGlkIG5wbSBsb2NrIGRvY3VtZW50XCIpO1xuICByZXR1cm4ge1xuICAgIHBhY2thZ2VzOiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgICBPYmplY3QuZW50cmllcyhyZWNvcmQoZG9jdW1lbnQucGFja2FnZXMgPz8ge30sIFwiSW52YWxpZCBucG0gbG9jayBwYWNrYWdlc1wiKSkubWFwKChbbmFtZSwgcmF3XSkgPT4ge1xuICAgICAgICBjb25zdCBlbnRyeSA9IHJlY29yZChyYXcsIFwiSW52YWxpZCBucG0gbG9jayBwYWNrYWdlXCIpO1xuICAgICAgICBjb25zdCByZXNvbHV0aW9uID1cbiAgICAgICAgICBlbnRyeS5yZXNvbHV0aW9uID09PSB1bmRlZmluZWQgPyB1bmRlZmluZWQgOiByZWNvcmQoZW50cnkucmVzb2x1dGlvbiwgXCJJbnZhbGlkIHBhY2thZ2UgcmVzb2x1dGlvblwiKTtcbiAgICAgICAgcmV0dXJuIFtcbiAgICAgICAgICBuYW1lLFxuICAgICAgICAgIHtcbiAgICAgICAgICAgIC4uLnBhY2thZ2VQbGF0Zm9ybShlbnRyeSksXG4gICAgICAgICAgICAuLi4ocmVzb2x1dGlvblxuICAgICAgICAgICAgICA/IHtcbiAgICAgICAgICAgICAgICAgIHJlc29sdXRpb246IHtcbiAgICAgICAgICAgICAgICAgICAgLi4uKHJlc29sdXRpb24udGFyYmFsbCA9PT0gdW5kZWZpbmVkXG4gICAgICAgICAgICAgICAgICAgICAgPyB7fVxuICAgICAgICAgICAgICAgICAgICAgIDogeyB0YXJiYWxsOiBzdHJpbmcocmVzb2x1dGlvbi50YXJiYWxsLCBcIkludmFsaWQgcGFja2FnZSB0YXJiYWxsXCIpIH0pLFxuICAgICAgICAgICAgICAgICAgICAuLi4ocmVzb2x1dGlvbi5pbnRlZ3JpdHkgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgICAgICAgID8ge31cbiAgICAgICAgICAgICAgICAgICAgICA6IHsgaW50ZWdyaXR5OiBzdHJpbmcocmVzb2x1dGlvbi5pbnRlZ3JpdHksIFwiSW52YWxpZCBwYWNrYWdlIGludGVncml0eVwiKSB9KSxcbiAgICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICA6IHt9KSxcbiAgICAgICAgICB9LFxuICAgICAgICBdO1xuICAgICAgfSksXG4gICAgKSxcbiAgfTtcbn1cblxuY29uc3Qgc2hhMjU2ID0gKGJ5dGVzOiBCaW5hcnlMaWtlKSA9PiBjcmVhdGVIYXNoKFwic2hhMjU2XCIpLnVwZGF0ZShieXRlcykuZGlnZXN0KFwiaGV4XCIpO1xuY29uc3Qgc3JpID0gKGhleDogc3RyaW5nKSA9PiBgc2hhMjU2LSR7QnVmZmVyLmZyb20oaGV4LCBcImhleFwiKS50b1N0cmluZyhcImJhc2U2NFwiKX1gO1xuY29uc3QgdGV4dCA9IChyb290OiBzdHJpbmcsIG5hbWU6IHN0cmluZykgPT4gcmVhZEZpbGVTeW5jKGpvaW4ocm9vdCwgbmFtZSksIFwidXRmOFwiKTtcblxuZnVuY3Rpb24gYXJ0aWZhY3QodXJsOiBzdHJpbmcsIGhhc2g6IHVua25vd24sIGRlc3RpbmF0aW9uOiBzdHJpbmcsIHBsYXRmb3Jtcz86IHN0cmluZ1tdKSB7XG4gIHJldHVybiBtYW5hZ2VkU291cmNlKHsgdXJsLCBoYXNoLCBkZXN0aW5hdGlvbiwgLi4uKHBsYXRmb3JtcyA/IHsgcGxhdGZvcm1zIH0gOiB7fSkgfSk7XG59XG5cbmZ1bmN0aW9uIHBsYXRmb3JtcyhlbnRyeTogUGFja2FnZVBsYXRmb3JtKSB7XG4gIGNvbnN0IGFjY2VwdHMgPSAodmFsdWVzOiBzdHJpbmdbXSB8IHVuZGVmaW5lZCwgc2VsZWN0ZWQ6IHN0cmluZykgPT5cbiAgICAhdmFsdWVzIHx8XG4gICAgKCF2YWx1ZXMuaW5jbHVkZXMoYCEke3NlbGVjdGVkfWApICYmXG4gICAgICAoIXZhbHVlcy5zb21lKCh2YWx1ZSkgPT4gIXZhbHVlLnN0YXJ0c1dpdGgoXCIhXCIpKSB8fCB2YWx1ZXMuaW5jbHVkZXMoc2VsZWN0ZWQpKSk7XG4gIHJldHVybiBbXCJ4NjRcIiwgXCJhcm02NFwiXVxuICAgIC5maWx0ZXIoKGFyY2gpID0+IGFjY2VwdHMoZW50cnkub3MsIFwibGludXhcIikgJiYgYWNjZXB0cyhlbnRyeS5jcHUsIGFyY2gpICYmIGFjY2VwdHMoZW50cnkubGliYywgXCJnbGliY1wiKSlcbiAgICAubWFwKChhcmNoKSA9PiBgbGludXgtJHthcmNofWApO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbnBtQ2hlY2tJbnB1dHMocm9vdDogc3RyaW5nKSB7XG4gIGNvbnN0IHBhY2thZ2VzID0gcmVhZE5wbUxvY2soeyBwYWNrYWdlczogcG5wbVBhY2thZ2VzKHRleHQocm9vdCwgXCJwbnBtLWxvY2sueWFtbFwiKSkgfSkucGFja2FnZXMgPz8ge307XG4gIHJldHVybiBPYmplY3QuZW50cmllcyhwYWNrYWdlcykuZmxhdE1hcCgoW2tleSwgZW50cnldKSA9PiB7XG4gICAgY29uc3Qgc2VsZWN0ZWQgPSBwbGF0Zm9ybXMoZW50cnkpO1xuICAgIGlmICghc2VsZWN0ZWQubGVuZ3RoKSByZXR1cm4gW107XG4gICAgY29uc3QgeyBuYW1lLCB2ZXJzaW9uIH0gPSBwbnBtSWRlbnRpdHkoa2V5KTtcbiAgICBpZiAoIS9eW0EtWmEtejAtOS4rXy1dKyQvLnRlc3QodmVyc2lvbikgfHwgIS9eKEBbYS16MC05Ll8tXStcXC8pP1thLXowLTkuXy1dKyQvLnRlc3QobmFtZSkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYFVuc3VwcG9ydGVkIGxvY2tlZCBucG0gc291cmNlOiAke2tleX1gKTtcbiAgICBjb25zdCB1cmwgPVxuICAgICAgZW50cnkucmVzb2x1dGlvbj8udGFyYmFsbCA/P1xuICAgICAgYGh0dHBzOi8vcmVnaXN0cnkubnBtanMub3JnLyR7bmFtZX0vLS8ke1N0cmluZyhuYW1lLnNwbGl0KFwiL1wiKS5hdCgtMSkpfS0ke3ZlcnNpb259LnRnemA7XG4gICAgcmV0dXJuIFthcnRpZmFjdCh1cmwsIGVudHJ5LnJlc29sdXRpb24/LmludGVncml0eSwgYG5wbS8ke25hbWUucmVwbGFjZUFsbChcIi9cIiwgXCItXCIpfS0ke3ZlcnNpb259LnRnemAsIHNlbGVjdGVkKV07XG4gIH0pO1xufVxuXG5jb25zdCBncmFkbGVWZXJpZmljYXRpb24gPSBcImdyYWRsZS92ZXJpZmljYXRpb24tbWV0YWRhdGEueG1sXCI7XG5cbmV4cG9ydCBmdW5jdGlvbiBtYXZlbkNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBjaGVja3N1bXMgPSBtYXZlbkNoZWNrc3Vtcyh0ZXh0KHJvb3QsIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiKSk7XG4gIGlmIChleGlzdHNTeW5jKGpvaW4ocm9vdCwgZ3JhZGxlVmVyaWZpY2F0aW9uKSkpIGFzc2VydEdyYWRsZUNoZWNrc3Vtcyh0ZXh0KHJvb3QsIGdyYWRsZVZlcmlmaWNhdGlvbiksIGNoZWNrc3Vtcyk7XG4gIGNvbnN0IG9yaWdpbnNGaWxlID0gXCIubXZuL2NoZWNrc3Vtcy9vcmlnaW5zLmpzb25cIjtcbiAgY29uc3Qgb3JpZ2lucyA9IGV4aXN0c1N5bmMoam9pbihyb290LCBvcmlnaW5zRmlsZSkpXG4gICAgPyBzdHJpbmdSZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KHJvb3QsIG9yaWdpbnNGaWxlKSksIFwiSW52YWxpZCBNYXZlbiBhcnRpZmFjdCBvcmlnaW5zXCIpXG4gICAgOiB7fTtcbiAgZm9yIChjb25zdCBbcGF0aCwgb3JpZ2luXSBvZiBPYmplY3QuZW50cmllcyhvcmlnaW5zKSkge1xuICAgIGlmICghY2hlY2tzdW1zLmhhcyhwYXRoKSB8fCAhbmV3IFVSTChvcmlnaW4pLnBhdGhuYW1lLmVuZHNXaXRoKFwiL1wiICsgcGF0aCkpXG4gICAgICB0aHJvdyBuZXcgRXJyb3IoYE1hdmVuIG9yaWdpbiBkb2VzIG5vdCBtYXRjaCBhIGxvY2tlZCBhcnRpZmFjdDogJHtwYXRofWApO1xuICB9XG4gIHJldHVybiBBcnJheS5mcm9tKGNoZWNrc3VtcywgKFtwYXRoLCBkaWdlc3RdKSA9PlxuICAgIGFydGlmYWN0KFxuICAgICAgb3JpZ2luc1twYXRoXSA/PyBgaHR0cHM6Ly9tYXZlbi1jZW50cmFsLnN0b3JhZ2UtZG93bmxvYWQuZ29vZ2xlYXBpcy5jb20vbWF2ZW4yLyR7cGF0aH1gLFxuICAgICAgc3JpKGRpZ2VzdCksXG4gICAgICBgbWF2ZW4vJHtwYXRofWAsXG4gICAgKSxcbiAgKTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIHJ1YnlMb2NrQ2hlY2tzdW1zKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gdGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKS5yZXBsYWNlQWxsKFwiXFxyXFxuXCIsIFwiXFxuXCIpO1xuICBjb25zdCBzZWN0aW9uID0gLyg/Ol58XFxuKUNIRUNLU1VNU1xcbihbXFxzXFxTXSo/KSg/PVxcbltBLVpdfCQpLy5leGVjKGxvY2spPy5bMV07XG4gIGlmIChzZWN0aW9uID09PSB1bmRlZmluZWQpIHRocm93IG5ldyBFcnJvcihcIlByZXBhcmVkIGdlbXMgcmVxdWlyZSB0aGUgbG9jaydzIENIRUNLU1VNUyBzZWN0aW9uXCIpO1xuICByZXR1cm4gWy4uLnNlY3Rpb24ubWF0Y2hBbGwoL14gezJ9KFtBLVphLXowLTkuXy1dKykgXFwoKFtBLVphLXowLTkuXy1dKylcXCkgc2hhMjU2PShbYS1mMC05XXs2NH0pJC9nbSldLm1hcCgobWF0Y2gpID0+IHtcbiAgICBjb25zdCB2ZXJzaW9uID0gcmVxdWlyZWQobWF0Y2hbMl0sIFwiTWlzc2luZyBnZW0gdmVyc2lvblwiKTtcbiAgICByZXR1cm4ge1xuICAgICAgYXJjaGl2ZTogYCR7U3RyaW5nKG1hdGNoWzFdKX0tJHt2ZXJzaW9ufS5nZW1gLFxuICAgICAgdmVyc2lvbixcbiAgICAgIGNoZWNrc3VtOiByZXF1aXJlZChtYXRjaFszXSwgXCJNaXNzaW5nIGdlbSBjaGVja3N1bVwiKSxcbiAgICB9O1xuICB9KTtcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIGxvY2tlZEJ1bmRsZXJWZXJzaW9uKHJvb3Q6IHN0cmluZyk6IHN0cmluZyB8IHVuZGVmaW5lZCB7XG4gIHJldHVybiAvKD86XnxcXHI/XFxuKUJVTkRMRUQgV0lUSFxccj9cXG4gKyhbMC05XSsoPzpcXC5bMC05XSspezJ9KVxccyokLy5leGVjKHRleHQocm9vdCwgXCJHZW1maWxlLmxvY2tcIikpPy5bMV07XG59XG5cbmV4cG9ydCBmdW5jdGlvbiB2ZXJpZnlCdW5kbGVyQ2hlY2tzdW0ocm9vdDogc3RyaW5nLCB2ZXJzaW9uOiBzdHJpbmcsIHNoYTI1Njogc3RyaW5nKTogdm9pZCB7XG4gIGlmICghL15DSEVDS1NVTVNcXHI/JC9tLnRlc3QodGV4dChyb290LCBcIkdlbWZpbGUubG9ja1wiKSkpIHJldHVybjtcbiAgY29uc3Qgc2VsZWN0ZWQgPSBydWJ5TG9ja0NoZWNrc3Vtcyhyb290KS5maW5kKCh7IGFyY2hpdmUgfSkgPT4gYXJjaGl2ZSA9PT0gYGJ1bmRsZXItJHt2ZXJzaW9ufS5nZW1gKTtcbiAgaWYgKHNlbGVjdGVkICYmIHNlbGVjdGVkLmNoZWNrc3VtICE9PSBzaGEyNTYpXG4gICAgdGhyb3cgbmV3IEVycm9yKGBHZW1maWxlLmxvY2s6IEJ1bmRsZXIgJHt2ZXJzaW9ufSBjaGVja3N1bSBkaWZmZXJzIGZyb20gdGhlIHRydXN0ZWQgYm9vdHN0cmFwYCk7XG59XG5cbmV4cG9ydCBjb25zdCBnZW1QdWJsaXNoZXJGaWxlID0gXCJ3b3JrYmVuY2gvZ2VtLXB1Ymxpc2hlcnMuanNvblwiO1xuZXhwb3J0IGNvbnN0IGdlbUF0dGVzdGF0aW9uVXJsID0gKGFyY2hpdmU6IHN0cmluZykgPT5cbiAgYGh0dHBzOi8vcnVieWdlbXMub3JnL2FwaS92MS9hdHRlc3RhdGlvbnMvJHthcmNoaXZlLnNsaWNlKDAsIC00KX0uanNvbmA7XG5cbmV4cG9ydCBmdW5jdGlvbiBnZW1QdWJsaXNoZXJzKHJvb3Q6IHN0cmluZyk6IE1hcDxzdHJpbmcsIHsgcHVibGlzaGVyOiBzdHJpbmc7IHByb29mX3NoYTI1Njogc3RyaW5nOyBidW5kbGU/OiBzdHJpbmcgfT4ge1xuICBpZiAoIWV4aXN0c1N5bmMoam9pbihyb290LCBnZW1QdWJsaXNoZXJGaWxlKSkpIHJldHVybiBuZXcgTWFwKCk7XG4gIHJldHVybiBuZXcgTWFwKFxuICAgIE9iamVjdC5lbnRyaWVzKHJlY29yZChKU09OLnBhcnNlKHRleHQocm9vdCwgZ2VtUHVibGlzaGVyRmlsZSkpLCBcIkludmFsaWQgZ2VtIHB1Ymxpc2hlcnNcIikpLm1hcCgoW25hbWUsIHZhbHVlXSkgPT4ge1xuICAgICAgY29uc3QgZW50cnkgPSByZWNvcmQodmFsdWUsIFwiSW52YWxpZCBnZW0gcHVibGlzaGVyIGVudHJ5XCIpO1xuICAgICAgY29uc3QgcHVibGlzaGVyID0gc3RyaW5nKGVudHJ5LnB1Ymxpc2hlciwgXCJNaXNzaW5nIGdlbSBwdWJsaXNoZXJcIik7XG4gICAgICBjb25zdCBwcm9vZiA9IHN0cmluZyhlbnRyeS5wcm9vZl9zaGEyNTYsIFwiTWlzc2luZyBSdWJ5R2VtcyBwcm9vZiBkaWdlc3RcIik7XG4gICAgICBpZiAoIS9eaHR0cHM6XFwvXFwvZ2l0aHViXFwuY29tXFwvW15cXHNdKyQvLnRlc3QocHVibGlzaGVyKSB8fCAhL15bYS1mMC05XXs2NH0kLy50ZXN0KHByb29mKSlcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIHB1Ymxpc2hlciBvciBwcm9vZiBkaWdlc3QgZm9yICR7bmFtZX1gKTtcbiAgICAgIGNvbnN0IGJ1bmRsZSA9XG4gICAgICAgIGVudHJ5LmJ1bmRsZSA9PT0gdW5kZWZpbmVkXG4gICAgICAgICAgPyB1bmRlZmluZWRcbiAgICAgICAgICA6IEpTT04uc3RyaW5naWZ5KHJlY29yZChlbnRyeS5idW5kbGUsIFwiSW52YWxpZCBSdWJ5R2VtcyBhdHRlc3RhdGlvbiBidW5kbGVcIikpO1xuICAgICAgaWYgKGJ1bmRsZSAhPT0gdW5kZWZpbmVkICYmIHNoYTI1NihidW5kbGUpICE9PSBwcm9vZilcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBSZXRhaW5lZCBSdWJ5R2VtcyBhdHRlc3RhdGlvbiBkb2VzIG5vdCBtYXRjaCBpdHMgZGlnZXN0IGZvciAke25hbWV9YCk7XG4gICAgICByZXR1cm4gW25hbWUsIHsgcHVibGlzaGVyLCBwcm9vZl9zaGEyNTY6IHByb29mLCAuLi4oYnVuZGxlID09PSB1bmRlZmluZWQgPyB7fSA6IHsgYnVuZGxlIH0pIH1dO1xuICAgIH0pLFxuICApO1xufVxuXG4vKiogUmVnaXN0cnkgcXVlcmllcyBtdXN0IG5ldmVyIHNlbmQgcHJpdmF0ZSwgR2l0IG9yIHBhdGggZGVwZW5kZW5jeSBuYW1lcyB0byBSdWJ5R2Vtcy4gKi9cbmV4cG9ydCBmdW5jdGlvbiBwdWJsaWNHZW1BcmNoaXZlcyhyb290OiBzdHJpbmcpOiBTZXQ8c3RyaW5nPiB7XG4gIGNvbnN0IGZvdW5kID0gbmV3IFNldDxzdHJpbmc+KCk7XG4gIGZvciAoY29uc3Qgc2VjdGlvbiBvZiB0ZXh0KHJvb3QsIFwiR2VtZmlsZS5sb2NrXCIpXG4gICAgLnJlcGxhY2VBbGwoXCJcXHJcXG5cIiwgXCJcXG5cIilcbiAgICAuc3BsaXQoL14oPz1bQS1aXSkvbSkpIHtcbiAgICBpZiAoIXNlY3Rpb24uc3RhcnRzV2l0aChcIkdFTVxcblwiKSkgY29udGludWU7XG4gICAgY29uc3QgcmVtb3RlcyA9IFsuLi5zZWN0aW9uLm1hdGNoQWxsKC9eIHsyfXJlbW90ZTogKC4rKSQvZ20pXTtcbiAgICBpZiAocmVtb3Rlcy5sZW5ndGggPiAxICYmIHJlbW90ZXMuc29tZSgobSkgPT4gL15odHRwczpcXC9cXC9ydWJ5Z2Vtc1xcLm9yZ1xcLz8kLy50ZXN0KG1bMV0gPz8gXCJcIikpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVGhlIGxvY2sgbXVzdCBkaXN0aW5ndWlzaCBSdWJ5R2VtcyBmcm9tIG90aGVyIHJlZ2lzdHJpZXMgYmVmb3JlIHZlcmlmeWluZyBpdHMgcHVibGlzaGVyc1wiKTtcbiAgICBpZiAocmVtb3Rlcy5sZW5ndGggIT09IDEgfHwgIS9eaHR0cHM6XFwvXFwvcnVieWdlbXNcXC5vcmdcXC8/JC8udGVzdChyZW1vdGVzWzBdPy5bMV0gPz8gXCJcIikpIGNvbnRpbnVlO1xuICAgIGZvciAoY29uc3QgbWF0Y2ggb2Ygc2VjdGlvbi5tYXRjaEFsbCgvXiB7NH0oW0EtWmEtejAtOS5fLV0rKSBcXCgoW0EtWmEtejAtOS5fLV0rKVxcKSQvZ20pKVxuICAgICAgZm91bmQuYWRkKGAke1N0cmluZyhtYXRjaFsxXSl9LSR7U3RyaW5nKG1hdGNoWzJdKX0uZ2VtYCk7XG4gIH1cbiAgcmV0dXJuIGZvdW5kO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieU1hbmFnZWRQbGF0Zm9ybXModmVyc2lvbjogc3RyaW5nKSB7XG4gIGNvbnN0IHBsYXRmb3JtID0gdmVyc2lvbi5yZXBsYWNlKC9eWzAtOV0rKD86XFwuWzAtOV0rKSooPzpcXC5wcmVcXC5bMC05XSspPy8sIFwiXCIpO1xuICByZXR1cm4gIXBsYXRmb3JtXG4gICAgPyBbXCJsaW51eC14NjRcIiwgXCJsaW51eC1hcm02NFwiXVxuICAgIDogcGxhdGZvcm0gPT09IFwiLXg4Nl82NC1saW51eC1nbnVcIlxuICAgICAgPyBbXCJsaW51eC14NjRcIl1cbiAgICAgIDogcGxhdGZvcm0gPT09IFwiLWFhcmNoNjQtbGludXgtZ251XCJcbiAgICAgICAgPyBbXCJsaW51eC1hcm02NFwiXVxuICAgICAgICA6IFtdO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gcnVieUNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBwdWJsaXNoZXJzID0gZ2VtUHVibGlzaGVycyhyb290KTtcbiAgY29uc3QgcHVibGljQXJjaGl2ZXMgPSBwdWJsaWNHZW1BcmNoaXZlcyhyb290KTtcbiAgLy8gQnVuZGxlciBpcyBpbiBDSEVDS1NVTVMgYW5kIEJVTkRMRUQgV0lUSCBldmVuIHdoZW4gaXQgaXMgYWJzZW50IGZyb20gdGhlIHByb2plY3QncyBHRU0gc3BlY3MuXG4gIGNvbnN0IGJvb3RzdHJhcCA9IGxvY2tlZEJ1bmRsZXJWZXJzaW9uKHJvb3QpO1xuICBpZiAoYm9vdHN0cmFwKSBwdWJsaWNBcmNoaXZlcy5hZGQoYGJ1bmRsZXItJHtib290c3RyYXB9LmdlbWApO1xuICByZXR1cm4gcnVieUxvY2tDaGVja3N1bXMocm9vdCkuZmxhdE1hcCgoeyBhcmNoaXZlLCB2ZXJzaW9uLCBjaGVja3N1bSB9KSA9PiB7XG4gICAgY29uc3Qgc2VsZWN0ZWQgPSBydWJ5TWFuYWdlZFBsYXRmb3Jtcyh2ZXJzaW9uKTtcbiAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgIGlmICghcHVibGljQXJjaGl2ZXMuaGFzKGFyY2hpdmUpKSByZXR1cm4gW107XG4gICAgY29uc3QgcGluID0gcHVibGlzaGVycy5nZXQoYXJjaGl2ZSk7XG4gICAgcmV0dXJuIFtcbiAgICAgIGFydGlmYWN0KGBodHRwczovL3J1YnlnZW1zLm9yZy9kb3dubG9hZHMvJHthcmNoaXZlfWAsIHNyaShjaGVja3N1bSksIGBnZW1zLyR7YXJjaGl2ZX1gLCBzZWxlY3RlZCksXG4gICAgICAuLi4ocGluPy5idW5kbGUgPT09IHVuZGVmaW5lZFxuICAgICAgICA/IFtcbiAgICAgICAgICAgIGFydGlmYWN0KFxuICAgICAgICAgICAgICBnZW1BdHRlc3RhdGlvblVybChhcmNoaXZlKSxcbiAgICAgICAgICAgICAgc3JpKHBpbj8ucHJvb2Zfc2hhMjU2ID8/IHNoYTI1NihcIltdXCIpKSxcbiAgICAgICAgICAgICAgYGdlbS1wcm9vZnMvJHthcmNoaXZlfS5qc29uYCxcbiAgICAgICAgICAgICAgc2VsZWN0ZWQsXG4gICAgICAgICAgICApLFxuICAgICAgICAgIF1cbiAgICAgICAgOiBbXSksXG4gICAgXTtcbiAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjYXJnb0NoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICBjb25zdCBsb2NrID0gcGFyc2VUb21sKHRleHQocm9vdCwgXCJDYXJnby5sb2NrXCIpKTtcbiAgcmV0dXJuIHJlY29yZHMobG9jay5wYWNrYWdlLCBcIkludmFsaWQgQ2FyZ28gbG9jayBwYWNrYWdlc1wiKVxuICAgIC5maWx0ZXIoKGVudHJ5KSA9PiBlbnRyeS5zb3VyY2UpXG4gICAgLm1hcCgoZW50cnkpID0+IHtcbiAgICAgIGlmIChcbiAgICAgICAgZW50cnkuc291cmNlICE9PSBcInJlZ2lzdHJ5K2h0dHBzOi8vZ2l0aHViLmNvbS9ydXN0LWxhbmcvY3JhdGVzLmlvLWluZGV4XCIgfHxcbiAgICAgICAgdHlwZW9mIGVudHJ5LmNoZWNrc3VtICE9PSBcInN0cmluZ1wiIHx8XG4gICAgICAgICEvXlthLWYwLTldezY0fSQvLnRlc3QoZW50cnkuY2hlY2tzdW0pXG4gICAgICApXG4gICAgICAgIHRocm93IG5ldyBFcnJvcihgVW5zdXBwb3J0ZWQgbG9ja2VkIENhcmdvIHNvdXJjZTogJHtTdHJpbmcoZW50cnkubmFtZSl9YCk7XG4gICAgICBjb25zdCBjcmF0ZSA9IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgY3JhdGUgbmFtZVwiKSxcbiAgICAgICAgdmVyc2lvbiA9IHN0cmluZyhlbnRyeS52ZXJzaW9uLCBcIk1pc3NpbmcgY3JhdGUgdmVyc2lvblwiKTtcbiAgICAgIGNvbnN0IG5hbWUgPSBgJHtjcmF0ZX0tJHt2ZXJzaW9ufS5jcmF0ZWA7XG4gICAgICByZXR1cm4gYXJ0aWZhY3QoYGh0dHBzOi8vc3RhdGljLmNyYXRlcy5pby9jcmF0ZXMvJHtjcmF0ZX0vJHtuYW1lfWAsIHNyaShlbnRyeS5jaGVja3N1bSksIGBjYXJnby8ke25hbWV9YCk7XG4gICAgfSk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBweXRob25DaGVja0lucHV0cyhyb290OiBzdHJpbmcpIHtcbiAgY29uc3QgbG9jayA9IHBhcnNlVG9tbCh0ZXh0KHJvb3QsIFwidXYubG9ja1wiKSk7XG4gIHJldHVybiByZWNvcmRzKGxvY2sucGFja2FnZSwgXCJJbnZhbGlkIFB5dGhvbiBsb2NrIHBhY2thZ2VzXCIpLmZsYXRNYXAoKGVudHJ5KSA9PlxuICAgIFtcbiAgICAgIC4uLihlbnRyeS5zZGlzdCA9PT0gdW5kZWZpbmVkID8gW10gOiBbcmVjb3JkKGVudHJ5LnNkaXN0LCBcIkludmFsaWQgc291cmNlIGRpc3RyaWJ1dGlvblwiKV0pLFxuICAgICAgLi4ucmVjb3JkcyhlbnRyeS53aGVlbHMgPz8gW10sIFwiSW52YWxpZCBsb2NrZWQgd2hlZWxzXCIpLFxuICAgIF0uZmxhdE1hcCgodmFsdWUpID0+IHtcbiAgICAgIGNvbnN0IGZpbGUgPSB7XG4gICAgICAgIHVybDogc3RyaW5nKHZhbHVlLnVybCwgXCJJbnZhbGlkIFB5dGhvbiBhcnRpZmFjdCBVUkxcIiksXG4gICAgICAgIGhhc2g6IHN0cmluZyh2YWx1ZS5oYXNoLCBcIkludmFsaWQgUHl0aG9uIGFydGlmYWN0IGhhc2hcIiksXG4gICAgICB9O1xuICAgICAgY29uc3QgbmFtZSA9IGJhc2VuYW1lKG5ldyBVUkwoZmlsZS51cmwpLnBhdGhuYW1lKTtcbiAgICAgIGNvbnN0IHNlbGVjdGVkID1cbiAgICAgICAgIW5hbWUuZW5kc1dpdGgoXCIud2hsXCIpIHx8IG5hbWUuZW5kc1dpdGgoXCItYW55LndobFwiKVxuICAgICAgICAgID8gW1wibGludXgteDY0XCIsIFwibGludXgtYXJtNjRcIl1cbiAgICAgICAgICA6IFtcIng2NFwiLCBcImFybTY0XCJdXG4gICAgICAgICAgICAgIC5maWx0ZXIoKGFyY2gpID0+IG5ldyBSZWdFeHAoYG1hbnlsaW51eFteL10qJHthcmNoID09PSBcIng2NFwiID8gXCJ4ODZfNjRcIiA6IFwiYWFyY2g2NFwifWApLnRlc3QobmFtZSkpXG4gICAgICAgICAgICAgIC5tYXAoKGFyY2gpID0+IGBsaW51eC0ke2FyY2h9YCk7XG4gICAgICBpZiAoIXNlbGVjdGVkLmxlbmd0aCkgcmV0dXJuIFtdO1xuICAgICAgaWYgKCEvXnNoYTI1NjpbYS1mMC05XXs2NH0kLy50ZXN0KGZpbGUuaGFzaCkpIHRocm93IG5ldyBFcnJvcihgSW52YWxpZCBsb2NrZWQgUHl0aG9uIGludGVncml0eTogJHtuYW1lfWApO1xuICAgICAgcmV0dXJuIFthcnRpZmFjdChmaWxlLnVybCwgc3JpKGZpbGUuaGFzaC5zbGljZSg3KSksIGBweXRob24vJHtuYW1lfWAsIHNlbGVjdGVkKV07XG4gICAgfSksXG4gICk7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBjb21wb3NlckNoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZykge1xuICByZXR1cm4gW1wiLlwiLCBcInRvb2xzXCIsIFwidG9vbHMvY29tcGF0XCJdLmZsYXRNYXAoKGRpcmVjdG9yeSkgPT4ge1xuICAgIGNvbnN0IGJhc2UgPSBqb2luKHJvb3QsIGRpcmVjdG9yeSk7XG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4oYmFzZSwgXCJjb21wb3Nlci5sb2NrXCIpKSkgcmV0dXJuIFtdO1xuICAgIGNvbnN0IGxvY2sgPSByZWNvcmQoSlNPTi5wYXJzZSh0ZXh0KGJhc2UsIFwiY29tcG9zZXIubG9ja1wiKSksIFwiSW52YWxpZCBDb21wb3NlciBsb2NrXCIpO1xuICAgIGNvbnN0IGNoZWNrc3VtcyA9IHN0cmluZ1JlY29yZChKU09OLnBhcnNlKHRleHQoYmFzZSwgXCIuY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIikpLCBcIkludmFsaWQgQ29tcG9zZXIgY2hlY2tzdW1zXCIpO1xuICAgIHJldHVybiBbXG4gICAgICAuLi5yZWNvcmRzKGxvY2sucGFja2FnZXMsIFwiSW52YWxpZCBDb21wb3NlciBwYWNrYWdlc1wiKSxcbiAgICAgIC4uLnJlY29yZHMobG9ja1tcInBhY2thZ2VzLWRldlwiXSwgXCJJbnZhbGlkIENvbXBvc2VyIGRldiBwYWNrYWdlc1wiKSxcbiAgICBdXG4gICAgICAubWFwKChlbnRyeSkgPT4gKHsgZW50cnksIGRpc3Q6IHJlY29yZChlbnRyeS5kaXN0LCBcIk1pc3NpbmcgQ29tcG9zZXIgZGlzdHJpYnV0aW9uXCIpIH0pKVxuICAgICAgLmZpbHRlcigoeyBkaXN0IH0pID0+IGRpc3QudHlwZSAhPT0gXCJwYXRoXCIpXG4gICAgICAubWFwKCh7IGVudHJ5LCBkaXN0IH0pID0+ICh7XG4gICAgICAgIG5hbWU6IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgQ29tcG9zZXIgcGFja2FnZSBuYW1lXCIpLFxuICAgICAgICB2ZXJzaW9uOiBzdHJpbmcoZW50cnkudmVyc2lvbiwgXCJNaXNzaW5nIENvbXBvc2VyIHBhY2thZ2UgdmVyc2lvblwiKSxcbiAgICAgICAgZGlzdCxcbiAgICAgIH0pKVxuICAgICAgLm1hcCgoZW50cnkpID0+IHtcbiAgICAgICAgY29uc3QgcmVmZXJlbmNlID1cbiAgICAgICAgICBlbnRyeS5kaXN0LnJlZmVyZW5jZSA9PT0gdW5kZWZpbmVkIHx8IGVudHJ5LmRpc3QucmVmZXJlbmNlID09PSBudWxsXG4gICAgICAgICAgICA/IFwiXCJcbiAgICAgICAgICAgIDogc3RyaW5nKGVudHJ5LmRpc3QucmVmZXJlbmNlLCBcIkludmFsaWQgZGlzdHJpYnV0aW9uIHJlZmVyZW5jZVwiKTtcbiAgICAgICAgY29uc3Qga2V5ID0gYCR7ZW50cnkubmFtZX1AJHtlbnRyeS52ZXJzaW9ufSMke3JlZmVyZW5jZX1gO1xuICAgICAgICBjb25zdCBkaWdlc3QgPSBjaGVja3N1bXNba2V5XTtcbiAgICAgICAgaWYgKCFkaWdlc3QgfHwgIS9eW2EtZjAtOV17NjR9JC8udGVzdChkaWdlc3QpKSB0aHJvdyBuZXcgRXJyb3IoYE1pc3NpbmcgcmV2aWV3ZWQgQ29tcG9zZXIgaW50ZWdyaXR5OiAke2tleX1gKTtcbiAgICAgICAgcmV0dXJuIGFydGlmYWN0KFxuICAgICAgICAgIHN0cmluZyhlbnRyeS5kaXN0LnVybCwgXCJJbnZhbGlkIENvbXBvc2VyIFVSTFwiKSxcbiAgICAgICAgICBzcmkoZGlnZXN0KSxcbiAgICAgICAgICBgY29tcG9zZXIvJHtkaXJlY3RvcnkgPT09IFwiLlwiID8gXCJhcHBsaWNhdGlvblwiIDogZGlyZWN0b3J5fS8ke2VudHJ5Lm5hbWV9LyR7ZGlnZXN0fS56aXBgLFxuICAgICAgICApO1xuICAgICAgfSk7XG4gIH0pO1xufVxuXG4vKiogQSBidWlsZGVyIGNvbnN1bWVzIHRoZXNlIGRlcGVuZGVuY3kgaWRlbnRpdGllczsgZGVwZW5kZW5jeSByZXNvbHV0aW9uIHN0YXlzIGluIHRoZSBsYW5ndWFnZSdzIGxvY2suICovXG5leHBvcnQgZnVuY3Rpb24gbWFuYWdlZENoZWNrSW5wdXRzKHJvb3Q6IHN0cmluZywgcmVnaXN0cnlCeXRlcz86IEJ1ZmZlcikge1xuICBjb25zdCBpbnB1dHM6IE1hbmFnZWRTb3VyY2VbXSA9IFtdO1xuICBjb25zdCBzb3VyY2VIYXNoZXM6IFJlY29yZDxzdHJpbmcsIHN0cmluZz4gPSB7fTtcbiAgZm9yIChjb25zdCBbZmlsZSwgZ2VuZXJhdGUsIHNvdXJjZXNdIG9mIFtcbiAgICBbXG4gICAgICBcInBucG0tbG9jay55YW1sXCIsXG4gICAgICBucG1DaGVja0lucHV0cyxcbiAgICAgIFtcInBhY2thZ2UuanNvblwiLCBcInBucG0tbG9jay55YW1sXCIsIFwicG5wbS13b3Jrc3BhY2UueWFtbFwiLCBcIi5wbnBtZmlsZS5janNcIiwgXCIubnBtcmNcIl0sXG4gICAgXSxcbiAgICBbXCJDYXJnby5sb2NrXCIsIGNhcmdvQ2hlY2tJbnB1dHMsIFtcIkNhcmdvLnRvbWxcIiwgXCJDYXJnby5sb2NrXCJdXSxcbiAgICBbXCJ1di5sb2NrXCIsIHB5dGhvbkNoZWNrSW5wdXRzLCBbXCJweXByb2plY3QudG9tbFwiLCBcInV2LmxvY2tcIl1dLFxuICAgIFtcIkdlbWZpbGUubG9ja1wiLCBydWJ5Q2hlY2tJbnB1dHMsIFtcIkdlbWZpbGVcIiwgXCJHZW1maWxlLmxvY2tcIiwgZ2VtUHVibGlzaGVyRmlsZV1dLFxuICAgIFtcbiAgICAgIGNwYW5Mb2NrRmlsZSxcbiAgICAgIChyb290OiBzdHJpbmcpID0+XG4gICAgICAgIFsuLi5yZWFkQ3BhbkxvY2socm9vdCkuYXJjaGl2ZXNdLm1hcCgoW3BhdGgsIGVudHJ5XSkgPT4gYXJ0aWZhY3QoZW50cnkudXJsLCBzcmkoZW50cnkuc2hhMjU2KSwgYGNwYW4vJHtwYXRofWApKSxcbiAgICAgIGNwYW5JbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1xuICAgICAgcmFrdUxvY2tGaWxlLFxuICAgICAgKHJvb3Q6IHN0cmluZykgPT5cbiAgICAgICAgcmVhZFJha3VMb2NrKHJvb3QpLm1hcCgoZW50cnkpID0+XG4gICAgICAgICAgYXJ0aWZhY3QoZW50cnkudXJsLCByYWt1QXJjaGl2ZUludGVncml0eShlbnRyeSksIHJha3VBcmNoaXZlRGVzdGluYXRpb24oZW50cnkpKSxcbiAgICAgICAgKSxcbiAgICAgIHJha3VJbnB1dEZpbGVzLFxuICAgIF0sXG4gICAgW1xuICAgICAgbHVhTG9ja0ZpbGUsXG4gICAgICAocm9vdDogc3RyaW5nKSA9PlxuICAgICAgICByZWFkTHVhQXJjaGl2ZXMocm9vdCkuZmxhdE1hcCgoYXJjaGl2ZSkgPT4gW1xuICAgICAgICAgIGFydGlmYWN0KGFyY2hpdmUudXJsLCBzcmkoYXJjaGl2ZS5zaGEyNTYpLCBsdWFBcmNoaXZlRGVzdGluYXRpb24oYXJjaGl2ZSkpLFxuICAgICAgICAgIC4uLihhcmNoaXZlLnJvY2tzcGVjXG4gICAgICAgICAgICA/IFthcnRpZmFjdChhcmNoaXZlLnJvY2tzcGVjLnVybCwgc3JpKGFyY2hpdmUucm9ja3NwZWMuc2hhMjU2KSwgbHVhUm9ja3NwZWNEZXN0aW5hdGlvbihhcmNoaXZlKSldXG4gICAgICAgICAgICA6IFtdKSxcbiAgICAgICAgICAuLi4oYXJjaGl2ZS5zaWduYXR1cmVcbiAgICAgICAgICAgID8gW2FydGlmYWN0KGFyY2hpdmUuc2lnbmF0dXJlLnVybCwgc3JpKGFyY2hpdmUuc2lnbmF0dXJlLnNoYTI1NiksIGx1YUFyY2hpdmVEZXN0aW5hdGlvbihhcmNoaXZlKSArIFwiLnNpZ1wiKV1cbiAgICAgICAgICAgIDogW10pLFxuICAgICAgICBdKSxcbiAgICAgIGx1YUlucHV0RmlsZXMsXG4gICAgXSxcbiAgICBbXG4gICAgICBcIi5tdm4vY2hlY2tzdW1zL2NoZWNrc3Vtcy5zaGEyNTZcIixcbiAgICAgIG1hdmVuQ2hlY2tJbnB1dHMsXG4gICAgICBbXCJwb20ueG1sXCIsIFwiLm12bi9jaGVja3N1bXMvY2hlY2tzdW1zLnNoYTI1NlwiLCBcIi5tdm4vY2hlY2tzdW1zL29yaWdpbnMuanNvblwiLCBncmFkbGVWZXJpZmljYXRpb25dLFxuICAgIF0sXG4gICAgW1xuICAgICAgXCJjb21wb3Nlci5sb2NrXCIsXG4gICAgICBjb21wb3NlckNoZWNrSW5wdXRzLFxuICAgICAgW1xuICAgICAgICBcImNvbXBvc2VyLmpzb25cIixcbiAgICAgICAgXCJjb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwiLmNvbXBvc2VyL2NoZWNrc3Vtcy5qc29uXCIsXG4gICAgICAgIFwidG9vbHMvY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBvc2VyLmxvY2tcIixcbiAgICAgICAgXCJ0b29scy8uY29tcG9zZXIvY2hlY2tzdW1zLmpzb25cIixcbiAgICAgICAgXCJ0b29scy9jb21wYXQvY29tcG9zZXIuanNvblwiLFxuICAgICAgICBcInRvb2xzL2NvbXBhdC9jb21wb3Nlci5sb2NrXCIsXG4gICAgICAgIFwidG9vbHMvY29tcGF0Ly5jb21wb3Nlci9jaGVja3N1bXMuanNvblwiLFxuICAgICAgXSxcbiAgICBdLFxuICBdIGFzIGNvbnN0KSB7XG4gICAgaWYgKCFleGlzdHNTeW5jKGpvaW4ocm9vdCwgZmlsZSkpKSBjb250aW51ZTtcbiAgICBpbnB1dHMucHVzaCguLi5nZW5lcmF0ZShyb290KSk7XG4gICAgZm9yIChjb25zdCBzb3VyY2Ugb2Ygc291cmNlcylcbiAgICAgIGlmIChleGlzdHNTeW5jKGpvaW4ocm9vdCwgc291cmNlKSkpXG4gICAgICAgIHNvdXJjZUhhc2hlc1tzb3VyY2VdID0gZGVwZW5kZW5jeUlucHV0SGFzaChzb3VyY2UsIHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIHNvdXJjZSkpKTtcbiAgfVxuICBjb25zdCBleHRyYUZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiKTtcbiAgaWYgKGV4aXN0c1N5bmMoZXh0cmFGaWxlKSkge1xuICAgIGNvbnN0IGV4dHJhID0gbWFuYWdlZERlY2xhcmF0aW9uKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGV4dHJhRmlsZSwgXCJ1dGY4XCIpKSk7XG4gICAgc291cmNlSGFzaGVzW1wibWFuYWdlZC1leHRyYS1pbnB1dHMuanNvblwiXSA9IHNoYTI1NihyZWFkRmlsZVN5bmMoZXh0cmFGaWxlKSk7XG4gICAgaWYgKGV4dHJhLnNjaGVtYV92ZXJzaW9uICE9PSAxKSB0aHJvdyBuZXcgRXJyb3IoXCJVbmtub3duIG1hbmFnZWQgZXh0cmEtaW5wdXQgc2NoZW1hXCIpO1xuICAgIGZvciAoY29uc3QgW2ZpbGUsIGV4cGVjdGVkXSBvZiBPYmplY3QuZW50cmllcyhleHRyYS5zb3VyY2VfaGFzaGVzKSkge1xuICAgICAgaWYgKFxuICAgICAgICAhZmlsZSB8fFxuICAgICAgICBmaWxlLnN0YXJ0c1dpdGgoXCIvXCIpIHx8XG4gICAgICAgIGZpbGUuaW5jbHVkZXMoXCJcXFxcXCIpIHx8XG4gICAgICAgIGZpbGUuc3BsaXQoXCIvXCIpLnNvbWUoKHBhcnQpID0+ICFwYXJ0IHx8IHBhcnQgPT09IFwiLi5cIiB8fCBwYXJ0ID09PSBcIi5cIilcbiAgICAgIClcbiAgICAgICAgdGhyb3cgbmV3IEVycm9yKFwiVW5zYWZlIHN1cHBsZW1lbnRhbCBzb3VyY2UgcGF0aFwiKTtcbiAgICAgIGlmIChkZXBlbmRlbmN5SW5wdXRIYXNoKGZpbGUsIHJlYWRGaWxlU3luYyhqb2luKHJvb3QsIGZpbGUpKSkgIT09IGV4cGVjdGVkKVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYCR7ZmlsZX06IHJlZnJlc2ggZGVyaXZlZCBtYW5hZ2VkIGlucHV0c2ApO1xuICAgICAgc291cmNlSGFzaGVzW2ZpbGVdID0gZXhwZWN0ZWQ7XG4gICAgfVxuICAgIGlucHV0cy5wdXNoKC4uLmV4dHJhLmlucHV0cy5tYXAoKGVudHJ5KSA9PiBhcnRpZmFjdChlbnRyeS51cmwsIGVudHJ5Lmhhc2gsIGVudHJ5LmRlc3RpbmF0aW9uLCBlbnRyeS5wbGF0Zm9ybXMpKSk7XG4gIH1cbiAgY29uc3QgYm9vdHN0cmFwRmlsZSA9IGpvaW4ocm9vdCwgXCJtYW5hZ2VkLWJvb3RzdHJhcC5qc29uXCIpO1xuICBjb25zdCByZWdpc3RyeUZpbGUgPSBqb2luKHJvb3QsIFwibWFuYWdlZC1yZWdpc3RyeS5zaGEyNTZcIik7XG4gIGNvbnN0IHJlZ2lzdHJ5ID0gcmVnaXN0cnlCeXRlcyA/PyAoZXhpc3RzU3luYyhyZWdpc3RyeUZpbGUpID8gcmVhZEZpbGVTeW5jKHJlZ2lzdHJ5RmlsZSkgOiB1bmRlZmluZWQpO1xuICBpZiAocmVnaXN0cnkpIHtcbiAgICBpZiAoIS9eW2EtZjAtOV17NjR9XFxuJC8udGVzdChyZWdpc3RyeS50b1N0cmluZyhcInV0ZjhcIikpKSB0aHJvdyBuZXcgRXJyb3IoXCJJbnZhbGlkIG1hbmFnZWQgbnBtIHJlZ2lzdHJ5IHBpblwiKTtcbiAgICBzb3VyY2VIYXNoZXNbXCJtYW5hZ2VkLXJlZ2lzdHJ5LnNoYTI1NlwiXSA9IHNoYTI1NihyZWdpc3RyeSk7XG4gIH1cbiAgY29uc3QgYm9vdHN0cmFwID0gZXhpc3RzU3luYyhib290c3RyYXBGaWxlKVxuICAgID8gcmVjb3JkKEpTT04ucGFyc2UocmVhZEZpbGVTeW5jKGJvb3RzdHJhcEZpbGUsIFwidXRmOFwiKSksIFwiSW52YWxpZCBtYW5hZ2VkIGJvb3RzdHJhcFwiKVxuICAgIDogdW5kZWZpbmVkO1xuICBpZiAoYm9vdHN0cmFwKSB7XG4gICAgaWYgKGJvb3RzdHJhcC5zY2hlbWFfdmVyc2lvbiAhPT0gMSkgdGhyb3cgbmV3IEVycm9yKFwiVW5rbm93biBtYW5hZ2VkIGJvb3RzdHJhcCBzY2hlbWFcIik7XG4gICAgc291cmNlSGFzaGVzW1wibWFuYWdlZC1ib290c3RyYXAuanNvblwiXSA9IHNoYTI1NihyZWFkRmlsZVN5bmMoYm9vdHN0cmFwRmlsZSkpO1xuICAgIGZvciAoY29uc3QgW3BhdGgsIGVudHJ5XSBvZiBPYmplY3QuZW50cmllcyhcbiAgICAgIHJlY29yZChyZWNvcmQoYm9vdHN0cmFwLnBhY2thZ2VfbG9jaywgXCJJbnZhbGlkIGJvb3RzdHJhcCBsb2NrXCIpLnBhY2thZ2VzLCBcIkludmFsaWQgYm9vdHN0cmFwIHBhY2thZ2VzXCIpLFxuICAgICkpIHtcbiAgICAgIGlmICghcGF0aCkgY29udGludWU7XG4gICAgICBjb25zdCB2YWx1ZSA9IHJlY29yZChlbnRyeSwgXCJJbnZhbGlkIGJvb3RzdHJhcCBwYWNrYWdlXCIpO1xuICAgICAgY29uc3Qgc2VsZWN0ZWQgPSBwbGF0Zm9ybXMocGFja2FnZVBsYXRmb3JtKHZhbHVlKSk7XG4gICAgICBpZiAoc2VsZWN0ZWQubGVuZ3RoKVxuICAgICAgICBpbnB1dHMucHVzaChcbiAgICAgICAgICBhcnRpZmFjdChcbiAgICAgICAgICAgIHN0cmluZyh2YWx1ZS5yZXNvbHZlZCwgXCJJbnZhbGlkIGJvb3RzdHJhcCBVUkxcIiksXG4gICAgICAgICAgICB2YWx1ZS5pbnRlZ3JpdHksXG4gICAgICAgICAgICBgYm9vdHN0cmFwLyR7cGF0aC5yZXBsYWNlQWxsKFwiL1wiLCBcIi1cIil9LnRnemAsXG4gICAgICAgICAgICBzZWxlY3RlZCxcbiAgICAgICAgICApLFxuICAgICAgICApO1xuICAgIH1cbiAgfVxuICBjb25zdCBkZXN0aW5hdGlvbnMgPSBuZXcgTWFwPHN0cmluZywgTWFuYWdlZFNvdXJjZT4oKTtcbiAgZm9yIChjb25zdCBlbnRyeSBvZiBpbnB1dHMpIHtcbiAgICBjb25zdCBwcmV2aW91cyA9IGRlc3RpbmF0aW9ucy5nZXQoZW50cnkuZGVzdGluYXRpb24pO1xuICAgIGlmIChwcmV2aW91cyAmJiBKU09OLnN0cmluZ2lmeShwcmV2aW91cykgIT09IEpTT04uc3RyaW5naWZ5KGVudHJ5KSlcbiAgICAgIHRocm93IG5ldyBFcnJvcihgQ29uZmxpY3RpbmcgbWFuYWdlZCBpbnB1dDogJHtlbnRyeS5kZXN0aW5hdGlvbn1gKTtcbiAgICBkZXN0aW5hdGlvbnMuc2V0KGVudHJ5LmRlc3RpbmF0aW9uLCBlbnRyeSk7XG4gIH1cbiAgcmV0dXJuIG1hbmFnZWREZWNsYXJhdGlvbih7XG4gICAgc2NoZW1hX3ZlcnNpb246IDEsXG4gICAgc291cmNlX2hhc2hlczogT2JqZWN0LmZyb21FbnRyaWVzKE9iamVjdC5lbnRyaWVzKHNvdXJjZUhhc2hlcykuc29ydCgpKSxcbiAgICAuLi4oYm9vdHN0cmFwID8geyBib290c3RyYXA6IHRydWUgfSA6IHt9KSxcbiAgICAuLi4ocmVnaXN0cnkgPyB7IHJlZ2lzdHJ5OiB0cnVlIH0gOiB7fSksXG4gICAgaW5wdXRzOiBbLi4uZGVzdGluYXRpb25zLnZhbHVlcygpXS5zb3J0KChhLCBiKSA9PlxuICAgICAgYS5kZXN0aW5hdGlvbiA8IGIuZGVzdGluYXRpb24gPyAtMSA6IGEuZGVzdGluYXRpb24gPiBiLmRlc3RpbmF0aW9uID8gMSA6IDAsXG4gICAgKSxcbiAgfSk7XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQSxTQUFTLHVCQUF1QixzQkFBc0I7QUFDdEQsU0FBUyxVQUFVLFFBQVEsU0FBUyxRQUFRLFNBQVMsb0JBQW9CO0FBQ3pFLFNBQVMsMkJBQTJCO0FBQ3BDLFNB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QUFDYixRQUFJLFVBQVUsbUJBQW1CLEVBQUcsT0FBTSxJQUFJLE1BQU0sa0NBQWtDO0FBQ3RGLGlCQUFhLHdCQUF3QixJQUFJLE9BQU8sYUFBYSxhQUFhLENBQUM7QUFDM0UsZUFBVyxDQUFDLE1BQU0sS0FBSyxLQUFLLE9BQU87QUFBQSxNQUNqQyxPQUFPLE9BQU8sVUFBVSxjQUFjLHdCQUF3QixFQUFFLFVBQVUsNEJBQTRCO0FBQUEsSUFDeEcsR0FBRztBQUNELFVBQUksQ0FBQyxLQUFNO0FBQ1gsWUFBTSxRQUFRLE9BQU8sT0FBTywyQkFBMkI7QUFDdkQsWUFBTSxXQUFXLFVBQVUsZ0JBQWdCLEtBQUssQ0FBQztBQUNqRCxVQUFJLFNBQVM7QUFDWCxlQUFPO0FBQUEsVUFDTDtBQUFBLFlBQ0UsT0FBTyxNQUFNLFVBQVUsdUJBQXVCO0FBQUEsWUFDOUMsTUFBTTtBQUFBLFlBQ04sYUFBYSxLQUFLLFdBQVcsS0FBSyxHQUFHLENBQUM7QUFBQSxZQUN0QztBQUFBLFVBQ0Y7QUFBQSxRQUNGO0FBQUEsSUFDSjtBQUFBLEVBQ0Y7QUFDQSxRQUFNLGVBQWUsb0JBQUksSUFBMkI7QUFDcEQsYUFBVyxTQUFTLFFBQVE7QUFDMUIsVUFBTSxXQUFXLGFBQWEsSUFBSSxNQUFNLFdBQVc7QUFDbkQsUUFBSSxZQUFZLEtBQUssVUFBVSxRQUFRLE1BQU0sS0FBSyxVQUFVLEtBQUs7QUFDL0QsWUFBTSxJQUFJLE1BQU0sOEJBQThCLE1BQU0sV0FBVyxFQUFFO0FBQ25FLGlCQUFhLElBQUksTUFBTSxhQUFhLEtBQUs7QUFBQSxFQUMzQztBQUNBLFNBQU8sbUJBQW1CO0FBQUEsSUFDeEIsZ0JBQWdCO0FBQUEsSUFDaEIsZUFBZSxPQUFPLFlBQVksT0FBTyxRQUFRLFlBQVksRUFBRSxLQUFLLENBQUM7QUFBQSxJQUNyRSxHQUFJLFlBQVksRUFBRSxXQUFXLEtBQUssSUFBSSxDQUFDO0FBQUEsSUFDdkMsR0FBSSxXQUFXLEVBQUUsVUFBVSxLQUFLLElBQUksQ0FBQztBQUFBLElBQ3JDLFFBQVEsQ0FBQyxHQUFHLGFBQWEsT0FBTyxDQUFDLEVBQUU7QUFBQSxNQUFLLENBQUMsR0FBRyxNQUMxQyxFQUFFLGNBQWMsRUFBRSxjQUFjLEtBQUssRUFBRSxjQUFjLEVBQUUsY0FBYyxJQUFJO0FBQUEsSUFDM0U7QUFBQSxFQUNGLENBQUM7QUFDSDsiLCJuYW1lcyI6WyJwbGF0Zm9ybXMiLCJzaGEyNTYiLCJyb290Il0sImZpbGUiOiJhcHAvc3JjL2NvcmUvZXhlY3V0aW9uL2Vudmlyb25tZW50cy9tYW5hZ2VkL21hbmFnZWQtY2hlY2staW5wdXRzLm1qcyJ9
