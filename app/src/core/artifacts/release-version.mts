import { parse } from "semver";

export const releaseSchemes = ["semver", "calver", "sequential"] as const;
export interface ReleaseVersioning {
  scheme: (typeof releaseSchemes)[number];
  pattern?: string;
}

export interface ReleaseVersion {
  tag: string;
  version: string;
  prerelease: boolean;
  order: number[];
}

export interface HostedReleaseVersion {
  tag: string;
  draft?: boolean;
  prerelease?: boolean;
}

export const defaultReleaseVersioning: ReleaseVersioning = { scheme: "semver" };
const number = "(?:0|[1-9][0-9]*)";
const prerelease = `(?:-((?:alpha|beta|rc)(?:\\.${number})?))?`;
const sequential = new RegExp(`^([1-9][0-9]*)${prerelease}$`);
const calendarFields = {
  YYYY: ["year", "[0-9]{4}"],
  YY: ["year", number],
  "0Y": ["year", "[0-9]{2,}"],
  M: ["month", "[1-9][0-9]?"],
  "0M": ["month", "[0-9]{2}"],
  D: ["day", "[1-9][0-9]?"],
  "0D": ["day", "[0-9]{2}"],
  MINOR: ["minor", number],
  MICRO: ["micro", number],
} as const;
const fieldOrder = ["year", "month", "day", "minor", "micro"];
const calendarToken = /YYYY|YY|0Y|0M|0D|MINOR|MICRO|M|D/g;
type CalendarToken = keyof typeof calendarFields;

function calendarPattern(pattern: string) {
  const optional = pattern.endsWith("[.MICRO]");
  const base = optional ? pattern.slice(0, -8) : pattern;
  const pieces = base.split(/([.-])/);
  const tokens: CalendarToken[] = [];
  const source = pieces
    .map((piece) => {
      if (piece === "." || piece === "-") return `\\${piece}`;
      const fields = (piece.match(calendarToken) ?? []) as CalendarToken[];
      if (
        fields.join("") !== piece ||
        !fields.length ||
        (fields.length > 1 && fields.some((field) => !["YYYY", "0M", "0D"].includes(field)))
      )
        throw new Error(`Invalid CalVer field '${piece}'`);
      tokens.push(...fields);
      return fields.map((field) => `(?<${calendarFields[field][0]}>${calendarFields[field][1]})`).join("");
    })
    .join("");
  if (optional) tokens.push("MICRO");
  const names = tokens.map((token) => calendarFields[token][0]);
  const ranks = names.map((name) => fieldOrder.indexOf(name));
  if (
    names[0] !== "year" ||
    (names.includes("day") && !names.includes("month")) ||
    ranks.some((rank, index) => rank <= (ranks[index - 1] ?? -1))
  )
    throw new Error("CalVer requires ordered year, month, day, and counter fields");
  const tail = optional ? `(?:\\.(?<micro>${number}))?` : "";
  return { expression: new RegExp(`^${source}${tail}${prerelease}$`), year: tokens[0] };
}

export function validateReleaseVersioning({ scheme, pattern }: ReleaseVersioning): void {
  if (scheme === "calver") {
    if (!pattern) throw new Error("CalVer requires a pattern such as YYYY0M0D.MICRO");
    calendarPattern(pattern);
  } else if (pattern !== undefined) throw new Error("A release pattern requires the calver scheme");
}

export function parseReleaseVersion(tag: string, versioning = defaultReleaseVersioning): ReleaseVersion | undefined {
  const version = tag.replace(/^v/, "");
  if (version.length > 128 || !/^\d[0-9A-Za-z.+-]*$/.test(version) || version.includes("..") || version.endsWith("."))
    return;
  if (versioning.scheme === "semver") {
    const result = parse(version);
    if (result)
      return {
        tag,
        version,
        prerelease: result.prerelease.length > 0,
        order: [result.major, result.minor, result.patch],
      };
    return;
  }
  if (versioning.scheme === "sequential") {
    const match = sequential.exec(version);
    const index = Number(match?.[1]);
    if (match && Number.isSafeInteger(index)) return { tag, version, prerelease: !!match[2], order: [index] };
    return;
  }
  const pattern = calendarPattern(versioning.pattern ?? "");
  const match = pattern.expression.exec(version);
  const fields = match?.groups;
  if (!fields || (versioning.pattern?.endsWith("[.MICRO]") && fields.micro === "0")) return;
  const year = Number(fields.year) + (pattern.year === "YYYY" ? 0 : 2000);
  const month = Number(fields.month ?? 1);
  const day = Number(fields.day ?? 1);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    year < 1 ||
    year > 9999 ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    (pattern.year === "0Y" && fields.year?.length !== String(year - 2000).padStart(2, "0").length)
  )
    return;
  const order = [year, month, day, Number(fields.minor ?? 0), Number(fields.micro ?? 0)];
  if (order.every(Number.isSafeInteger)) return { tag, version, prerelease: !!match.at(-1), order };
  return;
}

export function requireReleaseVersion(tag: string, versioning = defaultReleaseVersioning): ReleaseVersion {
  const parsed = parseReleaseVersion(tag, versioning);
  if (!parsed) throw new Error(`Invalid ${versioning.scheme} release tag '${tag}'`);
  return parsed;
}

export function releaseDisposition(
  release: ReleaseVersion,
  published: readonly HostedReleaseVersion[],
  versioning = defaultReleaseVersioning,
): { latest: boolean } {
  let latest = !release.prerelease;
  const retry = published.some(({ tag, draft }) => tag === release.tag && !draft);
  for (const entry of published) {
    if (entry.tag === release.tag) continue;
    const other = parseReleaseVersion(entry.tag, versioning);
    if (!other) continue;
    if (other.version === release.version)
      throw new Error(`Release ${release.version} already uses tag '${entry.tag}'`);
    if (entry.draft || entry.prerelease || other.prerelease) continue;
    const difference = release.order.map((part, index) => part - (other.order[index] ?? 0)).find(Boolean) ?? 0;
    if (difference <= 0) {
      if (versioning.scheme === "sequential" && !release.prerelease && !retry)
        throw new Error(`Release ${release.version} must follow published version ${other.version}`);
      latest = false;
    }
  }
  return { latest };
}

/** Read the complete release history before deciding ordering. A repeated tag can indicate pagination drift. */
export async function hostedReleaseVersions(
  provider: string,
  read: (query: string) => Promise<HostedReleaseVersion[]>,
) {
  const seen = new Set<string>();
  const versions: HostedReleaseVersion[] = [];
  for (let page = 1; page <= 1000; page++) {
    const rows = await read(`/releases?per_page=100&page=${String(page)}`);
    for (const row of rows) {
      if (seen.has(row.tag))
        throw new Error(
          `${provider} release inventory repeated a tag on page ${String(page)}. Retry with a stable inventory.`,
        );
      seen.add(row.tag);
      versions.push(row);
    }
    if (rows.length < 100) return versions;
  }
  throw new Error(`${provider} release inventory exceeds 1000 pages. Cannot verify version ordering.`);
}
