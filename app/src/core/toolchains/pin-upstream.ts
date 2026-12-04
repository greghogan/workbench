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
  | { status: "unsupported" }
  | { status: "unavailable"; rateLimited?: true };

interface Lookup {
  attempted: number;
  release?: PinRelease | undefined;
  rateLimited?: true | undefined;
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
  ["workbench", releases("greghogan/workbench")],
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

function decode(value: unknown): Record<string, Lookup> {
  if (!isRecord(value)) throw new Error("Invalid upstream toolchain cache");
  const entries: [string, Lookup][] = [];
  for (const [tool, entry] of Object.entries(value)) {
    if (
      !sources.has(tool) ||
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
        { attempted: entry.attempted, ...(entry.rateLimited === true ? { rateLimited: true } : {}) },
      ]);
  }
  return Object.fromEntries(entries);
}

const cacheFile = () => join(userDirectory("cache"), "tool-upstream.json");
const saved = new BoundedState(cacheFile, 64 * 1024, decode, () => ({}));
const interval = 24 * 60 * 60_000;
const retry = 15 * 60_000;
const upstreamQuota = new Error("Upstream request limit reached");
const pending = new Map<string, Promise<Lookup>>();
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

export function cachedPinUpstream(tools: readonly string[]): Record<string, PinUpstream> {
  const inspected = readCache(),
    now = Date.now();
  return Object.fromEntries(
    tools.map((tool) => {
      const release = inspected[tool]?.release;
      return [
        tool,
        release
          ? { status: current(release, now) ? "current" : "stale", release }
          : sources.has(tool)
            ? { status: "unavailable", ...(inspected[tool]?.rateLimited ? { rateLimited: true } : {}) }
            : { status: "unsupported" },
      ];
    }),
  );
}

export async function refreshPinUpstream(
  tools: readonly string[],
  options: { fetcher?: typeof fetch; signal?: AbortSignal; offline?: boolean } = {},
): Promise<Record<string, PinUpstream>> {
  if (options.offline || process.env.WORKBENCH_OFFLINE === "1") return cachedPinUpstream(tools);
  const inspected = readCache();
  const updates = new Map<string, Lookup>();
  const signal = AbortSignal.timeout(4_000);
  const requestSignal = options.signal ? AbortSignal.any([options.signal, signal]) : signal;
  const fetcher = options.fetcher ?? fetch;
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
    if ((response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") || response.status === 429) {
      await response.body?.cancel();
      throw upstreamQuota;
    }
    const text = (await metadataBytes(response, 2 * 1024 * 1024, "Tool release metadata", requestSignal)).toString(
      "utf8",
    );
    return format === "json" ? (JSON.parse(text) as unknown) : text;
  }
  const work = [...new Set(tools)].flatMap((tool) => {
    const source = sources.get(tool),
      previous = inspected[tool],
      now = Date.now();
    return source && !current(previous?.release, now) && (!previous || Math.abs(now - previous.attempted) >= retry)
      ? [{ tool, source, previous }]
      : [];
  });
  for (let offset = 0; offset < work.length && !requestSignal.aborted; offset += 6) {
    await Promise.all(
      work.slice(offset, offset + 6).map(async ({ tool, source, previous }) => {
        const key = cacheFile() + "\0" + tool;
        let request = pending.get(key);
        if (!request) {
          request = source(read)
            .then(({ versions, url }) => {
              const version = versions
                .flatMap((candidate) => stableVersion(candidate) ?? [])
                .sort((a, b) => compareVersions(b, a))[0];
              if (!version) throw new Error("No stable upstream release");
              return { attempted: Date.now(), release: { version, url, checkedAt: new Date().toISOString() } };
            })
            .catch((error: unknown) => ({
              attempted: Date.now(),
              release: previous?.release,
              rateLimited: error === upstreamQuota ? (true as const) : undefined,
            }))
            .finally(() => {
              pending.delete(key);
            });
          pending.set(key, request);
        }
        updates.set(tool, await request);
      }),
    );
  }
  if (updates.size && !options.signal?.aborted) {
    try {
      await withCacheLock(
        cacheFile(),
        () => {
          const latest = readCache();
          for (const [tool, update] of updates)
            if ((latest[tool]?.attempted ?? 0) <= update.attempted)
              latest[tool] = { ...update, release: update.release ?? latest[tool]?.release };
          saved.write(latest);
          return Promise.resolve();
        },
        500,
        options.signal,
      );
    } catch {
      // Release metadata is advisory. A busy or full cache does not block inspection.
    }
  }
  return cachedPinUpstream(tools);
}

export function pinUpstreamLabel(lookup: PinUpstream): string {
  if ("release" in lookup) {
    const { version, checkedAt } = lookup.release;
    return `Latest stable ${version} · ${lookup.status === "stale" ? "Stale · " : ""}Checked ${checkedAt.slice(0, 10)}`;
  }
  return lookup.status === "unsupported" ? "No upstream lookup" : "Upstream unavailable";
}
