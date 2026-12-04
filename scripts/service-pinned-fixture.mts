import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";

// Both accounts use the same test pin, which is distinct from the service executable.
const repository = "https://workbench.invalid/service-fixture.git";
const revision = createHash("sha256").update(repository).digest("hex").slice(0, 40);
const identity = createHash("sha256").update(`git+${repository}#${revision}`).digest("hex");

function prepare(distribution: string, cache: string, project: string, archiveDigest: string, git: string): string {
  assert.match(archiveDigest, /^[a-f0-9]{64}$/);
  const installation = join(cache, "toolchains/workbench", revision, `${process.platform}-${process.arch}`, identity);
  mkdirSync(installation, { recursive: true, mode: 0o700 });
  // The native harness verifies the archive before extraction. Seed a synthetic
  // pin using those same runtime bytes so this case isolates service routing.
  for (const path of ["bin", "bundle", "languages", "package.json"])
    cpSync(join(distribution, path), join(installation, path), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  writeFileSync(
    join(installation, ".workbench-release.json"),
    JSON.stringify({ version: 1, identity, bytes: 0, sha256: archiveDigest, sourceBuild: true }) + "\n",
    { flag: "wx" },
  );
  writeFileSync(join(installation, ".workbench-artifact"), identity + "\n", { flag: "wx" });
  writeFileSync(
    join(installation, "workbench-source.json"),
    JSON.stringify({ schema_version: 1, repository, revision }) + "\n",
    { flag: "wx" },
  );
  writeFileSync(
    join(project, "workbench/config.toml"),
    `schema_version = 1\n[tool]\nrepository = "${repository}"\nrevision = "${revision}"\n[compatibility]\nrequired = false\n[markdown]\nwrap_width = 100\n`,
    { flag: "wx" },
  );
  writeFileSync(join(project, "workbench/CHARTER.md"), "# Charter\n\nQualify pinned service routing.\n", {
    flag: "wx",
  });
  const runGit = (args: string[]) =>
    execFileSync(git, ["-C", project, "-c", "core.hooksPath=.git/no-hooks", ...args], { stdio: "ignore" });
  runGit(["init", "-q"]);
  runGit(["add", "workbench"]);
  runGit([
    "-c",
    "user.name=Qualification",
    "-c",
    "user.email=qualification@example.invalid",
    "-c",
    "commit.gpgSign=false",
    "commit",
    "-qm",
    "Baseline",
  ]);
  return join(installation, "bundle/main.cjs");
}

interface Account {
  authorization: string;
  executable: string;
  uid?: string;
}

function assertPosixWorkers(accounts: Account[]): void {
  const processes = execFileSync("sudo", ["-n", "ps", "-ww", "-axo", "pid=,uid=,args="], { encoding: "utf8" });
  const pids = accounts.map(({ executable, uid }) => {
    const workers = processes.split("\n").flatMap((line) => {
      const row = /^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
      return row?.[3]?.includes(`${executable} web-pinned `) ? [row] : [];
    });
    assert.equal(workers.length, 1, "Expected one pinned process for this account's installation");
    assert.equal(workers[0]?.[2], uid, "The pinned process must run under the account's OS identity");
    return workers[0]?.[1];
  });
  assert.equal(new Set(pids).size, 2, "Accounts must have separate pinned worker processes");
}

async function verify(origin: string, accounts: Account[]): Promise<void> {
  assert.equal(accounts.length, 2);
  const listener = new URL(origin);
  assert.equal(listener.origin, origin);
  assert.equal(listener.protocol, "http:");
  assert.equal(listener.hostname, "127.0.0.1");
  const activity = new AbortController();
  const browse = (account: Account, path: string) =>
    fetch(origin + path, {
      headers: { authorization: account.authorization, connection: "close" },
      redirect: "manual",
      signal: AbortSignal.any([activity.signal, AbortSignal.timeout(20_000)]),
    });
  try {
    // The Linux service fixture uses a two-second account idle timeout.
    await Promise.all(
      accounts.map(async (account) => {
        const events = await browse(account, "/events");
        assert.equal(events.status, 200);
        assert.equal(events.headers.get("content-type"), "text/event-stream");
      }),
    );
    const projects = await Promise.all(
      accounts.map(async (account) => {
        const dashboard = await browse(account, "/projects");
        assert.equal(dashboard.status, 200);
        const html = await dashboard.text();
        const paths = new Set(Array.from(html.matchAll(/href="(\/projects\/[a-f0-9]{24}\/)"/g), (match) => match[1]));
        assert.equal(paths.size, 1, "The account dashboard must list only its own fixture project");
        const [path] = paths;
        assert.ok(path);
        const mount = path + `_release/${identity}/`;
        const entry = await browse(account, path);
        assert.equal(entry.status, 303);
        assert.equal(entry.headers.get("location"), mount, "The project must select the installed test revision");
        await entry.arrayBuffer();
        const page = await browse(account, mount);
        const body = await page.text();
        assert.equal(page.status, 200, `Pinned project request failed: ${body.slice(0, 400)}`);
        assert.ok(new URL(page.url).pathname.startsWith(mount));
        const stylesheet = /href="([^"]+\/assets\/style\.css[^"]*)"/.exec(body)?.[1] ?? "";
        assert.ok(stylesheet.startsWith(mount), "The project must load assets from its pinned worker");
        const css = await browse(account, stylesheet.replaceAll("&amp;", "&"));
        assert.equal(css.status, 200);
        assert.match(css.headers.get("content-type") ?? "", /^text\/css\b/);
        assert.ok((await css.text()).length);
        return { path, mount };
      }),
    );
    if (process.platform !== "win32") assertPosixWorkers(accounts);
    assert.notEqual(projects[0]?.path, projects[1]?.path);
    await Promise.all(
      accounts.map(async (account, index) => {
        const other = projects[1 - index];
        assert.ok(other);
        for (const path of [other.path, other.mount]) {
          const denied = await browse(account, path);
          assert.equal(denied.status, 404, "Another account's project must remain inaccessible");
          await denied.arrayBuffer();
        }
      }),
    );
  } finally {
    activity.abort();
  }
  console.log("Verified shared-service access to the same pinned release from two isolated accounts.");
}

const [operation, ...args] = process.argv.slice(2);
if (operation === "prepare" && (args.length === 4 || args.length === 5)) {
  const [distribution, cache, project, digest, git = "git"] = args;
  assert.ok(distribution && cache && project && digest);
  console.log(prepare(distribution, cache, project, digest, git));
} else if (operation === "verify" && args.length === 1 && args[0]) {
  await verify(args[0], JSON.parse(await text(process.stdin)) as Account[]);
} else {
  throw new Error("Use service-pinned-fixture.mts prepare DISTRIBUTION CACHE PROJECT DIGEST or verify ORIGIN");
}
