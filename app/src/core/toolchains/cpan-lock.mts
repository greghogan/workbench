import { join } from "node:path";
import { readBoundedFile } from "../runtime/file-reads.js";
import { record, stringRecord, strings } from "../runtime/values.mjs";

export const cpanLockFile = "cpan-archives.json";
export const cpanInputFiles = ["cpanfile", "cpanfile.snapshot", cpanLockFile] as const;
const archivePath = /^([A-Z])\/([A-Z][A-Z0-9])\/([A-Z][A-Z0-9]+)\/([A-Za-z0-9][A-Za-z0-9_.+-]*(?:\.tar\.gz|\.tgz))$/;

export function cpanFile(directory: string, name: (typeof cpanInputFiles)[number]): string {
  return readBoundedFile(join(directory, name), 8 * 1024 ** 2, name).toString("utf8");
}

export function readCpanInputs(directory: string) {
  return {
    cpanfile: cpanFile(directory, "cpanfile"),
    "cpanfile.snapshot": cpanFile(directory, "cpanfile.snapshot"),
    [cpanLockFile]: cpanFile(directory, cpanLockFile),
  };
}

export function readCpanLock(directory: string) {
  return parseCpanLock({
    [cpanLockFile]: cpanFile(directory, cpanLockFile),
    "cpanfile.snapshot": cpanFile(directory, "cpanfile.snapshot"),
  });
}

export function parseCpanLock(
  inputs: Pick<ReturnType<typeof readCpanInputs>, typeof cpanLockFile | "cpanfile.snapshot">,
) {
  const raw = record(JSON.parse(inputs[cpanLockFile]), "Invalid CPAN archive lock");
  if (raw.schema_version !== 1) throw new Error("Unknown CPAN archive lock version");
  const bootstrap = strings(raw.bootstrap, "CPAN archive lock needs an ordered installer bootstrap");
  if (
    !/^Carton-v?[\d.]+\.tar\.gz$/.test(bootstrap.at(-1)?.split("/").at(-1) ?? "") ||
    new Set(bootstrap).size !== bootstrap.length
  )
    throw new Error("CPAN bootstrap must list distinct Carton dependencies and end with Carton");
  const snapshot = inputs["cpanfile.snapshot"];
  if (!/^# carton snapshot format: version 1\.0\r?\nDISTRIBUTIONS\r?$/m.test(snapshot))
    throw new Error("Expected a Carton 1.0 snapshot");
  const packages = Array.from(snapshot.matchAll(/^ {4}pathname: (\S+)\r?$/gm), ([, path]) => path ?? "");
  if (!packages.length || packages.length !== new Set(packages).size)
    throw new Error("CPAN snapshot requires distinct locked archives");
  const hashes = stringRecord(raw.archives, "Invalid CPAN archive digests");
  const archives = new Map(
    [...new Set([...bootstrap, ...packages])].map((path) => {
      const parts = archivePath.exec(path);
      const sha256 = Object.hasOwn(hashes, path) ? hashes[path] : undefined;
      if (!parts || parts[1] !== parts[3]?.slice(0, 1) || parts[2] !== parts[3]?.slice(0, 2))
        throw new Error(`Invalid CPAN distribution path: ${path}`);
      if (!sha256 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`Missing CPAN archive checksum: ${path}`);
      return [path, { url: `https://cpan.metacpan.org/authors/id/${path}`, sha256 }];
    }),
  );
  if (archives.size !== Object.keys(hashes).length)
    throw new Error("CPAN archive lock contains entries outside its snapshot and bootstrap");
  return { bootstrap, archives };
}
