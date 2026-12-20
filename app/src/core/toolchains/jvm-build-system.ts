import { lstatSync } from "node:fs";
import { join } from "node:path";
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

export const kotlinGradleInputs = [
  "settings.gradle",
  "settings.gradle.kts",
  "build.gradle",
  "build.gradle.kts",
  "gradle.properties",
  "gradle/verification-metadata.xml",
  kotlinNativeLock,
  "gradle/libs.versions.toml",
  "gradle/wrapper/gradle-wrapper.properties",
  "gradle.lockfile",
  "kotlin-js-store/yarn.lock",
];
