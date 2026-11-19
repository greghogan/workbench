import { repositoryTemplate } from "../../fixtures/git-template.mts";
import { fixtureToolTable } from "../../fixtures/project-pin.mts";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, expect, test, type TestContext, vi } from "vitest";
import { distribution, git } from "../../fixtures/adoption.mjs";
import { isolateFixtureGit } from "../../fixtures/git-environment.mjs";
import { commitVersion } from "../../../src/core/review/review-units.ts";
import {
  AgentReviewKind,
  checkAgentPush,
  proposedAgentReview,
  recordAgentReview,
  reviewIdentity,
} from "../../../src/core/review/agent-review.ts";
import { checkPushSignatures, publishedReceiverCommits } from "../../../src/core/git/push-signatures.ts";
import { resumePreparedSigning, signHistory } from "../../../src/core/git/sign-history.ts";
import { gitRevision } from "../../../src/core/git/refs.ts";
import { confirmTemporaryRetirement, receiverBranchPolicy } from "../../../src/core/git/temporary-branches.ts";
import { advertisedReceiverRefs } from "../../../src/core/git/receiver-observation.ts";
import { verifiedSignatureKey } from "../../../src/core/git/signatures.ts";
import { subscribeDiagnostics } from "../../../src/core/diagnostics/diagnostics.mjs";
import { removeRecoveryReference } from "../../../src/core/git/recovery-refs.ts";
import {
  applyInterruptedMoves,
  initRefFormat,
  linkedCheckout,
  preparedMoves,
  recoveryCases,
  refActivationInterrupted,
  stopBeforeRefActivation,
  type RefFormat,
} from "../../fixtures/ref-recovery.mts";

const temporary: string[] = [];
let keyDirectory: string | undefined;
let sharedKey: string | undefined;
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});
afterAll(() => {
  if (keyDirectory) rmSync(keyDirectory, { recursive: true, force: true });
});

const copyBaseline = repositoryTemplate();

function signingProject(storage?: { format: RefFormat; context: TestContext }, trackingOnly = false) {
  const root = mkdtempSync(join(tmpdir(), "workbench-sign-history-"));
  temporary.push(root);
  copyBaseline(root, storage?.format, (seed) => {
    if (storage) initRefFormat(seed, storage.format, storage.context);
    else git(seed, "init", "-qb", "main");
    git(seed, "config", "user.name", "Fixture");
    git(seed, "config", "user.email", "fixture@example.invalid");
    mkdirSync(join(seed, "workbench"));
    writeFileSync(
      join(seed, "workbench/config.toml"),
      `schema_version=1\n${fixtureToolTable}[markdown]\nwrap_width=120\n[compatibility]\nrequired=false\n[review]\nsigned_commits=true\n`,
    );
    writeFileSync(join(seed, "workbench/projects.toml"), '[[project]]\nid="demo"\npath="."\n');
    git(seed, "add", "workbench");
    git(seed, "commit", "-qm", "Published base");
  });
  const base = git(root, "rev-parse", "HEAD");
  const receiver = join(root, ".git", "receiver.git");
  if (trackingOnly) {
    git(root, "update-ref", "refs/remotes/origin/main", base);
  } else {
    git(root, "init", "--bare", "--quiet", receiver);
    git(root, "remote", "add", "origin", receiver);
    git(root, "push", "-q", "origin", "main");
  }
  return { root, base, receiver };
}

function generateSigningKey(context: TestContext, path: string): string {
  const { skip } = context;
  const generated = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path], { encoding: "utf8" });
  if ((generated.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") skip("OpenSSH is unavailable");
  expect(generated.status, generated.stderr).toBe(0);
  return path;
}

function signingFixture(
  context: TestContext,
  options: { format?: RefFormat; trackingOnly?: boolean; freshKey?: boolean } = {},
) {
  const { format, trackingOnly, freshKey } = options;
  const project = signingProject(format ? { format, context } : undefined, trackingOnly);
  const { root } = project;
  const signingKey = freshKey
    ? generateSigningKey(context, join(root, ".git", "signing-key"))
    : (sharedKey ??= generateSigningKey(
        context,
        join((keyDirectory ??= mkdtempSync(join(tmpdir(), "workbench-signing-key-"))), "signing-key"),
      ));
  const allowed = join(root, ".git", "allowed-signers");
  writeFileSync(allowed, `fixture ${readFileSync(signingKey + ".pub", "utf8")}`);
  const addSigner = () => {
    const other = generateSigningKey(context, join(root, ".git", "other-signing-key"));
    appendFileSync(allowed, `fixture ${readFileSync(other + ".pub", "utf8")}`);
    return other;
  };
  git(root, "config", "user.signingKey", signingKey);
  git(root, "config", "gpg.format", "ssh");
  git(root, "config", "gpg.ssh.program", "ssh-keygen");
  git(root, "config", "gpg.ssh.allowedSignersFile", allowed);
  return { ...project, signingKey, addSigner, allowed };
}

test("signing a merge preserves authors, reviewed tree contexts and local edits and qualifies a tag push", (context) => {
  const { root, base, receiver, allowed, signingKey, addSigner } = signingFixture(context);
  const other = addSigner();
  git(root, "switch", "-qc", "side");
  git(root, "config", "user.signingKey", other);
  git(
    root,
    "commit",
    "--allow-empty",
    "--gpg-sign",
    "--author=Other Author <other@example.invalid>",
    "-qm",
    "Side work",
  );
  const side = commitVersion(root, "HEAD");
  git(root, "config", "user.signingKey", signingKey);
  git(root, "switch", "-q", "main");
  git(root, "commit", "--allow-empty", "-qm", "Main work");
  git(root, "merge", "-q", "--no-ff", "-m", "Merge side work", "side");
  const merge = commitVersion(root, "HEAD"),
    review = reviewIdentity(proposedAgentReview(root, AgentReviewKind.Changes, { commit: merge.revision }));
  git(root, "tag", "-am", "Reviewed delivery", "delivery");
  const before = git(root, "rev-parse", "refs/tags/delivery");
  writeFileSync(join(root, "staged"), "Staged edits.\n");
  git(root, "add", "staged");
  writeFileSync(join(root, "staged"), "Pending edits.\n");
  const status = git(root, "status", "--porcelain"),
    index = git(root, "write-tree");
  expect(() => {
    checkPushSignatures(root, before, "0".repeat(base.length), receiver);
  }).toThrow(new RegExp(`Unsigned:[^\\n]*${merge.revision.slice(0, 12)}`));

  const result = signHistory(root, "refs/tags/delivery");
  expect(result).toMatchObject({ signed: 2, otherAuthors: 0, updated: ["refs/heads/main", "refs/tags/delivery"] });
  if (!result.recovery) throw new Error("Signing did not retain the original refs");
  const retained = commitVersion(root, "HEAD"),
    rewrittenSide = commitVersion(root, "side");
  expect(retained).toMatchObject({ tree: merge.tree, message: merge.message });
  expect(retained.parents[1]).toBe(rewrittenSide.revision);
  expect(rewrittenSide).toEqual(side);
  expect(reviewIdentity(proposedAgentReview(root, AgentReviewKind.Changes, { commit: retained.revision }))).toBe(
    review,
  );
  expect(git(root, "status", "--porcelain")).toBe(status);
  expect(git(root, "write-tree")).toBe(index);
  expect(gitRevision(receiver, "refs/heads/main")).toBe(base);
  expect(git(root, "rev-parse", `${result.recovery}/before-refs/refs/tags/delivery`)).toBe(before);
  const delivery = git(root, "rev-parse", "refs/tags/delivery");
  expect(() => {
    checkPushSignatures(root, delivery, "0".repeat(base.length), receiver);
  }).not.toThrow();
  const signers = readFileSync(allowed);
  writeFileSync(allowed, "");
  expect(() => {
    checkPushSignatures(root, delivery, "0".repeat(base.length), receiver);
  }).toThrow(/Invalid or untrusted:/);
  writeFileSync(allowed, signers);
  git(root, "push", "-q", "origin", "delivery");
  expect(gitRevision(receiver, "refs/tags/delivery")).toBe(delivery);
  expect(signHistory(root)).toEqual({ signed: 0, otherAuthors: 0, updated: [] });

  const outside = git(root, "commit-tree", `${base}^{tree}`, "-p", base, "-m", "Another delivery");
  git(root, "tag", "outside", outside);
  expect(signHistory(root, "outside")).toMatchObject({ signed: 1, updated: ["refs/tags/outside"] });
  expect(commitVersion(root, "outside")).toMatchObject({ parents: [base], signed: true });
  expect(gitRevision(root, "HEAD")).toBe(retained.revision);
});

test("signing your own work keeps a reparented commit from another author unsigned", (context) => {
  const { root, base, receiver } = signingFixture(context);
  const dated = spawnSync("git", ["-C", root, "commit", "--no-gpg-sign", "--allow-empty", "-qm", "Mine"], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_DATE: "1577836800 +0530", GIT_COMMITTER_DATE: "1577923200 -0400" },
  });
  expect(dated.status, dated.stderr).toBe(0);
  const original = commitVersion(root, "HEAD");
  git(root, "commit", "--allow-empty", "--author=Other Author <other@example.invalid>", "-qm", "Someone else's work");
  const other = commitVersion(root, "HEAD");
  expect(signHistory(root)).toMatchObject({ signed: 1, otherAuthors: 1 });
  const head = commitVersion(root, "HEAD"),
    [parent] = head.parents;
  if (!parent) throw new Error("Missing parent after signing");
  expect(parent).not.toBe(original.revision);
  expect(commitVersion(root, parent)).toMatchObject({
    parents: [base],
    author: original.author,
    committerDate: original.committerDate,
    signed: true,
  });
  expect(head).toMatchObject({
    author: other.author,
    committerDate: other.committerDate,
    tree: other.tree,
    message: other.message,
    signed: false,
  });
  expect(() => {
    checkPushSignatures(root, head.revision, base, receiver);
  }).toThrow(new RegExp(`Unsigned:[^\\n]*${head.revision.slice(0, 12)}`));
});

test("CI-only ancestry can be signed and still needs signatures when promoted", (context) => {
  const { root, base, receiver } = signingFixture(context);
  const config = join(root, "workbench/config.toml");
  writeFileSync(config, readFileSync(config, "utf8") + "tasks = true\n");
  git(root, "add", "workbench/config.toml");
  git(root, "commit", "-qm", "Introduce task review policy");
  const earlier = git(root, "rev-parse", "HEAD");
  writeFileSync(config, readFileSync(config, "utf8") + '\n[git.temporary_branch_prefixes]\norigin = ["ci/"]\n');
  git(root, "add", "workbench/config.toml");
  git(root, "commit", "-qm", "Configure CI branch policy");
  const unsigned = git(root, "rev-parse", "HEAD");
  git(root, "commit", "--allow-empty", "-qm", "Hosted probe");
  const diagnostic = git(root, "rev-parse", "HEAD");
  git(root, "push", "-q", "origin", "HEAD:refs/heads/ci/probe");
  git(root, "reset", "--hard", unsigned);
  git(root, "remote", "add", "mirror", receiver);
  git(root, "fetch", "mirror");

  for (const endpoint of [receiver, "origin", "mirror"])
    for (const revision of [unsigned, earlier]) {
      const zero = "0".repeat(base.length);
      const published = () => publishedReceiverCommits(root, endpoint, revision, zero);
      expect(() => {
        checkPushSignatures(root, revision, base, endpoint);
      }).toThrow(/Unsigned:/);
      expect(() => {
        checkPushSignatures(root, revision, zero, endpoint, published);
      }).toThrow(/Unsigned:/);
      expect(() => {
        checkAgentPush(root, revision, zero, published);
      }).toThrow(/review is required/i);
    }
  const options = { base, commit: earlier };
  const reviewed = proposedAgentReview(root, AgentReviewKind.Task, options);
  recordAgentReview(root, AgentReviewKind.Task, options, {
    expected: reviewIdentity(reviewed),
    summary: "Review the change against published main.",
    verification: "Receiver history uses the same baseline for the new branch.",
  });
  expect(() => {
    const zero = "0".repeat(base.length);
    checkAgentPush(root, earlier, zero, () => publishedReceiverCommits(root, receiver, earlier, zero));
  }).not.toThrow();
  expect(() => {
    const zero = "0".repeat(base.length);
    checkAgentPush(root, unsigned, zero, () => publishedReceiverCommits(root, receiver, unsigned, zero));
  }).toThrow(/review is required/i);
  const fork = join(root, ".git", "fork.git");
  git(root, "init", "--bare", "-q", fork);
  git(root, "remote", "add", "fork", fork);
  git(root, "push", "-q", "fork", "HEAD:refs/heads/ci/ordinary-on-fork");
  expect(publishedReceiverCommits(root, receiver, unsigned, base)).not.toContain(unsigned);
  expect(publishedReceiverCommits(root, fork, unsigned, base)).toContain(unsigned);
  git(root, "push", "-q", "fork", ":refs/heads/ci/ordinary-on-fork");
  git(root, "push", "-q", "origin", "HEAD:refs/heads/ci-ordinary");
  expect(signHistory(root).signed).toBe(0);
  git(root, "push", "-q", "origin", ":refs/heads/ci-ordinary");
  git(root, "tag", "shared-tag", unsigned);
  git(root, "push", "-q", "origin", "shared-tag");
  expect(signHistory(root).signed).toBe(0);
  git(root, "push", "-q", "origin", ":refs/tags/shared-tag");
  git(root, "tag", "-d", "shared-tag");

  expect(signHistory(root)).toMatchObject({ signed: 2, updated: ["refs/heads/main"] });
  const signed = commitVersion(root, "HEAD");
  expect(signed).toMatchObject({ signed: true, tree: commitVersion(root, unsigned).tree });
  expect(gitRevision(receiver, "refs/heads/ci/probe")).toBe(diagnostic);
  expect(() => {
    checkPushSignatures(root, signed.revision, base, receiver);
  }).not.toThrow();
});

test("receivers on separate SSH ports protect their own tracking branches", () => {
  const { root } = signingProject(undefined, true);
  git(root, "remote", "add", "staging", "ssh://git@forge.example:2222/team/repo.git");
  git(root, "remote", "add", "alias", "ssh://git@forge.example:2222/team/repo.git");
  git(root, "remote", "add", "production", "ssh://git@forge.example:22/team/repo.git");
  git(root, "update-ref", "refs/remotes/alias/ci/probe", "HEAD");
  git(root, "update-ref", "refs/remotes/production/ci/probe", "HEAD");
  git(root, "update-ref", "refs/remotes/alias/ci/ordinary", "HEAD");
  git(root, "config", "--replace-all", "remote.alias.fetch", "+refs/heads/ci/probe:refs/remotes/alias/ci/probe");
  git(root, "config", "--add", "remote.alias.fetch", "+refs/heads/release/current:refs/remotes/alias/ci/ordinary");
  const policy = receiverBranchPolicy(root, { staging: ["ci/"] }, ["staging", "alias", "production"]);
  expect(policy.temporaryTracking("refs/remotes/alias/ci/probe")).toBe(true);
  expect(policy.temporaryTracking("refs/remotes/production/ci/probe")).toBe(false);
  expect(policy.temporaryTracking("refs/remotes/alias/ci/ordinary")).toBe(false);
  git(root, "config", "--replace-all", "remote.alias.fetch", "+refs/heads/ci/*:refs/mirror/diagnostic-*");
  git(root, "config", "--add", "remote.alias.fetch", "^refs/heads/ci/excluded");
  git(root, "config", "--add", "remote.alias.fetch", "^refs/heads/ci/$&");
  git(root, "update-ref", "refs/mirror/diagnostic-probe", "HEAD");
  git(root, "update-ref", "refs/mirror/diagnostic-excluded", "HEAD");
  git(root, "update-ref", "refs/mirror/diagnostic-$&", "HEAD");
  const custom = receiverBranchPolicy(root, { staging: ["ci/"] }, ["staging", "alias", "production"]);
  expect(custom.temporaryTracking("refs/mirror/diagnostic-probe")).toBe(true);
  expect(custom.tracked.map(({ ref }) => ref)).toContain("refs/mirror/diagnostic-probe");
  expect(custom.tracked.map(({ ref }) => ref)).not.toContain("refs/mirror/diagnostic-excluded");
  expect(custom.tracked.map(({ ref }) => ref)).not.toContain("refs/mirror/diagnostic-$&");
});

test("retiring a temporary prefix requires clearing live branches at its receiver", () => {
  const { root, receiver } = signingProject();
  const path = join(root, "workbench/config.toml");
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original + '\n[git.temporary_branch_prefixes]\norigin = ["ci/"]\n');
  git(root, "commit", "-qam", "Configure diagnostics");
  const previous = git(root, "rev-parse", "HEAD");
  writeFileSync(path, original);
  git(root, "commit", "-qam", "Retire diagnostics");
  const commit = git(root, "rev-parse", "HEAD");
  const remoteRef = "refs/heads/main";
  const diagnostic = "refs/heads/ci/probe";
  const changes = [{ previous, commit, remoteRef }];
  const live = () => [{ ref: diagnostic, object: previous }];
  expect(() => {
    confirmTemporaryRetirement(root, receiver, changes, [remoteRef], live);
  }).toThrow(/Delete or publish/);
  expect(() => {
    confirmTemporaryRetirement(root, receiver, changes, [remoteRef, diagnostic], live);
  }).not.toThrow();
});

test("receiver advertisements are stable for one push and refreshed for a later push", () => {
  const { root, receiver } = signingProject();
  const observations = join(root, ".git", "observations");
  mkdirSync(observations, { recursive: true });
  vi.stubEnv("WORKBENCH_PUSH_OBSERVATIONS", observations);
  const initial = advertisedReceiverRefs(root, receiver);
  git(root, "push", "--no-verify", "-q", "origin", "HEAD:refs/heads/ordinary");
  expect(advertisedReceiverRefs(root, receiver)).toBe(initial);
  vi.stubEnv("WORKBENCH_PUSH_OBSERVATIONS", undefined);
  expect(advertisedReceiverRefs(root, receiver)).toContain("refs/heads/ordinary");
});

test("signing refuses to replace another contributor's signature and keeps all live refs", (context) => {
  const { root, addSigner, signingKey } = signingFixture(context, { trackingOnly: true });
  git(root, "commit", "--allow-empty", "-qm", "Unsigned parent");
  const parent = git(root, "rev-parse", "HEAD");
  git(root, "config", "user.signingKey", addSigner());
  git(root, "commit", "--allow-empty", "--gpg-sign", "-qm", "A signed successor");
  const head = git(root, "rev-parse", "HEAD"),
    signer = verifiedSignatureKey(root, "commit", head);
  git(root, "tag", "topic", parent);
  git(root, "config", "user.signingKey", signingKey);
  expect(() => signHistory(root)).toThrow(/another signing key/);
  expect(git(root, "rev-parse", "HEAD")).toBe(head);
  expect(git(root, "rev-parse", "topic")).toBe(parent);
  expect(verifiedSignatureKey(root, "commit", head)).toBe(signer);
});

test.for(["SSH", "OpenPGP"] as const)(
  "%s signs rebased, amended, and cherry-picked commits without changing their dates or trees",
  (format, context) => {
    const { root, base, receiver } = format === "SSH" ? signingFixture(context) : signingProject();
    const home =
      format === "OpenPGP" ? mkdtempSync(join(process.platform === "darwin" ? "/tmp" : tmpdir(), "wb-gpg-")) : "";
    const primaryCreated = 1577836800;
    const signingKeyCreated = 1577923200;
    try {
      if (format === "OpenPGP") {
        temporary.push(home);
        vi.stubEnv("GNUPGHOME", home);
        const agent = spawnSync("gpgconf", ["--launch", "gpg-agent"], { encoding: "utf8", timeout: 5000 });
        expect(
          agent.status,
          `OpenPGP signing tests require GnuPG with a working agent: ${agent.error?.message ?? agent.stderr}`,
        ).toBe(0);
        const generate = (seconds: number, ...args: string[]) =>
          spawnSync(
            "gpg",
            [
              "--batch",
              "--faked-system-time",
              `${String(seconds)}!`,
              "--pinentry-mode",
              "loopback",
              "--passphrase",
              "",
              ...args,
            ],
            { encoding: "utf8", timeout: 15000 },
          );
        const key = generate(
          primaryCreated,
          "--quick-generate-key",
          "Fixture <fixture@example.invalid>",
          "ed25519",
          "cert",
          "0",
        );
        expect(key.status, key.stderr).toBe(0);
        const listing = spawnSync("gpg", ["--batch", "--with-colons", "--list-keys", "fixture@example.invalid"], {
          encoding: "utf8",
          timeout: 5000,
        });
        expect(listing.status, listing.stderr).toBe(0);
        const primary = listing.stdout
          .split("\n")
          .find((row) => row.startsWith("fpr:"))
          ?.split(":")[9];
        if (!primary) throw new Error("Missing fixture certificate fingerprint");
        const subkey = generate(signingKeyCreated, "--quick-add-key", primary, "ed25519", "sign", "0");
        expect(subkey.status, subkey.stderr).toBe(0);
        git(root, "config", "gpg.format", "openpgp");
        git(root, "config", "gpg.openpgp.program", "gpg");
        git(root, "config", "user.signingKey", "fixture@example.invalid");
      }

      git(root, "switch", "-qc", "topic");
      writeFileSync(join(root, "topic.txt"), "Topic changes\n");
      git(root, "add", "topic.txt");
      git(root, "commit", "--gpg-sign", "-qm", "Topic change");
      const signer = verifiedSignatureKey(root, "commit", git(root, "rev-parse", "HEAD"));
      git(root, "switch", "-q", "main");
      git(root, "commit", "--allow-empty", "-qm", "New base");
      git(root, "push", "-q", "origin", "main");
      const published = git(root, "rev-parse", "main");
      git(root, "switch", "-q", "topic");
      git(root, "rebase", "main");

      const sign = () => {
        const before = commitVersion(root, "HEAD");
        expect(before.signed).toBe(false);
        expect(() => {
          checkPushSignatures(root, before.revision, base, receiver);
        }).toThrow(/Unsigned:/);
        expect(signHistory(root).signed).toBe(1);
        const after = commitVersion(root, "HEAD");
        expect(after).toEqual({ ...before, revision: after.revision, signed: true });
        expect(after.revision).not.toBe(before.revision);
        expect(verifiedSignatureKey(root, "commit", after.revision)).toBe(signer);
        checkPushSignatures(root, after.revision, base, receiver);
      };
      sign();

      git(root, "commit", "--amend", "-qm", "Amended change");
      sign();

      git(root, "switch", "-qc", "source", "main");
      writeFileSync(join(root, "pick.txt"), "Picked changes\n");
      git(root, "add", "pick.txt");
      git(root, "commit", "--gpg-sign", "-qm", "Work to pick");
      git(root, "switch", "-q", "topic");
      git(root, "cherry-pick", "source");
      sign();
      expect(gitRevision(receiver, "refs/heads/main")).toBe(published);

      if (format === "OpenPGP") {
        const authored = [primaryCreated, signingKeyCreated + 86400];
        for (const seconds of authored) {
          const dated = spawnSync(
            "git",
            ["-C", root, "commit", "--no-gpg-sign", "--allow-empty", "-qm", "Dated work"],
            {
              encoding: "utf8",
              env: {
                ...process.env,
                GIT_AUTHOR_DATE: `${String(seconds)} +0530`,
                GIT_COMMITTER_DATE: "1578096000 -0400",
              },
            },
          );
          expect(dated.status, dated.stderr).toBe(0);
        }
        // Reproduce GnuPG crossing a second boundary without making this test depend on timing.
        const target = signingKeyCreated + 86400;
        const rollover = join(home, "clock-advanced");
        const wrapper = join(home, "gpg");
        writeFileSync(
          wrapper,
          `#!/bin/sh
if [ "$1" = "--faked-system-time" ] && [ "$2" = "${String(target)}!" ] && [ ! -f "$GNUPGHOME/clock-advanced" ]; then
  touch "$GNUPGHOME/clock-advanced"
  shift 2
  exec gpg --faked-system-time "${String(target + 1)}!" "$@"
fi
exec gpg "$@"
`,
          { mode: 0o755 },
        );
        if (process.platform !== "win32") git(root, "config", "gpg.openpgp.program", wrapper);
        const clock = vi.spyOn(Date, "now").mockImplementation(() => (target + Number(existsSync(rollover))) * 1000);
        try {
          expect(signHistory(root).signed).toBe(2);
          if (process.platform !== "win32") expect(existsSync(rollover)).toBe(true);
        } finally {
          clock.mockRestore();
        }
        for (const [index, revision] of ["HEAD^", "HEAD"].entries()) {
          const verification = spawnSync("git", ["-C", root, "verify-commit", "--raw", revision], {
            encoding: "utf8",
          });
          expect(verification.status, verification.stderr).toBe(0);
          const [, keyUsed, seconds] = /\[GNUPG:\] VALIDSIG (\S+) \S+ (\d+)\b/.exec(verification.stderr) ?? [];
          expect(keyUsed).toBe(signer);
          expect(Number(seconds)).toBe(Math.max(authored[index] ?? 0, signingKeyCreated));
          expect(commitVersion(root, revision)).toMatchObject({
            author: `Fixture <fixture@example.invalid> ${String(authored[index])} +0530`,
            committerDate: "1578096000 -0400",
          });
        }
      }
    } finally {
      if (format === "OpenPGP") spawnSync("gpgconf", ["--homedir", home, "--kill", "gpg-agent"], { timeout: 5000 });
    }
  },
);

function signingCLIEnvironment(root: string) {
  const env = {
    ...process.env,
    LC_ALL: "C",
    NO_COLOR: "1",
    SHELL: "/bin/sh",
    SSH_ASKPASS_REQUIRE: "never",
    SSH_AUTH_SOCK: "",
    WORKBENCH_TEST_NODE: process.execPath,
    WORKBENCH_TEST_CLI: join(distribution, "bin/workbench.mjs"),
    WORKBENCH_DISTRIBUTION_ROOT: distribution,
    WORKBENCH_PROJECT_ROOT: root,
    WORKBENCH_LOCAL_CONFIG_ROOT: root,
    WORKBENCH_CONFIG_HOME: join(root, ".git", "configuration"),
    WORKBENCH_STATE_HOME: join(root, ".git", "state"),
    WORKBENCH_DATA_HOME: join(root, ".git", "data"),
    WORKBENCH_EPHEMERAL_CHECKOUT: "1",
  };
  isolateFixtureGit(env);
  return env;
}

function signInTerminal(root: string, reply?: () => string) {
  return new Promise<{ code: number | null; output: string; prompted: boolean }>((resolve, reject) => {
    const child = spawn(
      "script",
      [
        "--quiet",
        "--return",
        "--flush",
        "--echo",
        "never",
        "--command",
        'exec "$WORKBENCH_TEST_NODE" "$WORKBENCH_TEST_CLI" sign',
        "/dev/null",
      ],
      { cwd: root, env: signingCLIEnvironment(root), signal: AbortSignal.timeout(15_000) },
    );
    let output = "";
    let prompted = false;
    let failure: Error | undefined;
    child.stdout.setEncoding("utf8").on("data", (text: string) => {
      output += text;
      if (prompted || !/enter passphrase/i.test(output)) return;
      prompted = true;
      try {
        if (reply) child.stdin.write(reply());
      } catch (error) {
        failure = new Error("Could not answer the signing prompt", { cause: error });
        child.kill();
      }
    });
    child.stderr.setEncoding("utf8").on("data", (text: string) => {
      output += text;
    });
    child.stdin.once("error", (error) => {
      failure ??= error;
    });
    child.once("error", (error) => {
      failure ??= error;
    });
    child.once("close", (code) => {
      if (failure) reject(failure);
      else if (code === null) reject(new Error("The signing terminal did not finish", { cause: output }));
      else resolve({ code, output, prompted });
    });
  });
}

test.skipIf(process.platform !== "linux")(
  "the signing command prompts in a terminal and preserves refs on cancellation, signer failure, or concurrent work",
  async (context) => {
    const terminal = spawnSync("script", ["--version"], { encoding: "utf8" });
    if ((terminal.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT")
      context.skip("The util-linux terminal runner is unavailable");
    expect(terminal.status, terminal.stderr).toBe(0);
    expect(terminal.stdout).toContain("util-linux");
    const { root, signingKey } = signingFixture(context, { trackingOnly: true, freshKey: true });
    const env = signingCLIEnvironment(root);
    const registration = spawnSync(process.execPath, [env.WORKBENCH_TEST_CLI, "project", "add", root], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(registration.status, registration.stderr).toBe(0);
    const passphrase = "disposable-workbench-fixture";
    const encrypted = spawnSync("ssh-keygen", ["-q", "-p", "-P", "", "-N", passphrase, "-f", signingKey], {
      encoding: "utf8",
    });
    expect(encrypted.status, encrypted.stderr).toBe(0);
    git(root, "commit", "--allow-empty", "-qm", "Unsigned work");
    const before = commitVersion(root, "HEAD");
    const recoveryRefs = () => git(root, "for-each-ref", "--format=%(refname)", "refs/workbench/recovery");
    const originalRecovery = recoveryRefs();

    const canceled = await signInTerminal(root, () => "\x03");
    expect(canceled.prompted, canceled.output).toBe(true);
    expect(canceled.code, canceled.output).not.toBe(0);
    expect(gitRevision(root, "HEAD")).toBe(before.revision);
    expect(recoveryRefs()).toBe(originalRecovery);

    git(root, "config", "gpg.ssh.program", join(root, ".git", "missing-signer"));
    const failed = await signInTerminal(root);
    expect(failed.prompted, failed.output).toBe(false);
    expect(failed.code, failed.output).not.toBe(0);
    expect(gitRevision(root, "HEAD")).toBe(before.revision);
    expect(recoveryRefs()).toBe(originalRecovery);

    git(root, "config", "gpg.ssh.program", "ssh-keygen");
    const concurrent = await signInTerminal(root, () => {
      git(root, "branch", "other-work", before.revision);
      return passphrase + "\n";
    });
    expect(concurrent.prompted, concurrent.output).toBe(true);
    expect(concurrent.code, concurrent.output).not.toBe(0);
    expect(concurrent.output).toMatch(/references changed during signing/i);
    expect(gitRevision(root, "HEAD")).toBe(before.revision);
    expect(gitRevision(root, "other-work")).toBe(before.revision);
    expect(recoveryRefs()).toBe(originalRecovery);

    git(root, "branch", "-D", "other-work");
    const signed = await signInTerminal(root, () => passphrase + "\n");
    expect(signed.prompted, signed.output).toBe(true);
    expect(signed.code, signed.output).toBe(0);
    expect(signed.output).not.toContain(passphrase);
    const after = commitVersion(root, "HEAD");
    expect(after.revision).not.toBe(before.revision);
    expect(after).toEqual({ ...before, revision: after.revision, signed: true });
    expect(git(root, "log", "-1", "--format=%G?")).toBe("G");
  },
  45_000,
);

test.for(recoveryCases)(
  "signing resumes from the linked checkout with %s refs interrupted %s",
  ([format, stage], context) => {
    const { root, receiver, base, signingKey } = signingFixture(context, { format });
    git(root, "commit", "--allow-empty", "-qm", "Prepare a signed delivery");
    const linked = linkedCheckout(root, "shared");
    git(root, "tag", "-am", "Original annotation", "recovery-test");
    writeFileSync(join(linked, "notes.txt"), "Uncommitted notes.\n");
    git(linked, "add", "notes.txt");
    writeFileSync(join(linked, "notes.txt"), "Also unstaged notes.\n");
    const staged = git(linked, "write-tree"),
      status = git(linked, "status", "--porcelain");
    const stop = stopBeforeRefActivation(root);
    expect(() => signHistory(root)).toThrow(refActivationInterrupted);
    const moves = preparedMoves(root, "signing");
    expect(moves.map(({ name }) => name)).toEqual(["refs/heads/main", "refs/heads/shared", "refs/tags/recovery-test"]);
    for (const { name, before } of moves) expect(git(root, "rev-parse", name)).toBe(before);
    const backup = git(root, "for-each-ref", "--format=%(refname)", "refs/workbench/recovery").split("\n")[0];
    if (!backup) throw new Error("Missing recovery reference");
    expect(() => {
      removeRecoveryReference(root, backup, git(root, "rev-parse", backup));
    }).toThrow(/pending repository recovery/);
    stop();
    applyInterruptedMoves(root, moves, stage);
    git(root, "reflog", "expire", "--expire=now", "--all");
    git(root, "gc", "--prune=now");
    git(root, "config", "user.signingKey", join(root, "no-such-private-key"));

    const messages: string[] = [],
      unsubscribe = subscribeDiagnostics(({ message }) => {
        if (message) messages.push(message);
      });
    try {
      expect(signHistory(linked)).toMatchObject({ signed: 1 });
      expect(resumePreparedSigning(linked)).toBeUndefined();
    } finally {
      unsubscribe();
    }
    expect(messages.filter((message) => message.includes("reftable"))).toHaveLength(stage === "partial" ? 1 : 0);
    for (const { name, after } of moves) expect(git(root, "rev-parse", name)).toBe(after);
    expect(git(linked, "write-tree")).toBe(staged);
    expect(git(linked, "status", "--porcelain")).toBe(status);
    expect(gitRevision(receiver, "refs/heads/main")).toBe(base);
    expect(git(root, "for-each-ref", "--format=%(contents:subject)", "refs/tags/recovery-test")).toBe(
      "Original annotation",
    );
    expect(verifiedSignatureKey(root, "commit", "HEAD")).toBe(git(root, "show", "-s", "--format=%GF", "HEAD"));
    git(root, "config", "user.signingKey", signingKey);
    expect(signHistory(linked)).toMatchObject({ signed: 0 });
  },
);

test.for(["files", "reftable"] as const)(
  "signing recovery on %s preserves a missing, unexpected, or symbolic ref and both histories",
  (format, context) => {
    const { root, base } = signingFixture(context, { format });
    git(root, "commit", "--allow-empty", "-qm", "Keep this work safe");
    git(root, "branch", "shared");
    git(root, "tag", "recovery-test");
    const stop = stopBeforeRefActivation(root);
    expect(() => signHistory(root)).toThrow(refActivationInterrupted);
    stop();
    const moves = preparedMoves(root, "signing"),
      main = moves.find(({ name }) => name === "refs/heads/main");
    if (!main) throw new Error("Missing prepared main branch");
    const shared = "refs/heads/shared";

    git(root, "update-ref", "-d", shared);
    expect(() => signHistory(root)).toThrow(/refs\/heads\/shared was deleted/);
    expect(gitRevision(root, shared)).toBeUndefined();
    git(root, "update-ref", shared, base);
    expect(() => signHistory(root)).toThrow(/refs\/heads\/shared changed/);
    expect(gitRevision(root, shared)).toBe(base);
    git(root, "symbolic-ref", shared, main.name);
    expect(() => signHistory(root)).toThrow(/refs\/heads\/shared changed/);
    expect(git(root, "symbolic-ref", shared)).toBe(main.name);
    expect(gitRevision(root, main.name)).toBe(main.before);
    expect(git(root, "cat-file", "-t", main.after)).toBe("commit");
    git(root, "update-ref", "--no-deref", shared, main.before);
    expect(git(root, "for-each-ref", "--format=%(symref)", shared)).toBe("");
    git(root, "push", "-q", "origin", "main:originated");
    expect(() => signHistory(root)).toThrow(/Preserve published history/);
    expect(gitRevision(root, main.name)).toBe(main.before);
  },
);
