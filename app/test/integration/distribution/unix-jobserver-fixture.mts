import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const deadline = AbortSignal.timeout(90000);

async function waitFor(condition: () => boolean, subject: string) {
  try {
    while (!condition()) await delay(25, undefined, { signal: deadline });
  } catch (cause) {
    throw new Error(`Waiting for ${subject} exceeded the native jobserver fixture deadline`, { cause });
  }
}

if (process.argv[2] === "command") {
  const [, , , started, finish, network] = process.argv;
  assert(started && finish);
  if (network === "offline") {
    const interfaces = Object.values(networkInterfaces()).flat();
    assert(interfaces.length && interfaces.every((address) => address?.internal), "check must have only loopback");
  }
  writeFileSync(started, "", { flag: "wx" });
  await waitFor(() => existsSync(finish), "the owned test command to finish");
} else {
  const [, , runtime, launcher, pinPath, firstHome, firstUid, firstGid, secondHome, secondUid, secondGid] =
    process.argv;
  assert(runtime && launcher && pinPath && firstHome && firstUid && firstGid && secondHome && secondUid && secondGid);
  const pin = JSON.parse(readFileSync(pinPath, "utf8")) as { repository: string; revision: string };
  const socket = lstatSync(join(runtime, "jobs.sock"), { bigint: true });
  const endpoint = `${String(socket.dev)}:${String(socket.ino)}`;
  const receipts = join(runtime, "job-leases");
  const markers = join(runtime, "test-job-markers");
  mkdirSync(markers, { mode: 0o700 });
  chmodSync(markers, 0o1777);
  const clients: ReturnType<typeof spawn>[] = [];
  const launch = (label: string, key: string, home: string, uid: string, gid: string, gate?: "direct" | "hook") => {
    const started = join(markers, `${label}.started`);
    const finish = join(markers, `${label}.finish`);
    const options = {
      uid: Number(uid),
      gid: Number(gid),
      cwd: home,
      env: {
        HOME: home,
        PATH: [dirname(process.execPath), dirname(launcher), "/usr/bin", "/bin"].join(":"),
        WORKBENCH_DATA_HOME: join(home, "jobserver-data"),
        WORKBENCH_STATE_HOME: join(home, "jobserver-state"),
        WORKBENCH_SYSTEM_RUNTIME_DIRECTORY: runtime,
      },
    };
    const command = [process.execPath, import.meta.filename, "command", started, finish];
    let args = ["admitted-check", endpoint, key.repeat(64), "--", ...command];
    if (gate) {
      const project = join(home, label + "-project");
      const records = join(project, "workbench");
      for (const path of [project, records]) {
        mkdirSync(path, { mode: 0o755 });
        chownSync(path, options.uid, options.gid);
      }
      const configuration = `schema_version = 1
[tool]
repository = ${JSON.stringify(pin.repository)}
revision = ${JSON.stringify(pin.revision)}
[markdown]
wrap_width = 120
[compatibility]
required = false
[review]
changes = false
[citations]
library_dir = "library/citations"

[[check]]
name = "Offline check"
role = "test"
command = ${JSON.stringify([...command, "offline"])}
`;
      for (const [name, contents] of [
        ["projects.toml", '[[project]]\nid="offline"\npath="."\n'],
        ["config.toml", configuration],
      ] as const) {
        const path = join(records, name);
        writeFileSync(path, contents, { mode: 0o600 });
        chownSync(path, options.uid, options.gid);
      }
      options.cwd = project;
      const registered = spawnSync(process.execPath, [launcher, "project", "add", project], {
        ...options,
        encoding: "utf8",
        timeout: 15000,
      });
      assert.equal(registered.status, 0, registered.stderr);
      args = [
        "check",
        "--plain",
        "--verbose",
        "--environment",
        "native",
        "--stage",
        "commit",
        "--role",
        "test",
        "--no-cache",
      ];
    }
    let executable = process.execPath;
    if (gate === "hook") {
      // Exercise the shipped staged hook under an ordinary UID. A direct check does
      // not enter the optional outer user namespace where ownership used to change.
      const run = (program: string, ...parameters: string[]) => {
        const result = spawnSync(program, parameters, { ...options, encoding: "utf8", timeout: 15000 });
        assert.equal(result.status, 0, result.stderr + result.stdout);
      };
      const dist = dirname(pinPath);
      run("git", "init", "--quiet");
      run("cp", join(dist, "app/resources/verification/CHARTER.md"), "workbench/CHARTER.md");
      run("git", "add", "workbench/CHARTER.md");
      run(
        "git",
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.org",
        "commit",
        "-qm",
        "Initialize fixture charter",
      );
      run("cp", "-R", join(dist, ".githooks"), ".githooks");
      run(process.execPath, launcher, "sync");
      run("git", "add", ".");
      executable = "git";
      args = ["-c", "core.hooksPath=.githooks", "hook", "run", "pre-commit"];
    } else args = [launcher, ...args];
    const child = spawn(executable, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    clients.push(child);
    const closed = once(child, "close");
    let diagnostics = "";
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (text: string) => {
        diagnostics = (diagnostics + text).slice(-8192);
      });
    const wait = (condition: () => boolean, subject: string) =>
      Promise.race([
        waitFor(condition, subject),
        closed.then(([code, signal]) => {
          throw new Error(
            `${label} launcher exited before ${subject} (status ${String(code ?? signal)}): ${diagnostics}`,
          );
        }),
      ]);
    return { child, closed, started, finish, wait, diagnostics: () => diagnostics };
  };

  try {
    const first = launch("first", "a", firstHome, firstUid, firstGid);
    await first.wait(() => existsSync(first.started), "the first account to start a check");
    assert.equal(lstatSync(first.started).uid, Number(firstUid));
    const cancelled = launch("cancelled", "d", secondHome, secondUid, secondGid);
    await cancelled.wait(() => cancelled.diagnostics().includes("job limit"), "the cancellable request to queue");
    cancelled.child.kill("SIGKILL");
    assert.deepEqual(await cancelled.closed, [null, "SIGKILL"]);
    assert.equal(existsSync(cancelled.started), false);
    assert.equal(readdirSync(receipts).length, 1);
    const second = launch("second", "b", secondHome, secondUid, secondGid, "direct");
    await second.wait(() => second.diagnostics().includes("job limit"), "the second account to wait on the shared cap");
    assert.equal(existsSync(second.started), false);
    assert.equal(readdirSync(receipts).length, 1);
    first.child.kill("SIGKILL");
    assert.deepEqual(await first.closed, [null, "SIGKILL"]);
    assert.equal(existsSync(second.started), false);
    assert.equal(readdirSync(receipts).length, 1);
    writeFileSync(first.finish, "");
    await second.wait(() => existsSync(second.started), "the second account to acquire the recovered slot");
    assert.equal(existsSync(cancelled.started), false);
    assert.equal(lstatSync(second.started).uid, Number(secondUid));
    writeFileSync(second.finish, "");
    assert.deepEqual(await second.closed, [0, null], second.diagnostics());
    await waitFor(() => readdirSync(receipts).length === 0, "the service to release both leases");
    if (process.platform === "linux") {
      const hook = launch("staged", "c", secondHome, secondUid, secondGid, "hook");
      await hook.wait(() => existsSync(hook.started), "the staged hook to acquire a service slot");
      assert.equal(readdirSync(receipts).length, 1, "the staged gate must use the machine jobserver");
      writeFileSync(hook.finish, "");
      assert.deepEqual(await hook.closed, [0, null], hook.diagnostics());
      await waitFor(() => readdirSync(receipts).length === 0, "the staged gate to return its lease");
    }
    console.log(
      "Verified offline check admission across two accounts and lease recovery after a launcher exits abruptly.",
    );
  } finally {
    for (const label of ["first", "second", "staged", "cancelled"]) writeFileSync(join(markers, `${label}.finish`), "");
    for (const child of clients) if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
  }
}
