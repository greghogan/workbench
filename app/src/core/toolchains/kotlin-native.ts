import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readlinkSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { readBoundedFile } from "../runtime/file-reads.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { record, records, string } from "../runtime/values.mjs";
import { mapWork } from "../execution/checks/work-admission.mjs";
import { installAsset, type ToolAsset } from "./tool-downloads.js";
import { kotlinNativeLock } from "./jvm-build-system.js";
import { userDirectory } from "../storage/storage.js";

const kotlinSigner = "6F538074CCEBF35F28AF9B066A0975F8B1127B83";

function digest(value: unknown): string {
  const hash = string(value, "Kotlin/Native archive needs a SHA-256 digest");
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid Kotlin/Native archive digest");
  return hash;
}

function kotlinNativeSelection(project: string) {
  const lock = join(project, kotlinNativeLock);
  if (!existsSync(lock)) return undefined;
  const contents = readBoundedFile(lock, 64 * 1024, "Kotlin/Native toolchain lock");
  const manifest = record(JSON.parse(contents.toString("utf8")), "Invalid Kotlin/Native toolchain lock");
  if (manifest.schema_version !== 1) throw new Error("Unsupported Kotlin/Native toolchain lock version");
  const versions = record(manifest.hosts, "Kotlin/Native toolchain lock requires supported hosts");
  const platform =
    process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : process.platform;
  const host = `${platform}-${process.arch}`;
  if (!Object.hasOwn(versions, host)) return undefined;
  const assets = records(versions[host], "Invalid Kotlin/Native toolchain assets").map((asset) => ({
    asset,
    name: string(asset.name, "Kotlin/Native archive requires a name"),
  }));
  const names = assets.map(({ name }) => name);
  if (
    !names.includes("compiler") ||
    new Set(names).size !== names.length ||
    names.some((name) => !/^[A-Za-z0-9][A-Za-z0-9._-]+$/.test(name))
  )
    throw new Error("Kotlin/Native toolchain lock requires one compiler and uniquely named dependencies");

  const identity = createHash("sha256")
    .update(JSON.stringify([manifest.schema_version, manifest.version, host, assets]))
    .digest("hex");
  const installation = join(userDirectory("cache"), "toolchains", "kotlin-native", host, identity);
  return { assets, names, host, identity, installation };
}

export function scopedKotlinNative(project: string): string | undefined {
  const selected = kotlinNativeSelection(project);
  if (!selected) return undefined;
  assertKotlinNativeReceipt(selected.installation, selected.identity);
  return selected.installation;
}

function assertKotlinNativeReceipt(installation: string, identity: string): void {
  const receipt = join(installation, ".prepared");
  if (
    !existsSync(receipt) ||
    readBoundedFile(receipt, 65, "Kotlin/Native preparation receipt").toString("utf8") !== identity + "\n"
  )
    throw new Error(
      "Kotlin/Native preparation does not match the selected toolchain. Run workbench prepare for this Gradle root.",
    );
}

export async function kotlinNativeToolchain(
  project: string,
  build: string,
  distribution: string,
  acquire: boolean,
  signal: AbortSignal,
) {
  const selection = kotlinNativeSelection(project);
  if (!selection) return undefined;
  const { assets, names, host, identity, installation } = selection;
  const selected = process.env.WORKBENCH_CHECK_KONAN ?? installation;
  const compiler = join(selected, "compiler");
  const data = join(build, "konan", identity);
  const dependencies = join(data, "dependencies");
  if (acquire) {
    const keys = readBoundedFile(
      join(distribution, "scripts/keys/kotlin-native.asc"),
      128 * 1024,
      "Kotlin/Native signer",
    ).toString("utf8");
    await mapWork(assets, { capacity: 2, signal }, async ({ asset, name }) => {
      const url = new URL(string(asset.url, "Kotlin/Native archive requires a URL"));
      const format = url.pathname.endsWith(".tar.gz") ? "tar" : url.pathname.endsWith(".zip") ? "zip" : undefined;
      if (!format || url.protocol !== "https:" || url.username || url.password || url.hash || url.search)
        throw new Error("Kotlin/Native toolchain lock requires an HTTPS TAR or ZIP archive");
      const entries = asset.archive_entries;
      if (entries !== undefined && (typeof entries !== "number" || !Number.isSafeInteger(entries) || entries < 1))
        throw new Error("Invalid Kotlin/Native archive entry limit");
      const source: ToolAsset = {
        url: url.href,
        sha256: digest(asset.sha256),
        signature: { url: url.href + ".asc", sha256: digest(asset.signature_sha256), keys, signers: [kotlinSigner] },
        format,
        strip: 1,
        bin: name === "compiler" ? "bin" : ".",
        ...(entries === undefined ? {} : { archiveLimits: { entries } }),
      };
      await installAsset(join(installation, name), source, signal);
    });
    writeAtomic(join(installation, ".prepared"), identity + "\n");
  } else assertKotlinNativeReceipt(selected, identity);
  const installed = names.filter((name) => name !== "compiler");
  mkdirSync(dependencies, { recursive: true });
  for (const name of installed) {
    const path = join(dependencies, name);
    const target = join(selected, name);
    try {
      symlinkSync(target, path, "junction");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || readlinkSync(path) !== target) throw error;
    }
  }
  // Kotlin stores its lock and inventory beside the dependency links in the writable build directory.
  writeAtomic(join(dependencies, ".extracted"), installed.join("\n") + "\n");
  return { compiler, data, host };
}
