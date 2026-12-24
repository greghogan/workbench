import { existsSync } from "node:fs";
import { join } from "node:path";
import { required } from "../runtime/invariants.js";
import { readText } from "../runtime/files.js";

export function declaredPackageManager(directory: string): unknown {
  const path = join(directory, "package.json");
  if (!existsSync(path)) return;
  const metadata: unknown = JSON.parse(readText(path));
  return metadata && typeof metadata === "object" && "packageManager" in metadata ? metadata.packageManager : undefined;
}

export function packageManagerPin(directory: string): { name: string; version: string } {
  const path = join(directory, "package.json");
  const manager = declaredPackageManager(directory);
  const match = typeof manager === "string" ? /^(npm|pnpm|yarn)@(\d+\.\d+\.\d+)$/.exec(manager) : null;
  if (!match) throw new Error(`${path}: packageManager must pin npm, pnpm, or yarn to an exact version`);
  return { name: required(match[1], "package-manager name"), version: required(match[2], "package-manager version") };
}
