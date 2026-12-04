#!/usr/bin/env bash
set -euo pipefail
umask 077

mode=${2:-lifecycle}
if [[ $(uname -s) != Darwin || $# -lt 1 || $# -gt 2 || $(id -u) == 0 || ($mode != lifecycle && $mode != workers) ]]; then
    echo 'Usage on a disposable macOS runner: check-macos-system-service.sh ARTIFACTS [lifecycle|workers]' >&2
    exit 2
fi
sudo -n true
artifacts=$(cd "$1" && pwd -P)
(cd "$artifacts" && shasum -a 256 -c SHA256SUMS)
checksum=$(awk '$2 == "workbench.tar.gz" {print $1}' "$artifacts/SHA256SUMS")
[[ $checksum =~ ^[a-f0-9]{64}$ ]]
target=system/org.workbench.app
definition=/Library/LaunchDaemons/org.workbench.app.plist
runtime=/private/var/db/workbench
for path in "$definition" "$runtime"; do
    if sudo -n test -e "$path" || sudo -n test -L "$path"; then
        echo 'The disposable system service paths are already occupied' >&2
        exit 1
    fi
done
if sudo -n launchctl print "$target" >/dev/null 2>&1; then
    echo 'The disposable Workbench LaunchDaemon is already loaded' >&2
    exit 1
fi

node=$(command -v node)
scripts=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
archive_fixture=$scripts/service-update-fixture.mts
developer_git="$(/usr/bin/xcode-select --print-path)/usr/bin/git"
[[ -x "$developer_git" ]]
fixture=$(sudo -n mktemp -d /private/var/db/workbench-qualification.XXXXXXXX)
install_bin="$fixture/bin"
management=(sudo -n /usr/bin/env -i HOME=/var/root PATH=/usr/bin:/bin:/usr/sbin:/sbin "$fixture/node")
installed=("${management[@]}" "$install_bin/workbench")
accounts=()
registered=0
memory_reserve=
variants=
cleanup() {
    local status=$? account
    if [[ -n $variants ]]; then
        rm -r -- "$variants" || status=1
    fi
    if ((status != 0 && registered)); then
        sudo -n launchctl print "$target" 2>/dev/null |
            awk '/^[[:space:]]*(state|pid|last exit code|last terminating signal) = /' >&2 || true
        sudo -n /usr/bin/log show --last 3m --style compact \
            --predicate 'process == "workbench-launchd" || (process == "launchd" && eventMessage CONTAINS "org.workbench.app")' |
            tail -n 25 >&2 || true
        if sudo -n test -d /var/root/Library/Logs/workbench/server; then
            sudo -n find /var/root/Library/Logs/workbench/server -name events.jsonl -type f \
                -exec /usr/bin/tail -n 3 {} \; | tail -n 20 >&2 || true
        fi
        for home in "$fixture"/account[01]; do
            if sudo -n test -d "$home/Library/Logs/workbench/server"; then
                sudo -n find "$home/Library/Logs/workbench/server" -name events.jsonl -type f \
                    -exec /usr/bin/tail -n 12 {} \; | tail -n 24 >&2 || true
            fi
        done
    fi
    if ((registered)); then
        if sudo -n cmp -s "$definition" "$fixture/registered.plist"; then
            if sudo -n test -f "$install_bin/.workbench-installation/update.json"; then
                "${installed[@]}" update --recover || status=1
            fi
            "${installed[@]}" uninstall --service system || status=1
        elif sudo -n test -e "$definition"; then
            echo 'Preserving changed LaunchDaemon for inspection' >&2
            status=1
        fi
    fi
    for account in ${accounts[@]+"${accounts[@]}"}; do
        sudo -n dscl . -delete "/Users/$account" || status=1
    done
    if [[ $memory_reserve == '<unset>' ]]; then
        "${installed[@]}" config unset --scope global daemon.memory_reserve_bytes || status=1
    elif [[ -n $memory_reserve ]]; then
        "${installed[@]}" config set --scope global daemon.memory_reserve_bytes "$memory_reserve" || status=1
    fi
    if ((status == 0)); then
        sudo -n rm -r -- "${runtime:?}" "${fixture:?}" || status=1
    else
        printf 'Native fixture retained at %s\n' "$fixture" >&2
    fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

sudo -n chmod 0755 "$fixture"
cd "$fixture"
sudo -n install -m 0555 "$node" "$fixture/node"
sudo -n tar -xzf "$artifacts/workbench.tar.gz" -C "$fixture"
tool_pin=$("$fixture/node" -e '
const pin = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
console.log("[tool]\nrepository = " + JSON.stringify(pin.repository) + "\nrevision = " + JSON.stringify(pin.revision));
' "$fixture/workbench/workbench-source.json")
sudo -n install -m 0644 "$artifacts/workbench.tar.gz" "$fixture/archive.tar.gz"
"${management[@]}" "$fixture/workbench/bin/workbench.mjs" install --archive "$fixture/archive.tar.gz" \
    --sha256 "$checksum" --directory "$install_bin"
port=861
"${installed[@]}" install --service system --port "$port"
sudo -n cp -p "$definition" "$fixture/registered.plist"
registered=1
sudo -n plutil -lint "$definition"
"${installed[@]}" install --service system --port "$port"
sudo -n cmp -s "$definition" "$fixture/registered.plist"

if [[ $mode == workers ]]; then
    gnu_make=$(command -v gmake)
    make_path="${gnu_make%/*}:/usr/bin:/bin"
    memory_reserve=$("${installed[@]}" --plain config get --scope global daemon.memory_reserve_bytes)
    "${installed[@]}" config set --scope global daemon.memory_reserve_bytes 0
    sudo -n launchctl bootstrap system "$definition"
    project="$fixture/job-project"
    sudo -n install -d -o "$(id -u)" -g "$(id -g)" -m 0700 "$project" "$project/workbench" "$fixture/job-state"
    neighbor="$runtime/job-requests/qualification-neighbor"
    cat >"$project/workbench/projects.toml" <<'TOML'
[[project]]
id = "worker-qualification"
path = "."
TOML
    cat >"$project/workbench/config.toml" <<'TOML'
schema_version = 1

[markdown]
wrap_width = 100

[compatibility]
required = false

[checks]
pass_environment = ["PATH"]

[input_groups.build]
paths = ["Makefile"]

[[check]]
name = "Scoped GNU Make"
role = "test"
input_groups = ["build"]
command = ["gmake", "scoped"]

[[check]]
name = "Unscoped GNU Make"
role = "test"
command = ["gmake", "unscoped"]
TOML
    printf '\n%s\n' "$tool_pin" >>"$project/workbench/config.toml"
    {
        printf 'neighbor := %s\n' "$neighbor"
        cat <<'MAKE'
open_neighbor = /usr/bin/perl -MFcntl=O_RDONLY,O_NONBLOCK -e 'exit(sysopen(FIFO, $$ARGV[0], O_RDONLY | O_NONBLOCK) ? 0 : 1)' '$(neighbor)'
.PHONY: scoped unscoped first second
scoped: first second
	@if test "$${WORKBENCH_CHECK_SCOPED:-}" = 1; then ! $(open_neighbor); else $(open_neighbor); fi
unscoped: first second
	@$(open_neighbor)
first second:
	@set -eu; pipe=$${WORKBENCH_JOBSERVER_FIFO:?}; test -p "$$pipe"; \
	: > "$$TMPDIR/worker-$${pipe##*/}-$@"; \
	for i in $$(/usr/bin/jot 300); do \
	  test -f "$$TMPDIR/worker-$${pipe##*/}-first" && test -f "$$TMPDIR/worker-$${pipe##*/}-second" && exit 0; \
	  sleep .1; \
	done; echo 'GNU Make did not receive an additional worker slot' >&2; exit 1
MAKE
    } >"$project/Makefile"
    "$developer_git" -C "$project" init -q
    "$developer_git" -C "$project" add .
    "$developer_git" -C "$project" -c user.name=Qualification -c user.email=qualification@example.invalid \
        commit -qm 'Jobserver fixture'
    job_client=(env "PATH=$make_path" WORKBENCH_LOG_LEVEL=info "WORKBENCH_STATE_HOME=$fixture/job-state" "$node" "$install_bin/workbench")
    "${job_client[@]}" project add "$project" >/dev/null
    for ((waited = 0; waited < 80; waited++)); do
        [[ -S "$runtime/jobs.sock" ]] && break
        sleep .125
    done
    [[ -S "$runtime/jobs.sock" ]]
    sudo -n /usr/bin/mkfifo -m 0666 "$neighbor"
    for check in 'Scoped GNU Make' 'Unscoped GNU Make'; do
        report="$fixture/job-state/$check.json"
        if ! "${job_client[@]}" check "$project" --stage commit --role test --check "$check" \
            --environment native --plain --verbose --no-cache --report "$report"; then
            [[ ! -f "$report" ]] || /bin/cat "$report" >&2
            exit 1
        fi
        if [[ "$check" == 'Scoped GNU Make' ]]; then
            "$node" --input-type=module - "$report" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const report = JSON.parse(readFileSync(process.argv[2], "utf8"));
const cache = report.runs[0]?.cache;
assert.equal(cache?.outcome, "fresh");
const scope = cache.groups[0]?.inputScope;
if (scope?.mode === "whole-project")
  assert.match(scope.reason, /Scoped execution is unavailable/);
else
  assert.equal(scope?.mode, "scoped");
NODE
        fi
    done
    sudo -n rm "$neighbor"
    exit 0
fi

variants=$(mktemp -d)
successor=$("$node" "$archive_fixture" "$artifacts/workbench.tar.gz" "$variants/successor.tar.gz")
[[ $successor != "$checksum" ]]
failing=$("$node" "$archive_fixture" "$artifacts/workbench.tar.gz" "$variants/failing.tar.gz" posix-fail)
for variant in successor failing; do
    sudo -n install -m 0644 "$variants/$variant.tar.gz" "$fixture/$variant.tar.gz"
done

pinned_fixture="$fixture/service-pinned-fixture.mts"
sudo -n install -m 0644 "$scripts/service-pinned-fixture.mts" "$pinned_fixture"
pinned_workers=()
for index in 0 1; do
    account="wb${fixture##*.}$index"
    uid=$((8100 + index))
    home="$fixture/account$index"
    if id "$account" >/dev/null 2>&1 || id -nu "$uid" >/dev/null 2>&1; then
        echo 'An ordinary qualification identity is already occupied' >&2
        exit 1
    fi
    sudo -n dscl . -create "/Users/$account"
    accounts+=("$account")
    sudo -n dscl . -create "/Users/$account" Password '*'
    sudo -n dscl . -create "/Users/$account" UniqueID "$uid"
    sudo -n dscl . -create "/Users/$account" PrimaryGroupID 20
    sudo -n dscl . -create "/Users/$account" UserShell /usr/bin/false
    sudo -n dscl . -create "/Users/$account" NFSHomeDirectory "$home"
    sudo -n install -d -o "$uid" -g staff -m 0700 "$home" "$home/project" "$home/project/workbench"
    printf '[[project]]\nid = "qualification"\nname = "macOS service project %s"\npath = "."\n' "$index" |
        sudo -n -u "$account" tee "$home/project/workbench/projects.toml" >/dev/null
    pinned_workers+=("$(sudo -n -u "$account" /usr/bin/env -i "HOME=$home" PATH=/usr/bin:/bin \
        "$fixture/node" "$pinned_fixture" prepare "$fixture/workbench" "$home/Library/Caches/workbench" \
        "$home/project" "$checksum" "$developer_git")")
    sudo -n -u "$account" /usr/bin/env -i "HOME=$home" PATH=/usr/bin:/bin \
        "$fixture/node" "$install_bin/workbench" project add "$home/project" >/dev/null
done
sudo -n launchctl bootstrap system "$definition"
"$node" --input-type=module - "$fixture" "$port" "$target" "$runtime" "$checksum" "$successor" "$failing" \
    "$pinned_fixture" "${pinned_workers[@]}" "${accounts[@]}" <<'JS'
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const [fixture, port, target, runtime, original, successor, failing, pinnedFixture, firstPinned, secondPinned,
  ...users] = process.argv.slice(2);
const origin = `http://127.0.0.1:${port}`;
const launchctl = (...args) => execFileSync("sudo", ["-n", "/bin/launchctl", ...args], { encoding: "utf8" });
const pid = () => Number(/^\s*pid = (\d+)$/m.exec(launchctl("print", target))?.[1] ?? 0);
const credentials = (user, password) => "Basic " + Buffer.from(`${user}:${password}`).toString("base64");
const browse = (authorization) => fetch(origin + "/projects", {
  headers: authorization ? { authorization, connection: "close" } : { connection: "close" },
  signal: AbortSignal.timeout(10000),
});
function signIn(index) {
  const user = users[index];
  const result = spawnSync("sudo", ["-n", "-u", user, "/usr/bin/env", "-i", `HOME=${fixture}/account${index}`,
    "PATH=/usr/bin:/bin", `${fixture}/node`, `${fixture}/bin/workbench`, "serve"],
    { encoding: "utf8", timeout: 15000 });
  const detail = (result.stderr?.trim() || result.error?.message || "No diagnostic output.")
    .replace(/[A-Za-z0-9_-]{43}/g, "[redacted]").slice(0, 2048);
  assert.equal(result.status, 0, `The installed CLI failed to obtain system sign-in for account ${index}: ${detail}`);
  assert.equal(/^Workbench web UI: (.+)$/m.exec(result.stdout)?.[1], origin);
  assert.equal(/^Sign-in username: (.+)$/m.exec(result.stdout)?.[1], user);
  const password = /^Sign-in password: ([A-Za-z0-9_-]{43})$/m.exec(result.stdout)?.[1];
  assert.ok(password, "The sign-in password was unavailable");
  return { password, authorization: credentials(user, password) };
}
console.log("Verify both account workers and the Git-backed review inventory.");
const firstAccess = users.map((_, index) => signIn(index));
assert.notEqual(firstAccess[0].password, firstAccess[1].password);
for (const [index, access] of firstAccess.entries()) {
  let page = "";
  for (let retry = 0; retry < 40; retry++) {
    const response = await browse(access.authorization);
    assert.equal(response.status, 200);
    page = await response.text();
    if (page.includes('data-review-count="0"')) break;
    await delay(125);
  }
  assert.ok(page.includes('data-review-count="0"'), "The managed account's Git review inventory did not complete");
  assert.ok(page.includes(`macOS service project ${index}`));
  assert.ok(!page.includes(`macOS service project ${1 - index}`));
  const rejected = await browse(credentials(users[1 - index], access.password));
  assert.equal(rejected.status, 401);
  await rejected.text();
}
execFileSync(process.execPath, [pinnedFixture, "verify", origin], {
  input: JSON.stringify(firstAccess.map(({ authorization }, index) => ({
    authorization,
    executable: [firstPinned, secondPinned][index],
    uid: execFileSync("id", ["-u", users[index]], { encoding: "utf8" }).trim(),
  }))),
  stdio: ["pipe", "inherit", "inherit"],
});
console.log("Stop the shared process while launchd retains its endpoint.");
const first = pid();
assert.ok(first > 0);
launchctl("kill", "SIGTERM", target);
for (let retry = 0; retry < 80 && pid(); retry++) await delay(125);
if (pid()) {
  const processes = execFileSync("/bin/ps", ["-axc", "-o", "pid=,ppid=,state=,comm="], { encoding: "utf8" })
    .trim().split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.+)$/.exec(line);
      return match ? [{ pid: Number(match[1]), parent: Number(match[2]), state: match[3], command: match[4] }] : [];
    });
  const tree = [first];
  for (const parent of tree) tree.push(...processes.filter((process) => process.parent === parent).map(({ pid }) => pid));
  console.error("Remaining service processes:", processes.filter((process) => tree.includes(process.pid)));
  for (const worker of processes.filter((process) => process.parent === first)) {
    const capture = `${fixture}/shutdown-${worker.pid}.txt`;
    const sample = spawnSync("sudo", ["-n", "/usr/bin/sample", String(worker.pid), "1", "10", "-file", capture],
      { encoding: "utf8", timeout: 5000 });
    if (sample.status === 0) {
      const data = execFileSync("sudo", ["-n", "cat", capture], { encoding: "utf8" });
      console.error(data.split("\n").filter((line) => /uv_|node::|waitpid|posix_spawn|SynchronousRun|DispatchQueue|Thread_/.test(line))
        .slice(0, 80).join("\n"));
    }
  }
}
assert.equal(pid(), 0, `The installed process ${first} left a running service with its launchd registration loaded`);
const replacement = signIn(0);
const second = pid();
assert.ok(second > 0 && first !== second);
assert.notEqual(replacement.password, firstAccess[0].password);
for (const old of firstAccess) {
  const response = await browse(old.authorization);
  assert.equal(response.status, 401, "A stopped macOS process's credential remained valid");
  await response.text();
}
const response = await browse(replacement.authorization);
assert.equal(response.status, 200);
await response.text();

const installedState = fixture + "/bin/.workbench-installation";
const active = () => JSON.parse(readFileSync(installedState + "/active.json", "utf8")).sha256;
const endpoint = () => {
  const { ino, dev } = lstatSync(runtime + "/control.sock");
  return [ino, dev];
};
const originalEndpoint = endpoint();
function update(expectedStatus, ...args) {
  const result = spawnSync("sudo", ["-n", "/usr/bin/env", "-i", "HOME=/var/root", "PATH=/usr/bin:/bin:/usr/sbin:/sbin",
    fixture + "/node", fixture + "/bin/workbench", "update", ...args], { encoding: "utf8", timeout: 90_000 });
  assert.equal(result.status, expectedStatus, result.stderr);
  assert.deepEqual(endpoint(), originalEndpoint, "The protected launchd socket changed during release transition");
  return result;
}
console.log("Switch the running service to the verified replacement.");
update(0, "--archive", fixture + "/successor.tar.gz", "--sha256", successor);
assert.equal(active(), successor);
const updated = pid();
assert.ok(updated > 0 && updated !== second);
assert.equal((await browse(replacement.authorization)).status, 401);
assert.equal((await browse(signIn(0).authorization)).status, 200);
console.log("Reject the failing replacement and restore the running release.");
const rejected = update(1, "--archive", fixture + "/failing.tar.gz", "--sha256", failing);
assert.match(rejected.stderr, /previous service release is running/i);
assert.equal(active(), successor);
assert.equal((await browse(signIn(0).authorization)).status, 200);
console.log("Roll back to the original verified archive.");
update(0, "--rollback");
assert.equal(active(), original);
assert.ok(pid() > 0 && pid() !== updated);
assert.equal((await browse(signIn(0).authorization)).status, 200);
JS
sudo -n test ! -e "$runtime/browser-sessions.json"
"${installed[@]}" uninstall --service system
registered=0
memory_reserve=
[[ ! -e $definition && -x $install_bin/workbench ]]
sudo -n test -d "$runtime"
if sudo -n launchctl print "$target" >/dev/null 2>&1; then
    echo 'The Workbench LaunchDaemon is still loaded' >&2
    exit 1
fi
printf '%s\n' 'Verified installed macOS shared sign-in, account isolation, restart, protected release switch, and owned removal.'
