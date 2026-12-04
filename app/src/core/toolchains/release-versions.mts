export function stableVersion(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 80) return undefined;
  const version = value.replace(/^v/, "").replaceAll("_", ".");
  return /^\d+(?:\.\d+)+(?:\+\d+)?(?:-jre|-android)?$/.test(version) ? version : undefined;
}
export function compareVersions(left: string, right: string): number {
  const a = left
    .replace(/-(?:jre|android)$/, "")
    .split(/[.+-]/)
    .map((part) => (/^\d+$/.test(part) ? Number(part) : 0));
  const b = right
    .replace(/-(?:jre|android)$/, "")
    .split(/[.+-]/)
    .map((part) => (/^\d+$/.test(part) ? Number(part) : 0));
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference) return difference;
  }
  return 0;
}
