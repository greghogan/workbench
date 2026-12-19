import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { parseToml } from "../../app/src/core/configuration/runtime-parsers.mjs";
import { settleCleanup } from "../../app/src/core/diagnostics/diagnostic-errors.mjs";
import { publishCheckedFiles } from "../../app/src/core/runtime/file-publication.mjs";
import { ownedPath } from "../../app/src/core/runtime/paths.js";
import { createOwnedScratch } from "../../app/src/core/runtime/owned-scratch.mjs";
import { record, records, string } from "../../app/src/core/runtime/values.mjs";
import { cpanInputFiles } from "../../app/src/core/toolchains/cpan-lock.mjs";
import { rakuInputFiles } from "../../app/src/core/toolchains/raku-lock.mjs";
import { deriveManagedCheckInputs } from "../managed-inputs.mjs";
import type { MaintenanceRunner } from "./contract.mjs";
import { withMaintenanceOperation } from "./operation.mjs";

const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const knownOutputs = ["managed-check-inputs.json", "check-inputs.scm", "check-inputs.nix"];

function existing(path: string): Buffer | undefined {
  try {
    return readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return undefined;
  }
}

export async function maintainLanguageLock(
  root: string,
  options: { path: string; output: string; from: string } | { proposal: string; expected: string },
  run: MaintenanceRunner,
  signal?: AbortSignal,
) {
  const applying = "proposal" in options;
  const proposalBytes = applying ? readFileSync(options.proposal) : undefined;
  if (applying && (!proposalBytes || digest(proposalBytes) !== options.expected))
    throw new Error("The proposal does not match the reviewed SHA-256");
  const proposal = proposalBytes
    ? record(JSON.parse(proposalBytes.toString("utf8")), "Invalid language lock proposal")
    : undefined;
  if (proposal && proposal.version !== 1) throw new Error("Unsupported language lock proposal");
  const path = applying ? string(proposal?.path, "Invalid language lock root") : options.path;
  const roots = records(
    parseToml(readFileSync(join(root, "workbench/projects.toml"), "utf8")).language_root,
    "Missing language roots",
  );
  const language = roots.find((entry) => entry.path === path)?.language;
  if (language !== "perl" && language !== "raku") throw new Error(`Expected a registered Perl or Raku root: ${path}`);
  const directory = ownedPath(root, path);
  const inputs = language === "perl" ? cpanInputFiles : rakuInputFiles;
  const names = [...inputs, ...knownOutputs];
  await withMaintenanceOperation(
    root,
    async () => {
      // Keep the candidate outside the checkout so acquiring or building it cannot publish working changes.
      const work = createOwnedScratch(tmpdir(), "language-lock");
      let failure: unknown;
      try {
        const current = names.map((file) => {
          const bytes = existing(ownedPath(directory, file));
          return { file, bytes, sha256: bytes ? digest(bytes) : null };
        });
        const baseline = Object.fromEntries(current.map(({ file, sha256 }) => [file, sha256]));
        if (applying && !isDeepStrictEqual(proposal?.baseline, baseline))
          throw new Error("Language lock inputs changed after review; prepare a fresh proposal");
        const incoming = applying ? record(proposal?.files, "Missing proposed files") : undefined;
        const candidate = join(work.directory, "candidate");
        mkdirSync(candidate, { mode: 0o700 });
        for (const file of inputs) {
          const bytes = applying
            ? string(incoming?.[file], `Missing proposed ${file}`)
            : readFileSync(join(options.from, file), "utf8");
          writeFileSync(join(candidate, file), bytes, { flag: "wx" });
        }
        const cli = join(root, "bin/workbench.mjs");
        await run(
          {
            command: process.execPath,
            arguments: [
              cli,
              "shell",
              "--path",
              path,
              "--environment",
              "native",
              "--",
              "node",
              cli,
              "language-lock-verify",
              language,
              candidate,
            ],
            cwd: root,
            environment: { WORKBENCH_PREPARE_HOST_CACHE: "1" },
          },
          work.owner,
        );
        const files = Object.fromEntries<string>([
          ...inputs.map((file) => [file, readFileSync(join(candidate, file), "utf8")] as const),
          ...deriveManagedCheckInputs(candidate),
        ]);
        signal?.throwIfAborted();
        if (applying) {
          if (!isDeepStrictEqual(incoming, files))
            throw new Error("The reviewed managed inputs differ from the verified lock");
          const changes = current.flatMap(({ file, bytes }) => {
            const contents = files[file];
            if (contents === undefined || bytes?.equals(Buffer.from(contents))) return [];
            return [{ path: ownedPath(directory, file), expected: bytes, contents, mode: 0o644 }];
          });
          const expected = new Map(current.map(({ file, bytes }) => [ownedPath(directory, file), bytes]));
          const validate = () => {
            for (const [output, before] of expected) {
              const now = existing(output);
              if (before ? !now?.equals(before) : now !== undefined)
                throw new Error(`${output}: language lock inputs changed after verification`);
            }
          };
          const next = new Map(changes.map(({ path, contents }) => [path, Buffer.from(contents)]));
          validate();
          publishCheckedFiles(changes, validate, (output) => {
            expected.set(output, next.get(output));
          });
        } else {
          const output = Buffer.from(JSON.stringify({ version: 1, path, baseline, files }, null, 2) + "\n");
          writeFileSync(options.output, output, { flag: "wx", mode: 0o600 });
          console.log(`Proposal SHA-256: ${digest(output)}`);
        }
      } catch (error) {
        failure = error;
      }
      await settleCleanup([work.release], failure);
    },
    signal,
  );
}
