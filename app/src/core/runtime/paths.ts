import { InvalidInput } from "./input-errors.js";
import { fileMetadata } from "./file-identity.js";
import { isAbsolute, join, win32 } from "node:path";

/** Project paths use portable slash-separated names on every host. */
export function relativePath(value: string, context: string, allowRoot = false): void {
  if (allowRoot && value === ".") return;
  if (
    !value ||
    isAbsolute(value) ||
    win32.isAbsolute(value) ||
    /[\\:]/.test(value) ||
    value.split("").some((character) => character.charCodeAt(0) < 32) ||
    value.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw new InvalidInput(`${context}: unsafe relative path '${value}'`);
}

/** Registered project, language and check roots share one policy beyond ordinary relative paths. */
export function registeredRootPath(value: string, context: string): void {
  relativePath(value, context, true);
  if (value.split("/").some((part) => [".git", ".workbench", "workbench", "target", "libexec"].includes(part)))
    throw new InvalidInput(`${context}: unsafe registered root '${value}'`);
}

/** Reject symlinks at every existing component, including dangling links and record parents. */
export function ownedPath(root: string, value: string): string {
  return inspectOwnedPath(root, value, fileMetadata);
}

/** Only read-only catalog discovery shares observations. File opening and
 * publication always call ownedPath with fresh component checks. */
export function inspectOwnedPath(root: string, value: string, inspect: typeof fileMetadata): string {
  relativePath(value, root, true);
  let current = root;
  const parts = value === "." ? [] : value.split("/");
  for (const [index, component] of parts.entries()) {
    current = join(current, component);
    const metadata = inspect(current);
    if (!metadata) continue;
    if (metadata.isSymbolicLink() || (index < parts.length - 1 && !metadata.isDirectory()))
      throw new InvalidInput(`${current}: expected a real project path; symlinks are not supported`);
  }
  return current;
}
