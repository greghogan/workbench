import { workbenchReleaseRepository } from "./tool-pin.js";
import { join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { parse as parseYaml } from "yaml";
import { BoundedState } from "../storage/bounded-state.js";
import { withCacheLock } from "../storage/cache-lock.js";
import { userDirectory } from "../storage/storage.js";
import { isRecord } from "../runtime/values.mjs";
import { compareVersions, stableVersion } from "./release-versions.mts";
import { metadataBytes } from "./acquisition/metadata-http.mts";

export interface PinRelease {
  version: string;
  url: string;
  checkedAt: string;
}

export type PinUpstream =
  | { status: "current" | "stale"; release: PinRelease }
  | { status: "unsupported" | "no-releases" }
  | { status: "unavailable"; rateLimited?: true };

interface Lookup {
  attempted: number;
  release?: PinRelease | undefined;
  rateLimited?: true | undefined;
  emptyAt?: number | undefined;
}
interface MetadataReader {
  (url: string): Promise<unknown>;
  (url: string, format: "text"): Promise<string>;
}
type Source = (read: MetadataReader) => Promise<{ versions: readonly unknown[]; url: string }>;

const releases =
  (repository: string, prefix = "v"): Source =>
  async (read) => {
    const response = await read(`https://api.github.com/repos/${repository}/releases/latest`);
    const tag =
      isRecord(response) &&
      response.draft === false &&
      response.prerelease === false &&
      typeof response.tag_name === "string" &&
      response.tag_name.startsWith(prefix)
        ? response.tag_name
        : "";
    return {
      versions: [tag.slice(prefix.length)],
      url: `https://github.com/${repository}/releases${tag ? "/tag/" + encodeURIComponent(tag) : ""}`,
    };
  };
const property = (value: unknown, key: string): unknown => (isRecord(value) ? value[key] : undefined);
const properties = (value: unknown, key: string): unknown[] =>
  Array.isArray(value) ? value.map((entry) => property(entry, key)) : [];

const sources: ReadonlyMap<string, Source> = new Map([
  [
    "zig",
    async (read) => {
      const index = await read("https://ziglang.org/download/index.json");
      if (!isRecord(index)) throw new Error("Invalid Zig download index");
      return {
        versions: Object.keys(index).filter((key) => /^\d+\.\d+\.\d+$/.test(key)),
        url: "https://ziglang.org/download/",
      };
    },
  ],
  [
    "perl",
    async (read) => {
      const url = "https://www.cpan.org/src/";
      const versions = [...(await read(url, "text")).matchAll(/\bperl-(5\.(\d+)\.\d+)\.tar\.gz\b/g)]
        .filter((match) => Number(match[2]) % 2 === 0)
        .map((match) => match[1]);
      return { versions, url };
    },
  ],
  [
    "node",
    async (read) => ({
      versions: properties(await read("https://nodejs.org/dist/index.json"), "version"),
      url: "https://nodejs.org/en/about/previous-releases",
    }),
  ],
  [
    "go",
    async (read) => ({
      versions: properties(await read("https://go.dev/dl/?mode=json"), "version").map((version) =>
        typeof version === "string" ? version.replace(/^go/, "") : undefined,
      ),
      url: "https://go.dev/dl/",
    }),
  ],
  [
    "rust",
    async (read) => {
      const value = parseToml(await read("https://static.rust-lang.org/dist/channel-rust-stable.toml", "text"));
      const version = property(property(property(value, "pkg"), "rust"), "version");
      return {
        versions: [typeof version === "string" ? version.split(" ")[0] : undefined],
        url: "https://www.rust-lang.org/releases/",
      };
    },
  ],
  [
    "rustup-init",
    async (read) => ({
      versions: [
        property(parseToml(await read("https://static.rust-lang.org/rustup/release-stable.toml", "text")), "version"),
      ],
      url: "https://github.com/rust-lang/rustup/releases",
    }),
  ],
  [
    "python",
    async (read) => {
      const value = await read("https://www.python.org/api/v2/downloads/release/?is_published=true");
      const published = Array.isArray(value) ? value.filter((entry) => property(entry, "pre_release") === false) : [];
      return {
        versions: properties(published, "name").map((name) =>
          typeof name === "string" ? name.replace(/^Python /, "") : undefined,
        ),
        url: "https://www.python.org/downloads/",
      };
    },
  ],
  [
    "ruby",
    async (read) => ({
      versions: properties(
        parseYaml(
          await read("https://raw.githubusercontent.com/ruby/www.ruby-lang.org/master/_data/releases.yml", "text"),
        ) as unknown,
        "version",
      ),
      url: "https://www.ruby-lang.org/en/downloads/releases/",
    }),
  ],
  [
    "php",
    async (read) => {
      const value = await read("https://www.php.net/releases/index.php?json");
      return {
        versions: properties(isRecord(value) ? Object.values(value) : [], "version"),
        url: "https://www.php.net/releases/",
      };
    },
  ],
  [
    "java",
    async (read) => {
      const feature = property(
        await read("https://api.adoptium.net/v3/info/available_releases"),
        "most_recent_feature_release",
      );
      if (typeof feature !== "number" || !Number.isSafeInteger(feature) || feature < 8 || feature > 999)
        throw new Error("Invalid Temurin feature version");
      return releases(`adoptium/temurin${String(feature)}-binaries`, "jdk-")(read);
    },
  ],
  [
    "gcc",
    async (read) => {
      const url = "https://gcc.gnu.org/pub/gcc/releases/";
      const html = await read(url, "text");
      return { versions: [...html.matchAll(/href="gcc-(\d+(?:\.\d+)+)\//g)].map((match) => match[1]), url };
    },
  ],
  [
    "chromium-headless-shell",
    async (read) => {
      const url = "https://googlechromelabs.github.io/chrome-for-testing/";
      const value = await read(url + "last-known-good-versions.json");
      return { versions: [property(property(property(value, "channels"), "Stable"), "version")], url };
    },
  ],
  [
    "pnpm",
    async (read) => ({
      versions: [property(await read("https://registry.npmjs.org/pnpm/latest"), "version")],
      url: "https://github.com/pnpm/pnpm/releases",
    }),
  ],
  [
    "bundler",
    async (read) => ({
      versions: [property(await read("https://rubygems.org/api/v1/gems/bundler.json"), "version")],
      url: "https://rubygems.org/gems/bundler/versions",
    }),
  ],
  ["rakudo", releases("rakudo/rakudo", "")],
  ["cabal", releases("haskell/cabal", "cabal-install-v")],
  ["ormolu", releases("tweag/ormolu", "")],
  ["hlint", releases("ndmitchell/hlint")],
  ["opam", releases("ocaml/opam", "")],
  ["elixir", releases("elixir-lang/elixir", "v")],
  ["erlang", releases("erlang/otp", "OTP-")],
  ["cmake", releases("Kitware/CMake")],
  ["ninja", releases("ninja-build/ninja")],
  ["uv", releases("astral-sh/uv", "")],
  ["shfmt", releases("mvdan/sh")],
  ["shellcheck", releases("koalaman/shellcheck")],
  ["actionlint", releases("rhysd/actionlint")],
  ["cargo-nextest", releases("nextest-rs/nextest", "cargo-nextest-")],
  ["cargo-llvm-cov", releases("taiki-e/cargo-llvm-cov")],
  ["maven", releases("apache/maven", "maven-")],
  ["composer", releases("composer/composer", "")],
  ["xdebug", releases("xdebug/xdebug", "")],
  ["llvm", releases("llvm/llvm-project", "llvmorg-")],
  ["clang", releases("llvm/llvm-project", "llvmorg-")],
]);

const workbenchSourcePrefix = "workbench@";
export const workbenchUpstreamKey = (repository: string) => workbenchSourcePrefix + repository;

class MissingReleaseMetadata extends Error {}

function upstreamSource(key: string): Source | undefined {
  if (!key.startsWith(workbenchSourcePrefix)) return sources.get(key);
  const url = key.slice(workbenchSourcePrefix.length);
  const repository = workbenchReleaseRepository(url);
  if (repository?.kind === "github")
    return async (read) => {
      try {
        return await releases(repository.path)(read);
      } catch (error) {
        if (!(error instanceof MissingReleaseMetadata)) throw error;
        const visible = await read(`${repository.api}/releases?per_page=1`);
        if (Array.isArray(visible) && !visible.length) return { versions: [], url: `${url}/releases` };
        throw error;
      }
    };
  if (repository?.kind === "gitlab")
    return async (read) => {
      const released = await read(`${repository.api}/releases?per_page=100`);
      if (!Array.isArray(released)) throw new Error("Invalid GitLab release list");
      return { versions: properties(released, "tag_name"), url: `${url}/-/releases` };
    };
  return undefined;
}

function decode(value: unknown): Record<string, Lookup> {
  if (!isRecord(value)) throw new Error("Invalid upstream toolchain cache");
  const entries: [string, Lookup][] = [];
  for (const [tool, entry] of Object.entries(value)) {
    if (
      !upstreamSource(tool) ||
      !isRecord(entry) ||
      typeof entry.attempted !== "number" ||
      !Number.isSafeInteger(entry.attempted) ||
      entry.attempted < 0
    )
      continue;
    const release = entry.release;
    if (
      isRecord(release) &&
      typeof release.version === "string" &&
      stableVersion(release.version) === release.version &&
      typeof release.url === "string" &&
      /^https:\/\/[^\s\\]+$/.test(release.url) &&
      typeof release.checkedAt === "string" &&
      Number.isFinite(Date.parse(release.checkedAt))
    ) {
      entries.push([
        tool,
        {
          attempted: entry.attempted,
          release: { version: release.version, url: release.url, checkedAt: release.checkedAt },
        },
      ]);
    } else
      entries.push([
        tool,
        {
          attempted: entry.attempted,
          ...(entry.rateLimited === true ? { rateLimited: true } : {}),
          ...(typeof entry.emptyAt === "number" && Number.isSafeInteger(entry.emptyAt) && entry.emptyAt >= 0
            ? { emptyAt: entry.emptyAt }
            : entry.noReleases === true
              ? { emptyAt: entry.attempted }
              : {}),
        },
      ]);
  }
  return Object.fromEntries(entries);
}

const cacheFile = () => join(userDirectory("cache"), "tool-upstream.json");
const cacheLimit = 1024 * 1024;
const saved = new BoundedState(cacheFile, cacheLimit, decode, () => ({}));

/** Keep the newest observations that fit BoundedState's pretty-printed JSON. */
function retainedObservations(entries: Record<string, Lookup>): Record<string, Lookup> {
  if (Buffer.byteLength(JSON.stringify(entries, null, 2) + "\n") <= cacheLimit) return entries;
  let bytes = 3; // Empty JSON object and its terminating newline.
  return Object.fromEntries(
    Object.entries(entries)
      .sort(([, a], [, b]) => b.attempted - a.attempted)
      .filter(([key, value]) => {
        const size = Buffer.byteLength(JSON.stringify({ [key]: value }, null, 2)) - 2;
        if (bytes + size > cacheLimit) return false;
        bytes += size;
        return true;
      }),
  );
}

function successfulAt(entry: Lookup | undefined): number {
  return entry?.release ? Date.parse(entry.release.checkedAt) : (entry?.emptyAt ?? -1);
}

function mergeObservations(entries: Record<string, Lookup>, updates: ReadonlyMap<string, Lookup>) {
  for (const [key, update] of updates) {
    const before = entries[key];
    const lastAttempt = !before || before.attempted <= update.attempted ? update : before;
    const success = !before || successfulAt(before) <= successfulAt(update) ? update : before;
    entries[key] = {
      attempted: lastAttempt.attempted,
      rateLimited: lastAttempt.rateLimited,
      release: success.release,
      emptyAt: success.emptyAt,
    };
  }
  return entries;
}
const interval = 24 * 60 * 60_000;
const retry = 15 * 60_000;
const upstreamQuota = new Error("Upstream request limit reached");
const pending = new Map<string, Promise<Lookup>>();
const lookupCapacity = 6;
const lookupTimeout = 4_000;
function readCache(): Record<string, Lookup> {
  try {
    return saved.read();
  } catch {
    return {};
  }
}

function current(release: PinRelease | undefined, now: number) {
  return release !== undefined && Math.abs(now - Date.parse(release.checkedAt)) < interval;
}

function observations(tools: readonly string[], inspected: Record<string, Lookup>): Record<string, PinUpstream> {
  const now = Date.now();
  return Object.fromEntries(
    tools.map((tool) => {
      const release = inspected[tool]?.release;
      return [
        tool,
        release
          ? { status: current(release, now) ? "current" : "stale", release }
          : inspected[tool]?.emptyAt !== undefined
            ? { status: "no-releases" }
            : upstreamSource(tool) || tool.startsWith(workbenchSourcePrefix)
              ? { status: "unavailable", ...(inspected[tool]?.rateLimited ? { rateLimited: true } : {}) }
              : { status: "unsupported" },
      ];
    }),
  );
}

export function cachedPinUpstream(tools: readonly string[]): Record<string, PinUpstream> {
  return observations(tools, readCache());
}

function waitForLookup<T>(request: Promise<T>, signal?: AbortSignal): Promise<T | undefined> {
  if (!signal) return request;
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise<T | undefined>((resolve, reject) => {
    const stop = () => {
      resolve(undefined);
    };
    signal.addEventListener("abort", stop, { once: true });
    void request.then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", stop);
    });
  });
}

export async function refreshPinUpstream(
  tools: readonly string[],
  options: { fetcher?: typeof fetch; signal?: AbortSignal; offline?: boolean } = {},
): Promise<Record<string, PinUpstream>> {
  if (options.offline || options.signal?.aborted || process.env.WORKBENCH_OFFLINE === "1")
    return cachedPinUpstream(tools);
  return (
    (await waitForLookup(
      refreshObservations(tools, options.fetcher ?? fetch),
      options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(lookupTimeout)])
        : AbortSignal.timeout(lookupTimeout),
    )) ?? cachedPinUpstream(tools)
  );
}

async function refreshObservations(
  tools: readonly string[],
  fetcher: typeof fetch,
): Promise<Record<string, PinUpstream>> {
  const inspected = readCache();
  const updates = new Map<string, Lookup>();
  function reader(requestSignal: AbortSignal): MetadataReader {
    async function read(url: string): Promise<unknown>;
    async function read(url: string, format: "text"): Promise<string>;
    async function read(url: string, format: "json" | "text" = "json"): Promise<unknown> {
      const response = await fetcher(url, {
        headers: {
          accept: format === "json" ? "application/json" : "text/plain",
          "user-agent": "Workbench-toolchain-pins",
        },
        signal: requestSignal,
        redirect: "error",
      });
      if (
        (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") ||
        response.status === 429
      ) {
        await response.body?.cancel();
        throw upstreamQuota;
      }
      if (response.status === 404) {
        await response.body?.cancel();
        throw new MissingReleaseMetadata();
      }
      const text = (await metadataBytes(response, 2 * 1024 * 1024, "Tool release metadata", requestSignal)).toString(
        "utf8",
      );
      return format === "json" ? (JSON.parse(text) as unknown) : text;
    }
    return read;
  }
  const now = Date.now();
  const work = [...new Set(tools)].flatMap((tool) => {
    const source = upstreamSource(tool);
    const previous = inspected[tool];
    return source && !current(previous?.release, now) && (!previous || Math.abs(now - previous.attempted) >= retry)
      ? [{ tool, source }]
      : [];
  });
  // Give untried sources the first free slots. One slow registry cannot hold up a batch
  // or permanently starve later tools across a sequence of bounded refreshes.
  work.sort((a, b) => (inspected[a.tool]?.attempted ?? 0) - (inspected[b.tool]?.attempted ?? 0));
  const admission = AbortSignal.timeout(lookupTimeout);
  const cache = cacheFile();
  const observe = async (tool: string, source: Source) => {
    const key = cache + "\0" + tool;
    while (!pending.has(key) && pending.size >= lookupCapacity && !admission.aborted)
      await waitForLookup(Promise.race(pending.values()), admission);
    let request = pending.get(key);
    if (!request) {
      if (admission.aborted) return;
      request = source(reader(AbortSignal.timeout(lookupTimeout)))
        .then(({ versions, url }): Lookup => {
          const attempted = Date.now();
          if (!versions.length) return { attempted, emptyAt: attempted };
          let version: string | undefined;
          for (const candidate of versions) {
            const stable = stableVersion(candidate);
            if (stable && (!version || compareVersions(stable, version) > 0)) version = stable;
          }
          if (!version) throw new Error("No stable upstream release");
          return { attempted, release: { version, url, checkedAt: new Date(attempted).toISOString() } };
        })
        .catch((error: unknown): Lookup => ({
          attempted: Date.now(),
          rateLimited: error === upstreamQuota ? true : undefined,
        }))
        .finally(() => {
          pending.delete(key);
        });
      pending.set(key, request);
    }
    const result = await request;
    updates.set(tool, result);
  };
  let cursor = 0;
  async function consume() {
    while (!admission.aborted) {
      const item = work[cursor++];
      if (!item) return;
      await observe(item.tool, item.source);
    }
  }
  await Promise.all(Array.from({ length: Math.min(work.length, lookupCapacity) }, consume));
  if (updates.size) {
    try {
      await withCacheLock(
        cacheFile(),
        () => {
          saved.write(retainedObservations(mergeObservations(readCache(), updates)));
          return Promise.resolve();
        },
        500,
      );
    } catch {
      // Release metadata is advisory. A busy or full cache does not block inspection.
    }
  }
  return observations(tools, mergeObservations(inspected, updates));
}

export function pinUpstreamLabel(lookup: PinUpstream): string {
  if ("release" in lookup) {
    const { version, checkedAt } = lookup.release;
    return `Latest stable ${version} · ${lookup.status === "stale" ? "Stale · " : ""}Checked ${checkedAt.slice(0, 10)}`;
  }
  if (lookup.status === "no-releases") return "No releases";
  return lookup.status === "unsupported" ? "No upstream lookup" : "Upstream unavailable";
}
