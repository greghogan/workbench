import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  cabalMetadataLimit,
  parseHackageLock,
  validateCabalProject,
  type HackageLock,
} from "../../../../examples/languages/haskell/scripts/hackage-lock.mts";
import { readBoundedFile } from "../runtime/file-reads.js";

export const readCabalMetadata = (file: string) =>
  readBoundedFile(file, cabalMetadataLimit, "Cabal metadata").toString();

export function readHackageLock(directory: string) {
  return parseHackageLock(readCabalMetadata(join(directory, "hackage-lock.json")));
}

export function verifyCabalProject(directory: string, lock: HackageLock) {
  const project = join(directory, "cabal.project");
  if (existsSync(`${project}.local`))
    throw new Error("Cabal project overrides are active. Use the tracked project and freeze files through Workbench.");
  validateCabalProject(
    readCabalMetadata(`${project}.freeze`),
    existsSync(project) ? readCabalMetadata(project) : "",
    lock,
  );
}
