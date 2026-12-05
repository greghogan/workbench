import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseToml } from "../app/src/core/configuration/runtime-parsers.mjs";
import { records, string, strings } from "../app/src/core/runtime/values.mjs";

/** The support matrix and a run's evidence use the same language registry.
 * An omitted command describes a capability, never a successful measurement. */
export function referenceLanguages(root: string) {
  const load = (...parts: string[]) => parseToml(readFileSync(join(root, "languages", ...parts), "utf8"));
  return strings(load("index.toml").languages, "Invalid bundled language registry").map((id) => {
    if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error("Invalid bundled language ID");
    const language = load(id, "config.toml");
    const commands = records(load(id, "automation.toml").command, "Invalid language commands");
    const roles = new Set(
      commands.flatMap((command) => [string(command.role, "Missing role"), ...(command.coverage ? ["coverage"] : [])]),
    );
    return {
      id,
      name: string(language.name, "Missing bundled language name"),
      reference: string(language.reference, "Missing bundled language reference"),
      roles,
      omitted: ["format", "coverage", "advisory"].filter((role) => !roles.has(role)),
    };
  });
}
