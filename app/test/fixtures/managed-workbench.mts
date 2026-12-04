import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { workbenchInstallation } from "../../src/core/distribution/managed-workbench.ts";
import type { ToolPin } from "../../src/core/toolchains/tool-pin.ts";

export function writeManagedWorkbench(pin: ToolPin, program: string) {
  const { directory, identity } = workbenchInstallation(pin);
  mkdirSync(join(directory, "bin"), { recursive: true });
  writeFileSync(join(directory, ".workbench-artifact"), identity + "\n");
  writeFileSync(
    join(directory, ".workbench-release.json"),
    JSON.stringify({ version: 1, identity, bytes: 1024, sha256: "e".repeat(64), sourceBuild: false }),
  );
  writeFileSync(join(directory, "workbench-source.json"), JSON.stringify({ schema_version: 1, ...pin }));
  writeFileSync(
    join(directory, "package.json"),
    JSON.stringify({ name: "@workbench/cli", version: "1.0.0", os: [process.platform], cpu: [process.arch] }),
  );
  const entry = join(directory, "bin/workbench.mjs");
  writeFileSync(entry, program);
  return { directory, entry };
}
