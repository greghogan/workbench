import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bundleOptions } from "./bundle-options.mjs";
import { coverageHash } from "./coverage-evidence.mts";
import { writeAtomic } from "../app/src/core/runtime/file-publication.mjs";

const root = process.cwd();
const { outputFiles } = await build({ ...bundleOptions(root, "consumer"), sourcemap: "external", write: false });
const code = outputFiles.find(({ path }) => path.endsWith("consumer.cjs"));
const sourceMap = outputFiles.find(({ path }) => path.endsWith("consumer.cjs.map"));
if (!code || !sourceMap || !readFileSync(join(root, "bundle/consumer.cjs")).equals(Buffer.from(code.contents)))
  throw new Error("Consumer source map must match the prepared executable");
writeAtomic(
  join(root, "bundle/consumer-coverage-map.json"),
  JSON.stringify({
    sha256: coverageHash(code.contents),
    map: JSON.parse(sourceMap.text) as unknown,
  }) + "\n",
  0o600,
);
