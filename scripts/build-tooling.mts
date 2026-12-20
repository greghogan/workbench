import {
  bundledLanguageVariants,
  bundledStarterFiles,
} from "../app/src/core/configuration/bundled-language-layout.mts";
import { createHash } from "node:crypto";
import { isMainScript } from "./script-entry.mts";
import {
  nativeSources,
  bundledOnlySources,
  toolingAdditionalSources,
  toolingArtifact,
  toolingIgnores,
  type ToolingArtifact,
} from "../app/src/core/distribution/tooling-artifacts.mts";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, rmSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { build, transform, version as esbuildVersion } from "esbuild";
import { format, resolveConfig, version as prettierVersion } from "prettier";
import type { CoverageSourceMap } from "./node-coverage-reports.mjs";
import { readInlineSourceMap, sourceMatchesMap } from "./authored-source-map.mts";
import { parseArgs } from "node:util";
import {
  generatedBanner,
  generatedOutput,
  generatedSource,
  hasGeneratedBanner,
} from "../app/src/core/runtime/generated-file.ts";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";
import { authoredTooling } from "./authored-tooling.mts";
import { buildDiagramAssets } from "./build-diagram-assets.mts";
import { bundleLicenses } from "./bundle-licenses.mts";
import { guixBootstrapContract, guixBootstrapDockerfile, guixBootstrapProgram } from "./managed-files.mts";
import { toolingInputDigest, developmentToolingReceipt } from "./bundle-cache.mts";
import { isRecord } from "../app/src/core/runtime/values.mjs";
import { readBoundedFile, withStableFile } from "../app/src/core/runtime/file-reads.ts";
import { InvalidInput } from "../app/src/core/runtime/input-errors.ts";

export type ToolingOperation = "build" | "verify" | "prepare-development";

export function parseToolingOperation(args: string[]): ToolingOperation | "help" {
  const { values } = parseArgs({
    args,
    allowPositionals: false,
    strict: true,
    options: {
      check: { type: "boolean" },
      "maintainers-only": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.check && values["maintainers-only"]) throw new Error("--check and --maintainers-only cannot be combined");
  return values.help ? "help" : values.check ? "verify" : values["maintainers-only"] ? "prepare-development" : "build";
}

export function collectToolingArtifacts(root: string, scope: "all" | "development" = "all"): ToolingArtifact[] {
  const sources = new Set<string>();
  const skipped = new Set([
    "node_modules",
    "vendor",
    "target",
    "build",
    "dist",
    "coverage",
    ".venv",
    ".direnv",
    ".git",
  ]);
  const visit = (directory: string) => {
    if (!existsSync(join(root, directory))) return;
    for (const entry of readdirSync(join(root, directory), { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory() && !skipped.has(entry.name)) visit(path);
      else if (entry.isFile() && /\.[mc]ts$/.test(entry.name) && !/\.d\.[mc]ts$/.test(entry.name)) sources.add(path);
    }
  };
  visit("scripts");
  visit("app/src");
  visit(".githooks");
  if (scope === "all") for (const directory of ["examples", "bin"]) visit(directory);
  for (const path of toolingAdditionalSources) if (existsSync(join(root, path))) sources.add(path);

  return [...sources]
    .sort()
    .map(toolingArtifact)
    .filter((artifact) => scope === "all" || !artifact.tracked);
}

function developmentToolingIdentity(sourceInputs: string): string {
  return createHash("sha256")
    .update(JSON.stringify([process.version, process.platform, esbuildVersion, prettierVersion, sourceInputs]))
    .digest("hex");
}

function toolingOutputDigest(mode: number, contents: string | Buffer): string {
  const executable = process.platform === "win32" ? 0 : mode & 0o111;
  return createHash("sha256").update(String(executable)).update("\0").update(contents).digest("hex");
}

function emittedIdentity(path: string): string | undefined {
  try {
    return withStableFile(path, (descriptor, file) =>
      file.size > 16 * 1024 * 1024 ? undefined : toolingOutputDigest(file.mode, readFileSync(descriptor)),
    );
  } catch (error) {
    if (
      error instanceof InvalidInput ||
      ["ENOENT", "ENOTDIR", "ELOOP"].includes((error as NodeJS.ErrnoException).code ?? "")
    )
      return undefined;
    throw error;
  }
}

function reusableDevelopmentTooling(root: string, identity: string, outputs: string[]): boolean {
  try {
    const path = join(root, developmentToolingReceipt);
    const value: unknown = JSON.parse(readBoundedFile(path, 256 * 1024, "tooling receipt").toString("utf8"));
    return (
      isRecord(value) &&
      value.inputs === identity &&
      isRecord(value.outputs) &&
      outputs.length === Object.keys(value.outputs).length &&
      outputs.every((path) => {
        const expected = (value.outputs as Record<string, unknown>)[path];
        return typeof expected === "string" && expected === emittedIdentity(join(root, path));
      })
    );
  } catch {
    return false;
  }
}

/** Tracked helpers can embed edited source even if the prepared dependency graph is unchanged. */
export function checkGeneratedDevelopmentSources(root: string): void {
  const observed = new Map<string, string | undefined>();
  for (const artifact of collectToolingArtifacts(root)) {
    if (!artifact.tracked || artifact.category === "consumer" || artifact.emission === "none") continue;
    const output = join(root, artifact.output);
    const stale = () => new Error(`${artifact.output} is stale; run pnpm run tooling:build`);
    if (!existsSync(output)) throw stale();
    const map = readInlineSourceMap(readFileSync(output, "utf8"));
    // The checkout bootstrap has no inline map. Its emitted bytes are checked by tooling:build --check.
    if (artifact.source === "bin/checkout.cts") continue;
    if (!map) throw stale();
    for (const [index, source] of map.sources.entries()) {
      if (!source) continue;
      const path = resolve(dirname(output), map.sourceRoot ?? "", source);
      const inside = relative(root, path).replaceAll("\\", "/");
      if (
        inside === ".." ||
        inside.startsWith("../") ||
        isAbsolute(inside) ||
        inside.split("/").includes("node_modules")
      )
        continue;
      if (!sourceMatchesMap(path, map.sourcesContent?.[index], observed)) throw stale();
    }
  }
}

/** Keep copied reference helpers and installed packages executable with ordinary Node. */
export async function buildTooling({
  root: suppliedRoot,
  operation,
  signal,
}: {
  root: string;
  operation: ToolingOperation;
  signal?: AbortSignal;
}): Promise<void> {
  signal?.throwIfAborted();
  const root = realpathSync(suppliedRoot);
  const check = operation === "verify";
  const maintainersOnly = operation === "prepare-development";
  const retainedBundleInputs = new Set<string>();
  const artifacts = collectToolingArtifacts(root, maintainersOnly ? "development" : "all");
  const outputs = maintainersOnly
    ? artifacts.flatMap((artifact) => (artifact.emission === "none" ? [] : [artifact.output]))
    : [];
  const identity = maintainersOnly && outputs.length ? developmentToolingIdentity(toolingInputDigest(root)) : undefined;
  const ignorePath = join(root, ".gitignore");
  if (existsSync(ignorePath)) {
    const original = readFileSync(ignorePath, "utf8"),
      expected = toolingIgnores(original);
    if (operation !== "build" && original !== expected)
      throw new Error("Tooling ignore policy is stale; run pnpm run tooling:build");
    if (operation === "build" && original !== expected)
      writeAtomic(ignorePath, expected, statSync(ignorePath).mode & 0o777);
  }
  if (identity && reusableDevelopmentTooling(root, identity, outputs)) return;
  const cleanDeletedSources = (directory: string): void => {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && entry.name !== "node_modules") cleanDeletedSources(path);
      else if (entry.isFile()) {
        const source = generatedSource(path);
        if (!source || existsSync(source)) continue;
        const identity = relative(root, source).split("\\").join("/");
        if (maintainersOnly && toolingArtifact(identity).tracked) continue;
        if (!hasGeneratedBanner(readFileSync(path, "utf8").slice(0, 512), source)) continue;
        if (check) throw new Error(`${relative(root, path)} is obsolete; its TypeScript source was deleted`);
        rmSync(path);
      }
    }
  };
  cleanDeletedSources(join(root, "scripts"));
  cleanDeletedSources(join(root, "app/src"));
  const nativeLanguages = maintainersOnly
    ? []
    : ["c", "cpp"].filter((language) => existsSync(join(root, "examples/languages", language)));
  if (nativeLanguages.length) {
    for (const [source, target] of [
      ["scripts/cmake/WorkbenchCompiler.cmake", "cmake/WorkbenchCompiler.cmake"],
      ["scripts/cmake/WorkbenchOptimization.cmake", "cmake/WorkbenchOptimization.cmake"],
      ["scripts/native-cpu.h", "include/wb_cpu.h"],
      ["scripts/native-cpu-test.c", "tests/cpu_test.c"],
    ]) {
      if (!source || !target) throw new Error("Invalid native reference asset");
      const contents = readFileSync(join(root, source));
      const mode = statSync(join(root, source)).mode & 0o777;
      for (const language of nativeLanguages) {
        const path = join(root, "examples/languages", language, target);
        if (check) {
          if (!existsSync(path) || !readFileSync(path).equals(contents))
            throw new Error(`${path} is stale; run pnpm run tooling:build`);
        } else {
          writeAtomic(path, contents, mode);
        }
      }
    }
  }
  const languages = join(root, "languages");
  const index = join(languages, "index.toml");
  for (const { directory } of !maintainersOnly && existsSync(index) ? bundledLanguageVariants(root) : []) {
    for (const { reference, asset } of bundledStarterFiles(root, directory)) {
      const source = join(root, reference);
      // Read each starter from its validated descriptor, including files shipped without a copy.
      const contents = readBoundedFile(source, 16 * 1024 * 1024, "starter file");
      if (!asset) continue;
      const target = join(root, asset);
      if (check) {
        if (!readBoundedFile(target, 16 * 1024 * 1024, "starter asset").equals(contents))
          throw new Error(`${relative(root, target)} is stale; run pnpm run tooling:build`);
      } else writeAtomic(target, contents);
    }
  }
  if (!maintainersOnly && existsSync(join(root, "app/src/server/browser/client.ts"))) {
    const diagrams = await buildDiagramAssets(root, check);
    const browser = await build({
      entryPoints: [join(root, "app/src/server/browser/client.ts")],
      bundle: true,
      platform: "browser",
      target: "es2022",
      format: "iife",
      minify: true,
      metafile: true,
      sourcemap: "external",
      outfile: join(root, "app/src/server/browser/client.js"),
      write: false,
    });
    if (
      Object.keys(browser.metafile.inputs).some((path) =>
        /node_modules\/preact(?:\/|-render-to-string\/)/.test(path.replaceAll("\\", "/")),
      )
    )
      throw new Error("Server rendering dependencies must not enter the browser bundle");
    const browserCode = browser.outputFiles.find(({ path }) => path.endsWith("client.js"))?.text;
    if (!browserCode) throw new Error("browser compilation produced no output");
    const browserMap = browser.outputFiles.find(({ path }) => path.endsWith("client.js.map"));
    if (!browserMap) throw new Error("Browser compilation produced no coverage map");
    if (!check) {
      const coverageMap = {
        sha256: createHash("sha256").update(browserCode).digest("hex"),
        map: JSON.parse(browserMap.text) as unknown,
      };
      mkdirSync(join(root, "bundle"), { recursive: true });
      writeAtomic(join(root, "bundle/browser-coverage-map.json"), JSON.stringify(coverageMap) + "\n");
    }
    const css = await build({
      entryPoints: [join(root, "app/src/server/browser/style.css")],
      bundle: true,
      minify: true,
      target: "es2022",
      write: false,
    });
    const stylesheet = css.outputFiles[0]?.text;
    if (!stylesheet) throw new Error("Stylesheet compilation produced no output");
    const manifestPath = join(root, "app/src/server/browser/asset-manifest.ts");
    const manifest = {
      style: { path: "/assets/style.css", digest: createHash("sha256").update(stylesheet).digest("hex") },
      client: { path: "/assets/client.js", digest: createHash("sha256").update(browserCode).digest("hex") },
      ...(diagrams ? { diagrams } : {}),
    };
    const manifestSource = await format(
      `// Generated by build-tooling.\nexport const assetManifest = ${JSON.stringify(manifest)} as const;\nexport const assetURL = (kind: keyof typeof assetManifest): string => assetManifest[kind].path + "?v=" + assetManifest[kind].digest;\n`,
      { parser: "typescript", ...(await resolveConfig(manifestPath)) },
    );
    if (check) {
      if (!existsSync(manifestPath) || readFileSync(manifestPath, "utf8") !== manifestSource)
        throw new Error("asset manifest is stale; run pnpm run tooling:build");
    } else writeAtomic(manifestPath, manifestSource);
    const assetPath = join(root, "app/src/server/browser/assets.ts");
    const asset = await format(
      `// Generated from client.ts and style.css by build-tooling; edit those sources.\nexport const browserScript = ${JSON.stringify(browserCode)};\nexport const stylesheet = ${JSON.stringify(stylesheet)};\n`,
      { parser: "typescript", ...(await resolveConfig(assetPath)) },
    );
    if (check) {
      if (!existsSync(assetPath) || readFileSync(assetPath, "utf8") !== asset)
        throw new Error("browser assets are stale; run pnpm run tooling:build");
    } else writeAtomic(assetPath, asset);
  }
  const emit = async (policy: ToolingArtifact): Promise<void> => {
    signal?.throwIfAborted();
    if (nativeSources.has(policy.source) || bundledOnlySources.has(policy.source)) {
      const obsolete = generatedOutput(policy.source);
      if (obsolete && existsSync(join(root, obsolete))) {
        if (check) throw new Error(`${obsolete} is obsolete; run pnpm run tooling:build`);
        const contents = readFileSync(join(root, obsolete), "utf8");
        if (!hasGeneratedBanner(contents.slice(0, 512), policy.source))
          throw new Error(`Preserving unrecognized JavaScript: ${obsolete}`);
        rmSync(join(root, obsolete));
      }
    }
    if (
      policy.emission === "none" ||
      (check && !policy.tracked && !policy.shipped) ||
      (maintainersOnly && policy.tracked)
    )
      return;
    const source = join(root, policy.source);
    const reference = relative(root, source).split("\\").join("/").startsWith("examples/");
    const commonjs = source.endsWith(".cts");
    const destination = join(root, policy.output);
    const banner = generatedBanner(policy.source);
    let code: string;
    if (policy.emission === "bundle") {
      const bundlePackages = policy.selfContained;
      const result = await build({
        absWorkingDir: root,
        entryPoints: [source],
        outfile: destination,
        bundle: true,
        packages: bundlePackages ? "bundle" : "external",
        platform: "node",
        target: commonjs ? "node18" : "es2022",
        format: commonjs ? "cjs" : "esm",
        // Physical dependency-store labels must not enter portable generated files.
        minify: bundlePackages,
        // XML character tables contain significant newlines and tabs. Keep them escaped in generated strings.
        supported: { "template-literal": false },
        // The self-contained checkout entry runs before dependencies or coverage exist. Its
        // generated copy must not replicate the SDK installer's entire source graph in Git.
        sourcemap: policy.source === "bin/checkout.cts" ? false : "inline",
        sourcesContent: true,
        banner: {
          js: [
            banner,
            ...(bundlePackages && !commonjs
              ? [
                  'import { createRequire as __workbenchCreateRequire } from "node:module";',
                  "const require = __workbenchCreateRequire(import.meta.url);",
                ]
              : []),
          ].join("\n"),
        },
        write: false,
        metafile: true,
        plugins: [authoredTooling()],
      });
      if (policy.tracked || policy.shipped)
        for (const path of Object.keys(result.metafile.inputs)) retainedBundleInputs.add(path);
      const output = result.outputFiles[0];
      if (!output) throw new Error(`${source}: fixture compilation produced no output`);
      code = output.text;
    } else {
      const guixBootstrap = policy.source === "scripts/managed-builder.mts";
      const result = await transform(readFileSync(source, "utf8"), {
        loader: "ts",
        target: "es2022",
        format: commonjs ? "cjs" : "esm",
        sourcefile: basename(source),
        ...(guixBootstrap
          ? {
              define: {
                __workbenchGuixBootstrapContract: JSON.stringify(
                  guixBootstrapContract(
                    readFileSync(join(root, guixBootstrapDockerfile)),
                    readFileSync(join(root, guixBootstrapProgram)),
                  ),
                ),
              },
            }
          : {}),
        // Formatting reference JavaScript would invalidate the original emission map.
        sourcemap: reference ? false : "inline",
        sourcesContent: true,
        banner,
      });
      code = result.code;
    }
    if (reference) code = await format(code, { ...(await resolveConfig(destination)), filepath: destination });
    if (/[\t ]+$/m.test(code))
      throw new Error(
        `${relative(root, destination)}: generated JavaScript contains trailing whitespace; construct significant padding separately from newline escapes`,
      );
    // A portable generated-file identity distinguishes identical helpers even after copying or renaming them.
    code = code.replace(
      /^(\/\/# sourceMappingURL=data:application\/json(?:;charset=utf-8)?;base64,)([\w+/=]+)$/m,
      (_, prefix: string, encoded: string) => {
        const map = JSON.parse(Buffer.from(encoded, "base64").toString("utf8")) as CoverageSourceMap;
        map.file = relative(root, destination).split("\\").join("/");
        map.sources = map.sources.map((source) => {
          const path = (source ?? "").replaceAll("\\", "/");
          const dependency = path.lastIndexOf("/node_modules/");
          return dependency < 0
            ? path
            : relative(dirname(destination), join(root, path.slice(dependency + 1)))
                .split("\\")
                .join("/");
        });
        if (policy.source === ".githooks/push-destination.mts" && map.sourcesContent)
          map.sourcesContent = map.sourcesContent.map((source, index) =>
            map.sources[index]?.split("/").includes("node_modules") ? null : source,
          );
        return prefix + Buffer.from(JSON.stringify(map)).toString("base64");
      },
    );
    // Verification needs the shipped dependency graph for notices, even for disposable outputs.
    if (check && !policy.tracked) return;
    if (check) {
      if (!existsSync(destination) || readFileSync(destination, "utf8") !== code)
        throw new Error(`${relative(root, destination)} is stale; run pnpm run tooling:build`);
      if (process.platform !== "win32" && (statSync(source).mode & 0o111) !== (statSync(destination).mode & 0o111))
        throw new Error(`${relative(root, destination)} has stale executable permissions; run pnpm run tooling:build`);
    } else {
      const mode = statSync(source).mode & 0o777;
      const expected = toolingOutputDigest(mode, code);
      if (emittedIdentity(destination) !== expected) writeAtomic(destination, code, mode);
    }
  };
  for (const artifact of artifacts.filter((item) => item.emission !== "bundle")) await emit(artifact);
  for (const artifact of artifacts.filter((item) => item.emission === "bundle")) await emit(artifact);
  signal?.throwIfAborted();
  if (identity && identity === developmentToolingIdentity(toolingInputDigest(root))) {
    const observed = Object.fromEntries(outputs.map((path) => [path, emittedIdentity(join(root, path))]));
    if (Object.values(observed).every((value) => value !== undefined))
      writeAtomic(
        join(root, developmentToolingReceipt),
        JSON.stringify({ inputs: identity, outputs: observed }) + "\n",
        0o600,
      );
  }
  if (!maintainersOnly) {
    const inputs = [...retainedBundleInputs].filter((path) => path.split(/[\\/]/).includes("node_modules"));
    const notices = inputs.length ? bundleLicenses(root, inputs) : "";
    const path = join(root, "scripts/licenses/BOOTSTRAP_NOTICES.txt");
    if (check) {
      if (notices ? !existsSync(path) || readFileSync(path, "utf8") !== notices : existsSync(path))
        throw new Error("Bootstrap license notices are stale; run pnpm run tooling:build");
    } else if (notices) writeAtomic(path, notices);
    else if (existsSync(path)) rmSync(path);
  }
}

if (isMainScript(import.meta.url)) {
  const operation = parseToolingOperation(process.argv.slice(2));
  if (operation === "help") console.log("Usage: node scripts/build-tooling.mts [--check | --maintainers-only]");
  else await buildTooling({ root: resolve(import.meta.dirname, ".."), operation });
}
