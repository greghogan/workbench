import { lstatSync, readdirSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import type { LanguageRoot } from "../projects/project-model.js";

export type JvmBuildSystem = "maven" | "gradle";
export const kotlinNativeLock = "gradle/kotlin-native-toolchain.json";

export function usesMaven(entry: Pick<LanguageRoot, "language" | "build_system">): boolean {
  return entry.language === "java" || (entry.language === "kotlin" && entry.build_system === "maven");
}

/** Build files are discovery evidence. The selection in the project registry drives execution. */
export function kotlinBuildSystems(directory: string): JvmBuildSystem[] {
  const regular = (name: string) => lstatSync(join(directory, name), { throwIfNoEntry: false })?.isFile();
  return [
    ...(regular("pom.xml") ? ["maven" as const] : []),
    ...(["settings.gradle.kts", "settings.gradle", "build.gradle.kts", "build.gradle"].some(regular)
      ? ["gradle" as const]
      : []),
  ];
}

const gradleOutputs = new Set([".git", ".gradle", ".kotlin", "build", "dist", "coverage", "node_modules"]);

export function isGradleProjectInput(name: string): boolean {
  return !gradleOutputs.has(name);
}

/** Shared by the target inventory and build directory identity. */
export function kotlinGradleInputs(directory: string, outputs: readonly string[] = []): string[] {
  const inputs: string[] = [];
  const generated = new Set(outputs.map((path) => resolve(path)));
  const visit = (relative: string, isBuildLogic: boolean) => {
    for (const entry of readdirSync(join(directory, relative), { withFileTypes: true })) {
      if (!isGradleProjectInput(entry.name)) continue;
      const name = posix.join(relative, entry.name);
      if (generated.has(resolve(directory, name))) continue;
      const buildLogic = isBuildLogic || ["buildSrc", "build-logic", "gradle"].includes(entry.name);
      if (entry.isDirectory()) {
        if (buildLogic || entry.name !== "src") visit(name, buildLogic);
      } else if (
        buildLogic ||
        /(?:\.gradle(?:\.kts)?|\.properties|\.toml|\.lockfile)$/.test(name) ||
        /(?:^|\/)(?:yarn\.lock|package\.json|checksums\.sha256|origins\.json)$/.test(name)
      ) {
        inputs.push(name);
      }
    }
  };
  visit("", false);
  return inputs.sort();
}
