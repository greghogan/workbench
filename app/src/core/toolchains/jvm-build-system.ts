import { readBoundedFile } from "../runtime/file-reads.js";
import { lstatSync, readdirSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import type { LanguageRoot } from "../projects/project-model.js";
import { parse } from "smol-toml";
import { isRecord } from "../runtime/values.mjs";

export type JvmBuildSystem = "maven" | "gradle";
export const kotlinNativeLock = "gradle/kotlin-native-toolchain.json";
const gradleFiles = ["settings.gradle.kts", "settings.gradle", "build.gradle.kts", "build.gradle"];

export function usesMaven(entry: Pick<LanguageRoot, "language" | "build_system">): boolean {
  return entry.language === "java" || (entry.language === "kotlin" && entry.build_system === "maven");
}

/** Build files are discovery evidence. The selection in the project registry drives execution. */
export function kotlinBuildSystems(directory: string): JvmBuildSystem[] {
  const regular = (name: string) => lstatSync(join(directory, name), { throwIfNoEntry: false })?.isFile();
  return [...(regular("pom.xml") ? ["maven" as const] : []), ...(gradleFiles.some(regular) ? ["gradle" as const] : [])];
}

const discoveryLimit = 1024 * 1024;
const kotlinPlugin = (id: string) => /^org\.jetbrains\.kotlin\.[\w.-]+$/.test(id);

function gradleDiscoveryText(path: string): string | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > discoveryLimit) return undefined;
  return readBoundedFile(path, discoveryLimit, "Gradle discovery input").toString("utf8");
}

function kotlinCatalogAliases(directory: string): ReadonlySet<string> {
  const file = gradleDiscoveryText(join(directory, "gradle/libs.versions.toml"));
  if (!file) return new Set();
  try {
    const { plugins } = parse(file);
    if (!isRecord(plugins)) return new Set();
    const aliases = new Map<string, boolean>();
    for (const [name, definition] of Object.entries(plugins)) {
      const alias = name.replace(/[-_.]+/g, ".");
      const id =
        typeof definition === "string" ? definition.split(":")[0] : isRecord(definition) ? definition.id : undefined;
      aliases.set(alias, !aliases.has(alias) && typeof id === "string" && kotlinPlugin(id));
    }
    return new Set([...aliases].filter(([, matches]) => matches).map(([alias]) => alias));
  } catch {
    // A dynamic or invalid catalog cannot resolve an alias during discovery.
    return new Set();
  }
}

function declaresKotlinGradlePlugin(script: string, aliases: () => ReadonlySet<string>): boolean {
  // Keep strings as single tokens and skip comments. Only the top-level plugins
  // block or a direct legacy apply statement supplies discovery evidence.
  const tokens = [
    ...script.matchAll(
      /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|\$\/[\s\S]*?(?:\/\$|$)|\/(?:\\.|[^/\\\r\n])+\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[\w]+|[^\s]/g,
    ),
  ]
    .map(([token]) => token)
    .filter((token) => !token.startsWith("//") && !token.startsWith("/*"));
  const literal = (token: string | undefined) =>
    token && /^(?:"[^"\\]*"|'[^'\\]*')$/.test(token) ? token.slice(1, -1) : "";
  let depth = 0;
  let plugins = false;
  for (const [index, token] of tokens.entries()) {
    if (token === "{") {
      if (!depth) plugins = tokens[index - 1] === "plugins" && tokens[index - 2] !== ".";
      depth++;
    } else if (token === "}") depth--;
    else if (!depth && token === "apply" && tokens[index + 1] === "plugin" && tokens[index + 2] === ":") {
      if (kotlinPlugin(literal(tokens[index + 3]))) return true;
    } else if (depth === 1 && plugins && tokens[index - 1] !== ".") {
      const argument = tokens[index + 1] === "(" ? index + 2 : index + 1;
      const value = literal(tokens[argument]);
      if (token === "id" && kotlinPlugin(value)) return true;
      if (token === "kotlin" && /^(?:jvm|multiplatform|android|js)$/.test(value)) return true;
      if (
        token === "alias" &&
        tokens[argument] === "libs" &&
        tokens[argument + 1] === "." &&
        tokens[argument + 2] === "plugins"
      ) {
        const end = tokens.indexOf(")", argument + 3);
        if (end > argument && aliases().has(tokens.slice(argument + 4, end).join(""))) return true;
      }
    }
  }
  return false;
}

/** Detect a declared Kotlin Gradle plugin without evaluating the build. */
export function kotlinGradleEvidence(directory: string): string | undefined {
  let aliases: ReadonlySet<string> | undefined;
  for (const name of gradleFiles) {
    const script = gradleDiscoveryText(join(directory, name));
    if (
      script &&
      declaresKotlinGradlePlugin(script, () => {
        aliases ??= kotlinCatalogAliases(directory);
        return aliases;
      })
    )
      return name + " declares a Kotlin Gradle plugin";
  }
  return undefined;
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
        /(?:^|\/)(?:yarn\.lock|package\.json|checksums\.sha256|origins\.json|sdk\.json)$/.test(name)
      ) {
        inputs.push(name);
      }
    }
  };
  visit("", false);
  return inputs.sort();
}
