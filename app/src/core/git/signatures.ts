import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { gitEnvironment } from "../distribution/update-git.js";
import { InvalidInput, StateConflict } from "../runtime/input-errors.js";
import { gitBytes } from "./git-snapshot.js";

export function commitSignatureResults(root: string, revisions: string[], input?: string) {
  return gitBytes(root, ["log", "--no-show-signature", "--format=%H %G? %GF", ...revisions], input)
    .toString()
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((row) => {
      const [revision, status, key] = row.split(" ");
      if (!revision || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision) || !status || !/^[GBUXYREN]$/.test(status))
        throw new InvalidInput("Git returned an invalid commit signature result");
      return { revision, status, key: key === "" ? undefined : key };
    });
}

export function trustedCommitSignature(root: string, revision: string): boolean {
  return commitSignatureResults(root, ["--no-walk", revision])[0]?.status === "G";
}

/** Supply the message separately so Git's signer keeps the developer's terminal. */
export function runGitSigner(
  args: (messageFile: string) => string[],
  message: string | Buffer,
  env: NodeJS.ProcessEnv,
) {
  const options = { env, encoding: "utf8" as const, maxBuffer: 1024 * 1024 };
  if (!process.stdin.isTTY) return spawnSync("git", args("-"), { ...options, input: message });
  const directory = mkdtempSync(join(tmpdir(), "workbench-signer-message-"));
  try {
    const path = join(directory, "message");
    writeFileSync(path, message, { mode: 0o600 });
    return spawnSync("git", args(path), { ...options, stdio: ["inherit", "pipe", "inherit"] });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function signatureDetails(root: string, kind: "tag" | "commit", revision: string) {
  const verification = spawnSync("git", ["-C", root, `verify-${kind}`, "--raw", revision], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
    env: { ...process.env, LC_ALL: "C", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
  });
  if (!verification.error && verification.status === 0) {
    const signatures = [
      ...Array.from(
        verification.stderr.matchAll(/^\[GNUPG:\] VALIDSIG ([0-9A-Fa-f]{40,64})\b(?: \S+ (\d+)(?=\s|$))?/gm),
        ([, key, seconds]) => ({ key, seconds: seconds === undefined ? undefined : Number(seconds) }),
      ),
      ...Array.from(
        verification.stderr.matchAll(
          /^Good "git" signature(?: for .+)? with \S+ key (SHA256:[A-Za-z0-9+/]+={0,2})\r?$/gm,
        ),
        ([, key]) => ({ key, seconds: undefined }),
      ),
    ];
    const [signature] = signatures;
    if (signature && signatures.length === 1) {
      const trust = [...verification.stderr.matchAll(/^\[GNUPG:\] TRUST_(\w+)\b/gm)];
      const statuses = [
        ...verification.stderr.matchAll(/^\[GNUPG:\] (GOODSIG|BADSIG|ERRSIG|EXPSIG|EXPKEYSIG|REVKEYSIG)\b/gm),
      ];
      // Reuse the raw result when it establishes the same good-signature and trust status as Git's %G?.
      const trusted =
        statuses.length === 1 &&
        statuses[0]?.[1] === "GOODSIG" &&
        trust.length === 1 &&
        /^(?:MARGINAL|FULLY|ULTIMATE)$/.test(trust[0]?.[1] ?? "");
      return { ...signature, trusted };
    }
  }
  return undefined;
}

/** Inspect the key Git can verify under the repository's trust settings. */
export function signatureKey(root: string, kind: "tag" | "commit", revision: string): string | undefined {
  return signatureDetails(root, kind, revision)?.key;
}

export function verifiedSignatureKey(root: string, kind: "tag" | "commit", revision: string): string {
  const key = signatureKey(root, kind, revision);
  if (key) return key;
  throw new StateConflict(
    `Cannot verify the signing key for ${kind} ${revision.slice(0, 12)} using Git's trust settings`,
  );
}

export function unsignedTagPayload(contents: Buffer): Buffer {
  const signature = /^(?:-----BEGIN (?:PGP SIGNATURE|PGP MESSAGE|SSH SIGNATURE|SIGNED MESSAGE)-----)\r?$/m.exec(
    contents.toString("latin1"),
  );
  return signature ? contents.subarray(0, signature.index) : contents;
}

/** Copy effective signing settings so conditional and worktree-specific Git config stays in effect in the sandbox. */
function signingSettings(root: string): [string, string][] {
  const selected = spawnSync("git", ["-C", root, "config", "--null", "--get-regexp", "^(gpg\\.|user\\.signingkey$)"], {
    encoding: "utf8",
    maxBuffer: 1024 * 1024,
  });
  if (selected.error || (selected.status !== 0 && selected.status !== 1))
    throw new StateConflict("Cannot inspect Git signing settings");
  return selected.stdout
    .split("\0")
    .filter(Boolean)
    .flatMap((entry) => {
      const separator = entry.indexOf("\n");
      if (separator < 1) throw new StateConflict("Invalid Git signing setting");
      return [[entry.slice(0, separator), entry.slice(separator + 1)]];
    });
}

function signingKeyCreation(root: string, program: string, fingerprint: string): number {
  const listing = spawnSync(
    program,
    ["--batch", "--with-colons", "--with-subkey-fingerprint", "--list-keys", "--", fingerprint],
    { cwd: root, encoding: "utf8", maxBuffer: 1024 * 1024 },
  );
  if (!listing.error && listing.status === 0) {
    const rows = listing.stdout.split("\n").map((row) => row.split(":"));
    const index = rows.findIndex(([type, , , , , , , , , key]) => type === "fpr" && key === fingerprint);
    const [type, , , , , seconds] = rows[index - 1] ?? [];
    const creation = Number(seconds);
    if ((type === "pub" || type === "sub") && Number.isSafeInteger(creation) && creation > 0) return creation;
  }
  throw new StateConflict("Cannot determine when the OpenPGP signing key became valid");
}

/** Let Git and GnuPG select the signing subkey once before setting the clock for this batch. */
export function withDatedCommitSigner<T>(
  root: string,
  use: (sign: typeof runGitSigner, inspect: (revision: string) => { key?: string; trusted: boolean }) => T,
): T {
  const inspect = (revision: string) => {
    const result = commitSignatureResults(root, ["--no-walk", revision])[0];
    const key = result?.key ?? signatureKey(root, "commit", revision);
    return { ...(key ? { key } : {}), trusted: result?.status === "G" };
  };
  const settings = signingSettings(root).reverse();
  const format = settings.find(([name]) => name === "gpg.format")?.[1] ?? "openpgp";
  const program = settings.find(([name]) => name === "gpg.program" || name === "gpg.openpgp.program")?.[1] ?? "gpg";
  if (format !== "openpgp" || !/^gpg2?(?:\.exe)?$/i.test(basename(program))) return use(runGitSigner, inspect);
  const version = spawnSync(program, ["--version"], { cwd: root, encoding: "utf8", timeout: 5000 });
  if (version.status !== 0 || !/^gpg \(GnuPG\b/.test(version.stdout)) return use(runGitSigner, inspect);

  const directory = mkdtempSync(join(tmpdir(), "workbench-gpg-time-"));
  try {
    const launcher = join(directory, "gpg");
    writeFileSync(
      launcher,
      '#!/bin/sh\nexec "$WORKBENCH_GPG_PROGRAM" --faked-system-time "$WORKBENCH_GPG_TIME!" "$@"\n',
      { mode: 0o700 },
    );
    let key: { fingerprint: string; created: number } | undefined;
    let verified: { revision: string; key: string; trusted: true } | undefined;
    return use(
      (args, message, env) => {
        if (!key) {
          const probe = runGitSigner(args, message, env);
          if (probe.error || probe.status !== 0) return probe;
          const fingerprint = verifiedSignatureKey(root, "commit", probe.stdout.trim());
          key = { fingerprint, created: signingKeyCreation(root, program, fingerprint) };
        }
        const { fingerprint, created } = key;
        const authored = Number(env.GIT_AUTHOR_DATE?.split(" ", 1)[0]);
        if (!Number.isSafeInteger(authored)) throw new StateConflict("Cannot read the commit author date for signing");
        const seconds = Math.max(authored, created);
        const started = Math.floor(Date.now() / 1000);
        for (let attempt = 0; ; attempt++) {
          const signed = runGitSigner(
            (file) => ["-c", `gpg.openpgp.program=${launcher}`, "-c", `user.signingkey=${fingerprint}!`, ...args(file)],
            message,
            { ...env, WORKBENCH_GPG_PROGRAM: program, WORKBENCH_GPG_TIME: String(seconds) },
          );
          if (signed.error || signed.status !== 0) return signed;
          const revision = signed.stdout.trim();
          const actual = signatureDetails(root, "commit", revision);
          if (!actual?.key) throw new StateConflict(`Git could not verify the new OpenPGP signature on ${revision}`);
          if (actual.key !== fingerprint)
            throw new StateConflict(`OpenPGP signed ${revision} with ${actual.key} instead of ${fingerprint}`);
          if (actual.seconds !== seconds) {
            // GnuPG leaves its clock running when the requested time equals the current second.
            // Once that second passes, the same request freezes the clock at the intended time.
            if (
              attempt === 0 &&
              started <= seconds &&
              actual.seconds !== undefined &&
              seconds < actual.seconds &&
              actual.seconds <= Math.floor(Date.now() / 1000)
            )
              continue;
            throw new StateConflict(
              `Expected OpenPGP signature timestamp ${String(seconds)} on ${revision}, received ${String(actual.seconds)}`,
            );
          }
          if (actual.trusted) verified = { revision, key: actual.key, trusted: true };
          return signed;
        }
      },
      (revision) => (verified?.revision === revision ? verified : inspect(revision)),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Git signs a tag in private ref storage while writing the replacement object into the original object database. */
export function signReplacementTag(
  root: string,
  target: string,
  payload: Buffer,
  signer: string,
  required: boolean,
): string | undefined {
  const separator = payload.indexOf("\n\n"),
    header = payload.subarray(0, separator).toString(),
    name = /^tag (.+)$/m.exec(header)?.[1],
    tagger = /^tagger (.*) <([^<>]*)> (\d+ [+-]\d{4})$/m.exec(header);
  if (separator < 0 || !name || !tagger) throw new StateConflict("Cannot preserve the signed tag annotation");
  const directory = mkdtempSync(join(tmpdir(), "workbench-sign-tag-"));
  try {
    const format = gitBytes(root, ["rev-parse", "--show-object-format"]).toString().trim(),
      objects = gitBytes(root, ["rev-parse", "--path-format=absolute", "--git-path", "objects"]).toString().trim(),
      environment = gitEnvironment();
    gitBytes(
      root,
      ["init", "--bare", "--quiet", "--template=", `--object-format=${format}`, directory],
      undefined,
      environment,
    );
    const args = [
        `--git-dir=${directory}`,
        "--bare",
        ...signingSettings(root).flatMap(([key, value]) => ["-c", `${key}=${value}`]),
        "-c",
        `core.hooksPath=${join(directory, "hooks")}`,
      ],
      env = {
        ...environment,
        GIT_OBJECT_DIRECTORY: objects,
        GIT_COMMITTER_NAME: tagger[1],
        GIT_COMMITTER_EMAIL: tagger[2],
        GIT_COMMITTER_DATE: tagger[3],
        GIT_NO_LAZY_FETCH: "1",
        GIT_NO_REPLACE_OBJECTS: "1",
      };
    const signed = runGitSigner(
      (message) => ["-C", root, ...args, "tag", "--sign", "--cleanup=verbatim", "-F", message, "--", name, target],
      payload.subarray(separator + 2),
      env,
    );
    if (signed.error || signed.status !== 0) {
      if (!required && !signed.error && signed.status !== null && signed.status !== 130) return undefined;
      throw new StateConflict(`Git could not sign the replacement for ${name}`);
    }
    const replacement = gitBytes(root, [...args, "rev-parse", "--verify", `refs/tags/${name}`], undefined, env)
      .toString()
      .trim();
    const result = gitBytes(root, ["cat-file", "tag", replacement]);
    if (!unsignedTagPayload(result).equals(payload))
      throw new StateConflict(`Signing changed the annotation for ${name}`);
    if (signatureKey(root, "tag", replacement) !== signer) {
      if (!required) return undefined;
      throw new StateConflict(`The replacement for ${name} was signed by a different key`);
    }
    return replacement;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
