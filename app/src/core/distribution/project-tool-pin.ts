import { existsSync } from "node:fs";
import { join } from "node:path";
import { InvalidInput } from "../runtime/input-errors.js";
import { executingToolPin } from "./launcher-identity.js";
import { git } from "./update-git.js";
import { readText } from "../runtime/files.js";
import { toolPin } from "../toolchains/tool-pin.js";

export function initialToolPin(distribution: string) {
  let pin = executingToolPin(distribution);
  if (!pin && existsSync(join(distribution, ".git"))) {
    const metadata = JSON.parse(readText(join(distribution, "package.json"))) as {
      repository?: string | { url?: string };
    };
    pin = toolPin({
      repository: typeof metadata.repository === "string" ? metadata.repository : metadata.repository?.url,
      revision: git(distribution, ["rev-parse", "--verify", "HEAD^{commit}"]).trim(),
    });
  }
  if (!pin)
    throw new InvalidInput(
      "Cannot identify the Workbench executable revision. Initialize the project from an identified release or Workbench Git checkout.",
    );
  return pin;
}
