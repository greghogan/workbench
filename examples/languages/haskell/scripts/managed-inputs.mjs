// Generated from managed-inputs.mts; edit the TypeScript source.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { hackageArchives, parseHackageLock, validateCabalProject } from "./hackage-lock.mts";
const root = resolve(import.meta.dirname, "..");
const read = (file) => readFileSync(join(root, file), "utf8");
const lock = parseHackageLock(read("hackage-lock.json"));
validateCabalProject(read("cabal.project.freeze"), read("cabal.project"), lock);
const declaration = {
  schema_version: 1,
  source_hashes: Object.fromEntries(
    ["cabal.project.freeze", "hackage-lock.json"].map((file) => [
      file,
      createHash("sha256")
        .update(readFileSync(join(root, file)))
        .digest("hex"),
    ]),
  ),
  inputs: lock.packages.flatMap(hackageArchives).map(({ file, url, sha256 }) => ({
    url,
    hash: `sha256-${Buffer.from(sha256, "hex").toString("base64")}`,
    destination: `hackage/${file}`,
  })),
};
const manifest = join(root, "managed-extra-inputs.json");
const contents = JSON.stringify(declaration, null, 2) + "\n";
const args = process.argv.slice(2);
if (args.length === 0) writeFileSync(manifest, contents);
else if (args.length === 1 && args[0] === "--check") {
  if (readFileSync(manifest, "utf8") !== contents)
    throw new Error("Regenerate the Haskell managed inputs from the lock");
} else throw new Error("Use --check to check the generated Haskell managed inputs");
