import { recordOwnerPath } from "../../core/records/staged-records.js";
import { normalizedNumber } from "../../core/records/record-identity.js";

/** Supporting files share their primary record's acknowledgment and queue position. */
export function reviewOwner(
  path: string,
  scopes: string[],
  sources: string[],
  hasPrimary: (path: string) => boolean,
): string {
  const owner = recordOwnerPath(path, scopes, sources);
  return owner && hasPrimary(owner) ? owner : path;
}
export function reviewRecordIdentity(scope: string, path: string): string | undefined {
  const name = /\/(ADR|EXP|ENV)-([0-9A-Z]+)\.md$/.exec(path);
  if (name?.[1] && name[2]) return `${scope}:${name[1]}-${normalizedNumber(name[2])}`;
  return path.endsWith("/CHARTER.md") ? `${scope}:CHARTER` : undefined;
}
