import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeOwnedTree } from "../../src/core/runtime/owned-scratch.mjs";

export function publisherSigningFixture(root: string) {
  for (const tool of ["gpg", "gpgconf", "gpg-agent"]) {
    const result = spawnSync(tool, ["--version"], { encoding: "utf8", timeout: 5_000 });
    if (result.status !== 0)
      throw new Error(`Publisher signing tests require GnuPG with ${tool} on PATH`, {
        cause: result.error ?? result.stderr.trim(),
      });
  }
  // macOS places TMPDIR deep under /var/folders, where GnuPG's socket paths may exceed sockaddr_un.
  const temporary = process.platform === "darwin" ? "/tmp" : tmpdir();
  const home = mkdtempSync(join(realpathSync.native(temporary), "wb-gpg-"));
  const finish = () => {
    // This home is private to the fixture. Stop its keybox and agent before removing the directory.
    spawnSync("gpgconf", ["--homedir", home, "--kill", "all"], { timeout: 5_000 });
    // A successful shutdown request can return before Windows releases the services' directory handles.
    if (process.platform === "win32") rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    else removeOwnedTree(home);
  };
  const gpg = (...args: string[]) =>
    execFileSync("gpg", ["--homedir", home, "--batch", "--pinentry-mode", "loopback", "--passphrase", "", ...args], {
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 15_000,
    });
  try {
    const agent = spawnSync("gpgconf", ["--homedir", home, "--launch", "gpg-agent"], {
      encoding: "utf8",
      timeout: 5_000,
    });
    if (agent.status !== 0)
      throw new Error("Could not start the test GnuPG agent", { cause: agent.error ?? agent.stderr.trim() });
    const identity = "Local release test <test@example.invalid>";
    gpg("--quick-generate-key", identity, "ed25519", "cert", "0");
    const fingerprints = () =>
      gpg("--with-colons", "--list-keys", identity)
        .toString()
        .split("\n")
        .flatMap((line) => (line.startsWith("fpr:") ? [line.split(":")[9]] : []));
    const [primary] = fingerprints();
    if (!primary) throw new Error("Fixture primary fingerprint is missing");
    for (let index = 0; index < 2; index++) gpg("--quick-add-key", primary, "ed25519", "sign", "0");
    const [, release, toolchain] = fingerprints();
    if (!release || !toolchain) throw new Error("Fixture signing subkeys are missing");
    mkdirSync(join(root, "workbench"), { recursive: true });
    writeFileSync(join(root, "workbench/publisher.asc"), gpg("--armor", "--export", primary));
    writeFileSync(
      join(root, "workbench/artifact-signing.toml"),
      `certificate = "workbench/publisher.asc"\nprimary = "${primary}"\nrelease = "${release}"\ntoolchain = "${toolchain}"\n`,
    );
    return {
      home,
      finish,
      sign(file: string, signature: string, role: "release" | "toolchain" = "release") {
        gpg(
          "--local-user",
          `${role === "release" ? release : toolchain}!`,
          "--output",
          signature,
          "--detach-sign",
          file,
        );
        return readFileSync(signature);
      },
    };
  } catch (error) {
    finish();
    throw error;
  }
}
