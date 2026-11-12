// Generated from npm-registry.mts; edit the TypeScript source.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { required, record, string, stringRecord } from "../../../runtime/values.mjs";
import { pnpmPackages, pnpmIdentity } from "../../../toolchains/pnpm-lock.mjs";
import { readNpmLock } from "./managed-check-inputs.mjs";
async function registryJSON(url, limit = 2 * 1024 ** 2, signal) {
  const response = await fetch(url, {
    redirect: "error",
    signal: AbortSignal.any([AbortSignal.timeout(3e4), ...signal ? [signal] : []])
  });
  if (!response.ok) throw new Error(`${url}: HTTP ${String(response.status)}`);
  const chunks = [];
  let length = 0;
  for await (const bytes of required(response.body, "Missing registry response body")) {
    length += bytes.length;
    if (length > limit) throw new Error(`${url}: metadata exceeds its size limit`);
    chunks.push(Buffer.from(bytes));
  }
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return value;
}
function npmManifest(value) {
  const entry = record(value, "Invalid npm manifest");
  for (const name of ["name", "version"])
    if (entry[name] !== void 0) string(entry[name], "Invalid npm manifest field");
  if (entry.dist !== void 0) {
    const dist = record(entry.dist, "Invalid npm distribution");
    for (const name of ["integrity", "tarball"])
      if (dist[name] !== void 0) string(dist[name], "Invalid npm distribution field");
    if (dist.attestations !== void 0) {
      const attestations = record(dist.attestations, "Invalid npm attestations");
      if (attestations.url !== void 0) string(attestations.url, "Invalid npm attestation URL");
    }
  }
  return entry;
}
function npmMetadata(value) {
  const entry = record(value, "Invalid npm registry metadata");
  return {
    name: string(entry.name, "Missing registry package name"),
    time: stringRecord(entry.time, "Invalid publication times"),
    versions: Object.fromEntries(
      Object.entries(record(entry.versions, "Missing package versions")).map(([version, manifest]) => [
        version,
        npmManifest(manifest)
      ])
    )
  };
}
function lockedNpmVersions(lock) {
  const document = { packages: pnpmPackages(lock) };
  const locked = /* @__PURE__ */ new Map();
  for (const [key, entry] of Object.entries(readNpmLock(document).packages ?? {})) {
    const { name, version } = pnpmIdentity(key);
    const versions = locked.get(name) ?? /* @__PURE__ */ new Map();
    versions.set(version, string(entry.resolution?.integrity, `Missing locked npm integrity: ${key}`));
    locked.set(name, versions);
  }
  return locked;
}
function projectRegistry(locked, metadata) {
  const packages = /* @__PURE__ */ Object.create(null);
  for (const [name, versions] of locked) {
    const value = metadata[name];
    if (value?.name !== name || !Object.hasOwn(value, "versions") || !Object.hasOwn(value, "time"))
      throw new Error(`Incomplete registry metadata: ${name}`);
    let cutoff = -Infinity;
    for (const [version, integrity] of versions) {
      if (value.versions[version]?.dist?.integrity !== integrity)
        throw new Error(`Registry metadata does not match locked integrity: ${name}@${version}`);
      cutoff = Math.max(cutoff, publication(value, version));
    }
    const history = Object.entries(value.versions).filter(([version]) => publication(value, version) <= cutoff);
    packages[name] = {
      name,
      // pnpm requires this key. A frozen installation never resolves a moving tag.
      "dist-tags": {},
      time: Object.fromEntries(
        history.map(([version]) => [version, required(value.time[version], "Missing npm publication")])
      ),
      versions: Object.fromEntries(
        history.map(([version, manifest]) => [
          version,
          versions.has(version) ? manifest : {
            name,
            version,
            deprecated: manifest.deprecated,
            _npmUser: manifest._npmUser,
            dist: {
              tarball: manifest.dist?.tarball,
              attestations: manifest.dist?.attestations,
              revisions: manifest.dist?.revisions
            }
          }
        ])
      )
    };
  }
  return Buffer.from(
    JSON.stringify(packages, (_key, value) => {
      if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    })
  );
}
function publication(value, version) {
  const stamp = Date.parse(value.time[version] ?? "");
  if (!Number.isFinite(stamp)) throw new Error(`Missing publication time: ${value.name}@${version}`);
  return stamp;
}
function registryPin(bytes) {
  return Buffer.from(createHash("sha256").update(bytes).digest("hex") + "\n");
}
function npmRegistrySnapshot(directory, metadata) {
  return projectRegistry(lockedNpmVersions(readFileSync(join(directory, "pnpm-lock.yaml"), "utf8")), metadata);
}
async function prepareNpmRegistry(lock, cache = /* @__PURE__ */ new Map(), signal) {
  const locked = lockedNpmVersions(lock);
  const packages = [...locked.keys()];
  const metadata = /* @__PURE__ */ Object.create(null);
  for (let offset = 0; offset < packages.length; offset += 8) {
    signal?.throwIfAborted();
    await Promise.all(
      packages.slice(offset, offset + 8).map(async (name) => {
        if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(name) || name === "." || name === "..")
          throw new Error(`Invalid registry package: ${name}`);
        if (!cache.has(name))
          cache.set(name, registryJSON(`https://registry.npmjs.org/${name}`, 64 * 1024 ** 2, signal).then(npmMetadata));
        metadata[name] = await required(cache.get(name), `Missing registry request: ${name}`);
      })
    );
  }
  return projectRegistry(locked, metadata);
}
export {
  npmManifest,
  npmRegistrySnapshot,
  prepareNpmRegistry,
  registryJSON,
  registryPin
};
//# sourceMappingURL=data:application/json;base64,eyJ2ZXJzaW9uIjozLCJzb3VyY2VzIjpbIm5wbS1yZWdpc3RyeS5tdHMiXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgY3JlYXRlSGFzaCB9IGZyb20gXCJub2RlOmNyeXB0b1wiO1xuaW1wb3J0IHsgcmVhZEZpbGVTeW5jIH0gZnJvbSBcIm5vZGU6ZnNcIjtcbmltcG9ydCB7IGpvaW4gfSBmcm9tIFwibm9kZTpwYXRoXCI7XG5pbXBvcnQgeyByZXF1aXJlZCwgcmVjb3JkLCBzdHJpbmcsIHN0cmluZ1JlY29yZCB9IGZyb20gXCIuLi8uLi8uLi9ydW50aW1lL3ZhbHVlcy5tanNcIjtcbmltcG9ydCB7IHBucG1QYWNrYWdlcywgcG5wbUlkZW50aXR5IH0gZnJvbSBcIi4uLy4uLy4uL3Rvb2xjaGFpbnMvcG5wbS1sb2NrLm1qc1wiO1xuaW1wb3J0IHsgcmVhZE5wbUxvY2sgfSBmcm9tIFwiLi9tYW5hZ2VkLWNoZWNrLWlucHV0cy5tanNcIjtcblxuaW50ZXJmYWNlIE5wbU1hbmlmZXN0IHtcbiAgbmFtZT86IHN0cmluZztcbiAgdmVyc2lvbj86IHN0cmluZztcbiAgZGVwcmVjYXRlZD86IHVua25vd247XG4gIF9ucG1Vc2VyPzogdW5rbm93bjtcbiAgZGlzdD86IHtcbiAgICBpbnRlZ3JpdHk/OiBzdHJpbmc7XG4gICAgdGFyYmFsbD86IHN0cmluZyB8IHVuZGVmaW5lZDtcbiAgICBhdHRlc3RhdGlvbnM/OiB7IHVybD86IHN0cmluZzsgcHJvdmVuYW5jZT86IHVua25vd24gfSB8IHVuZGVmaW5lZDtcbiAgICByZXZpc2lvbnM/OiB1bmtub3duO1xuICB9O1xufVxuZXhwb3J0IGludGVyZmFjZSBOcG1NZXRhZGF0YSB7XG4gIG5hbWU6IHN0cmluZztcbiAgdGltZTogUmVjb3JkPHN0cmluZywgc3RyaW5nPjtcbiAgXCJkaXN0LXRhZ3NcIj86IFJlY29yZDxzdHJpbmcsIHN0cmluZz47XG5cbiAgdmVyc2lvbnM6IFJlY29yZDxzdHJpbmcsIE5wbU1hbmlmZXN0Pjtcbn1cblxuZXhwb3J0IGFzeW5jIGZ1bmN0aW9uIHJlZ2lzdHJ5SlNPTih1cmw6IHN0cmluZywgbGltaXQgPSAyICogMTAyNCAqKiAyLCBzaWduYWw/OiBBYm9ydFNpZ25hbCkge1xuICBjb25zdCByZXNwb25zZSA9IGF3YWl0IGZldGNoKHVybCwge1xuICAgIHJlZGlyZWN0OiBcImVycm9yXCIsXG4gICAgc2lnbmFsOiBBYm9ydFNpZ25hbC5hbnkoW0Fib3J0U2lnbmFsLnRpbWVvdXQoMzBfMDAwKSwgLi4uKHNpZ25hbCA/IFtzaWduYWxdIDogW10pXSksXG4gIH0pO1xuICBpZiAoIXJlc3BvbnNlLm9rKSB0aHJvdyBuZXcgRXJyb3IoYCR7dXJsfTogSFRUUCAke1N0cmluZyhyZXNwb25zZS5zdGF0dXMpfWApO1xuICBjb25zdCBjaHVua3MgPSBbXTtcbiAgbGV0IGxlbmd0aCA9IDA7XG4gIGZvciBhd2FpdCAoY29uc3QgYnl0ZXMgb2YgcmVxdWlyZWQocmVzcG9uc2UuYm9keSwgXCJNaXNzaW5nIHJlZ2lzdHJ5IHJlc3BvbnNlIGJvZHlcIikpIHtcbiAgICBsZW5ndGggKz0gYnl0ZXMubGVuZ3RoO1xuICAgIGlmIChsZW5ndGggPiBsaW1pdCkgdGhyb3cgbmV3IEVycm9yKGAke3VybH06IG1ldGFkYXRhIGV4Y2VlZHMgaXRzIHNpemUgbGltaXRgKTtcbiAgICBjaHVua3MucHVzaChCdWZmZXIuZnJvbShieXRlcykpO1xuICB9XG4gIGNvbnN0IHZhbHVlOiB1bmtub3duID0gSlNPTi5wYXJzZShCdWZmZXIuY29uY2F0KGNodW5rcykudG9TdHJpbmcoXCJ1dGY4XCIpKTtcbiAgcmV0dXJuIHZhbHVlO1xufVxuXG5leHBvcnQgZnVuY3Rpb24gbnBtTWFuaWZlc3QodmFsdWU6IHVua25vd24pOiBOcG1NYW5pZmVzdCB7XG4gIGNvbnN0IGVudHJ5ID0gcmVjb3JkKHZhbHVlLCBcIkludmFsaWQgbnBtIG1hbmlmZXN0XCIpO1xuICBmb3IgKGNvbnN0IG5hbWUgb2YgW1wibmFtZVwiLCBcInZlcnNpb25cIl0pXG4gICAgaWYgKGVudHJ5W25hbWVdICE9PSB1bmRlZmluZWQpIHN0cmluZyhlbnRyeVtuYW1lXSwgXCJJbnZhbGlkIG5wbSBtYW5pZmVzdCBmaWVsZFwiKTtcbiAgaWYgKGVudHJ5LmRpc3QgIT09IHVuZGVmaW5lZCkge1xuICAgIGNvbnN0IGRpc3QgPSByZWNvcmQoZW50cnkuZGlzdCwgXCJJbnZhbGlkIG5wbSBkaXN0cmlidXRpb25cIik7XG4gICAgZm9yIChjb25zdCBuYW1lIG9mIFtcImludGVncml0eVwiLCBcInRhcmJhbGxcIl0pXG4gICAgICBpZiAoZGlzdFtuYW1lXSAhPT0gdW5kZWZpbmVkKSBzdHJpbmcoZGlzdFtuYW1lXSwgXCJJbnZhbGlkIG5wbSBkaXN0cmlidXRpb24gZmllbGRcIik7XG4gICAgaWYgKGRpc3QuYXR0ZXN0YXRpb25zICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIGNvbnN0IGF0dGVzdGF0aW9ucyA9IHJlY29yZChkaXN0LmF0dGVzdGF0aW9ucywgXCJJbnZhbGlkIG5wbSBhdHRlc3RhdGlvbnNcIik7XG4gICAgICBpZiAoYXR0ZXN0YXRpb25zLnVybCAhPT0gdW5kZWZpbmVkKSBzdHJpbmcoYXR0ZXN0YXRpb25zLnVybCwgXCJJbnZhbGlkIG5wbSBhdHRlc3RhdGlvbiBVUkxcIik7XG4gICAgfVxuICB9XG4gIC8vIE9wdGlvbmFsIGZpZWxkcyBhYm92ZSBhcmUgY2hlY2tlZDsgaGlzdG9yaWNhbCBtZXRhZGF0YSBub3QgdXNlZCBieSB0aGlzIGFkYXB0ZXIgcmVtYWlucyBpbnRhY3QuXG4gIHJldHVybiBlbnRyeTtcbn1cblxuZnVuY3Rpb24gbnBtTWV0YWRhdGEodmFsdWU6IHVua25vd24pOiBOcG1NZXRhZGF0YSB7XG4gIGNvbnN0IGVudHJ5ID0gcmVjb3JkKHZhbHVlLCBcIkludmFsaWQgbnBtIHJlZ2lzdHJ5IG1ldGFkYXRhXCIpO1xuICByZXR1cm4ge1xuICAgIG5hbWU6IHN0cmluZyhlbnRyeS5uYW1lLCBcIk1pc3NpbmcgcmVnaXN0cnkgcGFja2FnZSBuYW1lXCIpLFxuICAgIHRpbWU6IHN0cmluZ1JlY29yZChlbnRyeS50aW1lLCBcIkludmFsaWQgcHVibGljYXRpb24gdGltZXNcIiksXG4gICAgdmVyc2lvbnM6IE9iamVjdC5mcm9tRW50cmllcyhcbiAgICAgIE9iamVjdC5lbnRyaWVzKHJlY29yZChlbnRyeS52ZXJzaW9ucywgXCJNaXNzaW5nIHBhY2thZ2UgdmVyc2lvbnNcIikpLm1hcCgoW3ZlcnNpb24sIG1hbmlmZXN0XSkgPT4gW1xuICAgICAgICB2ZXJzaW9uLFxuICAgICAgICBucG1NYW5pZmVzdChtYW5pZmVzdCksXG4gICAgICBdKSxcbiAgICApLFxuICB9O1xufVxuXG5mdW5jdGlvbiBsb2NrZWROcG1WZXJzaW9ucyhsb2NrOiBzdHJpbmcpIHtcbiAgY29uc3QgZG9jdW1lbnQgPSB7IHBhY2thZ2VzOiBwbnBtUGFja2FnZXMobG9jaykgfTtcbiAgY29uc3QgbG9ja2VkID0gbmV3IE1hcDxzdHJpbmcsIE1hcDxzdHJpbmcsIHN0cmluZz4+KCk7XG4gIGZvciAoY29uc3QgW2tleSwgZW50cnldIG9mIE9iamVjdC5lbnRyaWVzKHJlYWROcG1Mb2NrKGRvY3VtZW50KS5wYWNrYWdlcyA/PyB7fSkpIHtcbiAgICBjb25zdCB7IG5hbWUsIHZlcnNpb24gfSA9IHBucG1JZGVudGl0eShrZXkpO1xuICAgIGNvbnN0IHZlcnNpb25zID0gbG9ja2VkLmdldChuYW1lKSA/PyBuZXcgTWFwPHN0cmluZywgc3RyaW5nPigpO1xuICAgIHZlcnNpb25zLnNldCh2ZXJzaW9uLCBzdHJpbmcoZW50cnkucmVzb2x1dGlvbj8uaW50ZWdyaXR5LCBgTWlzc2luZyBsb2NrZWQgbnBtIGludGVncml0eTogJHtrZXl9YCkpO1xuICAgIGxvY2tlZC5zZXQobmFtZSwgdmVyc2lvbnMpO1xuICB9XG4gIHJldHVybiBsb2NrZWQ7XG59XG5cbi8vIEEgbGF0ZXIgcHVibGljYXRpb24gbXVzdCBub3QgY2hhbmdlIGZyb3plbiBpbnN0YWxscy4gUmV0YWluIHRoZSB0cnVzdCBoaXN0b3J5IHRocm91Z2ggdGhlIGxhc3Rcbi8vIGxvY2tlZCBwdWJsaWNhdGlvbiwgaW5jbHVkaW5nIG9sZGVyIHZlcnNpb25zIHBucG0gZXhhbWluZXMgZm9yIHB1Ymxpc2hlciBkb3duZ3JhZGVzLlxuZnVuY3Rpb24gcHJvamVjdFJlZ2lzdHJ5KGxvY2tlZDogUmV0dXJuVHlwZTx0eXBlb2YgbG9ja2VkTnBtVmVyc2lvbnM+LCBtZXRhZGF0YTogUmVjb3JkPHN0cmluZywgTnBtTWV0YWRhdGE+KSB7XG4gIGNvbnN0IHBhY2thZ2VzID0gT2JqZWN0LmNyZWF0ZShudWxsKSBhcyBSZWNvcmQ8c3RyaW5nLCBOcG1NZXRhZGF0YT47XG4gIGZvciAoY29uc3QgW25hbWUsIHZlcnNpb25zXSBvZiBsb2NrZWQpIHtcbiAgICBjb25zdCB2YWx1ZSA9IG1ldGFkYXRhW25hbWVdO1xuICAgIGlmICh2YWx1ZT8ubmFtZSAhPT0gbmFtZSB8fCAhT2JqZWN0Lmhhc093bih2YWx1ZSwgXCJ2ZXJzaW9uc1wiKSB8fCAhT2JqZWN0Lmhhc093bih2YWx1ZSwgXCJ0aW1lXCIpKVxuICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbmNvbXBsZXRlIHJlZ2lzdHJ5IG1ldGFkYXRhOiAke25hbWV9YCk7XG4gICAgbGV0IGN1dG9mZiA9IC1JbmZpbml0eTtcbiAgICBmb3IgKGNvbnN0IFt2ZXJzaW9uLCBpbnRlZ3JpdHldIG9mIHZlcnNpb25zKSB7XG4gICAgICBpZiAodmFsdWUudmVyc2lvbnNbdmVyc2lvbl0/LmRpc3Q/LmludGVncml0eSAhPT0gaW50ZWdyaXR5KVxuICAgICAgICB0aHJvdyBuZXcgRXJyb3IoYFJlZ2lzdHJ5IG1ldGFkYXRhIGRvZXMgbm90IG1hdGNoIGxvY2tlZCBpbnRlZ3JpdHk6ICR7bmFtZX1AJHt2ZXJzaW9ufWApO1xuICAgICAgY3V0b2ZmID0gTWF0aC5tYXgoY3V0b2ZmLCBwdWJsaWNhdGlvbih2YWx1ZSwgdmVyc2lvbikpO1xuICAgIH1cbiAgICBjb25zdCBoaXN0b3J5ID0gT2JqZWN0LmVudHJpZXModmFsdWUudmVyc2lvbnMpLmZpbHRlcigoW3ZlcnNpb25dKSA9PiBwdWJsaWNhdGlvbih2YWx1ZSwgdmVyc2lvbikgPD0gY3V0b2ZmKTtcbiAgICBwYWNrYWdlc1tuYW1lXSA9IHtcbiAgICAgIG5hbWUsXG4gICAgICAvLyBwbnBtIHJlcXVpcmVzIHRoaXMga2V5LiBBIGZyb3plbiBpbnN0YWxsYXRpb24gbmV2ZXIgcmVzb2x2ZXMgYSBtb3ZpbmcgdGFnLlxuICAgICAgXCJkaXN0LXRhZ3NcIjoge30sXG4gICAgICB0aW1lOiBPYmplY3QuZnJvbUVudHJpZXMoXG4gICAgICAgIGhpc3RvcnkubWFwKChbdmVyc2lvbl0pID0+IFt2ZXJzaW9uLCByZXF1aXJlZCh2YWx1ZS50aW1lW3ZlcnNpb25dLCBcIk1pc3NpbmcgbnBtIHB1YmxpY2F0aW9uXCIpXSksXG4gICAgICApLFxuICAgICAgdmVyc2lvbnM6IE9iamVjdC5mcm9tRW50cmllcyhcbiAgICAgICAgaGlzdG9yeS5tYXAoKFt2ZXJzaW9uLCBtYW5pZmVzdF0pID0+IFtcbiAgICAgICAgICB2ZXJzaW9uLFxuICAgICAgICAgIHZlcnNpb25zLmhhcyh2ZXJzaW9uKVxuICAgICAgICAgICAgPyBtYW5pZmVzdFxuICAgICAgICAgICAgOiB7XG4gICAgICAgICAgICAgICAgbmFtZSxcbiAgICAgICAgICAgICAgICB2ZXJzaW9uLFxuICAgICAgICAgICAgICAgIGRlcHJlY2F0ZWQ6IG1hbmlmZXN0LmRlcHJlY2F0ZWQsXG4gICAgICAgICAgICAgICAgX25wbVVzZXI6IG1hbmlmZXN0Ll9ucG1Vc2VyLFxuICAgICAgICAgICAgICAgIGRpc3Q6IHtcbiAgICAgICAgICAgICAgICAgIHRhcmJhbGw6IG1hbmlmZXN0LmRpc3Q/LnRhcmJhbGwsXG4gICAgICAgICAgICAgICAgICBhdHRlc3RhdGlvbnM6IG1hbmlmZXN0LmRpc3Q/LmF0dGVzdGF0aW9ucyxcbiAgICAgICAgICAgICAgICAgIHJldmlzaW9uczogbWFuaWZlc3QuZGlzdD8ucmV2aXNpb25zLFxuICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgIH0sXG4gICAgICAgIF0pLFxuICAgICAgKSxcbiAgICB9O1xuICB9XG4gIC8vIFJlZ2lzdHJ5IHJlc3BvbnNlcyBjYW4gcmVvcmRlciBrZXlzLiBDYW5vbmljYWxpemUgb2JqZWN0IGtleXMgd2l0aG91dCByZW9yZGVyaW5nIGxpc3RzLlxuICByZXR1cm4gQnVmZmVyLmZyb20oXG4gICAgSlNPTi5zdHJpbmdpZnkocGFja2FnZXMsIChfa2V5LCB2YWx1ZTogdW5rbm93bikgPT4ge1xuICAgICAgaWYgKHZhbHVlID09PSBudWxsIHx8IHR5cGVvZiB2YWx1ZSAhPT0gXCJvYmplY3RcIiB8fCBBcnJheS5pc0FycmF5KHZhbHVlKSkgcmV0dXJuIHZhbHVlO1xuICAgICAgcmV0dXJuIE9iamVjdC5mcm9tRW50cmllcyhPYmplY3QuZW50cmllcyh2YWx1ZSkuc29ydCgoW2FdLCBbYl0pID0+IChhIDwgYiA/IC0xIDogYSA+IGIgPyAxIDogMCkpKTtcbiAgICB9KSxcbiAgKTtcbn1cblxuZnVuY3Rpb24gcHVibGljYXRpb24odmFsdWU6IE5wbU1ldGFkYXRhLCB2ZXJzaW9uOiBzdHJpbmcpIHtcbiAgY29uc3Qgc3RhbXAgPSBEYXRlLnBhcnNlKHZhbHVlLnRpbWVbdmVyc2lvbl0gPz8gXCJcIik7XG4gIGlmICghTnVtYmVyLmlzRmluaXRlKHN0YW1wKSkgdGhyb3cgbmV3IEVycm9yKGBNaXNzaW5nIHB1YmxpY2F0aW9uIHRpbWU6ICR7dmFsdWUubmFtZX1AJHt2ZXJzaW9ufWApO1xuICByZXR1cm4gc3RhbXA7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiByZWdpc3RyeVBpbihieXRlczogQnVmZmVyKSB7XG4gIHJldHVybiBCdWZmZXIuZnJvbShjcmVhdGVIYXNoKFwic2hhMjU2XCIpLnVwZGF0ZShieXRlcykuZGlnZXN0KFwiaGV4XCIpICsgXCJcXG5cIik7XG59XG5cbmV4cG9ydCBmdW5jdGlvbiBucG1SZWdpc3RyeVNuYXBzaG90KGRpcmVjdG9yeTogc3RyaW5nLCBtZXRhZGF0YTogUmVjb3JkPHN0cmluZywgTnBtTWV0YWRhdGE+KSB7XG4gIHJldHVybiBwcm9qZWN0UmVnaXN0cnkobG9ja2VkTnBtVmVyc2lvbnMocmVhZEZpbGVTeW5jKGpvaW4oZGlyZWN0b3J5LCBcInBucG0tbG9jay55YW1sXCIpLCBcInV0ZjhcIikpLCBtZXRhZGF0YSk7XG59XG5cbmV4cG9ydCBhc3luYyBmdW5jdGlvbiBwcmVwYXJlTnBtUmVnaXN0cnkoXG4gIGxvY2s6IHN0cmluZyxcbiAgY2FjaGUgPSBuZXcgTWFwPHN0cmluZywgUHJvbWlzZTxOcG1NZXRhZGF0YT4+KCksXG4gIHNpZ25hbD86IEFib3J0U2lnbmFsLFxuKSB7XG4gIGNvbnN0IGxvY2tlZCA9IGxvY2tlZE5wbVZlcnNpb25zKGxvY2spO1xuICBjb25zdCBwYWNrYWdlcyA9IFsuLi5sb2NrZWQua2V5cygpXTtcbiAgY29uc3QgbWV0YWRhdGEgPSBPYmplY3QuY3JlYXRlKG51bGwpIGFzIFJlY29yZDxzdHJpbmcsIE5wbU1ldGFkYXRhPjtcbiAgZm9yIChsZXQgb2Zmc2V0ID0gMDsgb2Zmc2V0IDwgcGFja2FnZXMubGVuZ3RoOyBvZmZzZXQgKz0gOCkge1xuICAgIHNpZ25hbD8udGhyb3dJZkFib3J0ZWQoKTtcbiAgICBhd2FpdCBQcm9taXNlLmFsbChcbiAgICAgIHBhY2thZ2VzLnNsaWNlKG9mZnNldCwgb2Zmc2V0ICsgOCkubWFwKGFzeW5jIChuYW1lKSA9PiB7XG4gICAgICAgIGlmICghL14oQFthLXowLTkuXy1dK1xcLyk/W2EtejAtOS5fLV0rJC8udGVzdChuYW1lKSB8fCBuYW1lID09PSBcIi5cIiB8fCBuYW1lID09PSBcIi4uXCIpXG4gICAgICAgICAgdGhyb3cgbmV3IEVycm9yKGBJbnZhbGlkIHJlZ2lzdHJ5IHBhY2thZ2U6ICR7bmFtZX1gKTtcbiAgICAgICAgaWYgKCFjYWNoZS5oYXMobmFtZSkpXG4gICAgICAgICAgY2FjaGUuc2V0KG5hbWUsIHJlZ2lzdHJ5SlNPTihgaHR0cHM6Ly9yZWdpc3RyeS5ucG1qcy5vcmcvJHtuYW1lfWAsIDY0ICogMTAyNCAqKiAyLCBzaWduYWwpLnRoZW4obnBtTWV0YWRhdGEpKTtcbiAgICAgICAgbWV0YWRhdGFbbmFtZV0gPSBhd2FpdCByZXF1aXJlZChjYWNoZS5nZXQobmFtZSksIGBNaXNzaW5nIHJlZ2lzdHJ5IHJlcXVlc3Q6ICR7bmFtZX1gKTtcbiAgICAgIH0pLFxuICAgICk7XG4gIH1cbiAgcmV0dXJuIHByb2plY3RSZWdpc3RyeShsb2NrZWQsIG1ldGFkYXRhKTtcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLFNBQVMsa0JBQWtCO0FBQzNCLFNBQVMsb0JBQW9CO0FBQzdCLFNBQVMsWUFBWTtBQUNyQixTQUFTLFVBQVUsUUFBUSxRQUFRLG9CQUFvQjtBQUN2RCxTQUFTLGNBQWMsb0JBQW9CO0FBQzNDLFNBQVMsbUJBQW1CO0FBc0I1QixlQUFzQixhQUFhLEtBQWEsUUFBUSxJQUFJLFFBQVEsR0FBRyxRQUFzQjtBQUMzRixRQUFNLFdBQVcsTUFBTSxNQUFNLEtBQUs7QUFBQSxJQUNoQyxVQUFVO0FBQUEsSUFDVixRQUFRLFlBQVksSUFBSSxDQUFDLFlBQVksUUFBUSxHQUFNLEdBQUcsR0FBSSxTQUFTLENBQUMsTUFBTSxJQUFJLENBQUMsQ0FBRSxDQUFDO0FBQUEsRUFDcEYsQ0FBQztBQUNELE1BQUksQ0FBQyxTQUFTLEdBQUksT0FBTSxJQUFJLE1BQU0sR0FBRyxHQUFHLFVBQVUsT0FBTyxTQUFTLE1BQU0sQ0FBQyxFQUFFO0FBQzNFLFFBQU0sU0FBUyxDQUFDO0FBQ2hCLE1BQUksU0FBUztBQUNiLG1CQUFpQixTQUFTLFNBQVMsU0FBUyxNQUFNLGdDQUFnQyxHQUFHO0FBQ25GLGNBQVUsTUFBTTtBQUNoQixRQUFJLFNBQVMsTUFBTyxPQUFNLElBQUksTUFBTSxHQUFHLEdBQUcsbUNBQW1DO0FBQzdFLFdBQU8sS0FBSyxPQUFPLEtBQUssS0FBSyxDQUFDO0FBQUEsRUFDaEM7QUFDQSxRQUFNLFFBQWlCLEtBQUssTUFBTSxPQUFPLE9BQU8sTUFBTSxFQUFFLFNBQVMsTUFBTSxDQUFDO0FBQ3hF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T0FBTyxLQUFLLElBQUksSUFBSTtBQUM1RTtBQUVPLFNBQVMsb0JBQW9CLFdBQW1CLFVBQXVDO0FBQzVGLFNBQU8sZ0JBQWdCLGtCQUFrQixhQUFhLEtBQUssV0FBVyxnQkFBZ0IsR0FBRyxNQUFNLENBQUMsR0FBRyxRQUFRO0FBQzdHO0FBRUEsZUFBc0IsbUJBQ3BCLE1BQ0EsUUFBUSxvQkFBSSxJQUFrQyxHQUM5QyxRQUNBO0FBQ0EsUUFBTSxTQUFTLGtCQUFrQixJQUFJO0FBQ3JDLFFBQU0sV0FBVyxDQUFDLEdBQUcsT0FBTyxLQUFLLENBQUM7QUFDbEMsUUFBTSxXQUFXLHVCQUFPLE9BQU8sSUFBSTtBQUNuQyxXQUFTLFNBQVMsR0FBRyxTQUFTLFNBQVMsUUFBUSxVQUFVLEdBQUc7QUFDMUQsWUFBUSxlQUFlO0FBQ3ZCLFVBQU0sUUFBUTtBQUFBLE1BQ1osU0FBUyxNQUFNLFFBQVEsU0FBUyxDQUFDLEVBQUUsSUFBSSxPQUFPLFNBQVM7QUFDckQsWUFBSSxDQUFDLG1DQUFtQyxLQUFLLElBQUksS0FBSyxTQUFTLE9BQU8sU0FBUztBQUM3RSxnQkFBTSxJQUFJLE1BQU0sNkJBQTZCLElBQUksRUFBRTtBQUNyRCxZQUFJLENBQUMsTUFBTSxJQUFJLElBQUk7QUFDakIsZ0JBQU0sSUFBSSxNQUFNLGFBQWEsOEJBQThCLElBQUksSUFBSSxLQUFLLFFBQVEsR0FBRyxNQUFNLEVBQUUsS0FBSyxXQUFXLENBQUM7QUFDOUcsaUJBQVMsSUFBSSxJQUFJLE1BQU0sU0FBUyxNQUFNLElBQUksSUFBSSxHQUFHLDZCQUE2QixJQUFJLEVBQUU7QUFBQSxNQUN0RixDQUFDO0FBQUEsSUFDSDtBQUFBLEVBQ0Y7QUFDQSxTQUFPLGdCQUFnQixRQUFRLFFBQVE7QUFDekM7IiwibmFtZXMiOltdLCJmaWxlIjoiYXBwL3NyYy9jb3JlL2V4ZWN1dGlvbi9lbnZpcm9ubWVudHMvbWFuYWdlZC9ucG0tcmVnaXN0cnkubWpzIn0=
