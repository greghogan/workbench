import { setUserOption } from "../../../../src/core/configuration/user-config.ts";
import { afterEach, expect, test, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRouting, resolveCheckRoute } from "../../../../src/core/execution/ci/ci-routing.ts";
import { execFileSync } from "node:child_process";
import { fixtureToolTable } from "../../../fixtures/project-pin.mts";
import { ciTargets } from "../../../../src/core/execution/ci/ci-targets.ts";
import { workerPlan } from "../../../../src/core/execution/ci/worker-plan.ts";

const temps: string[] = [];
function temporary() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "worker-routes-")));
  temps.push(root);
  return root;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const path of temps.splice(0)) rmSync(path, { recursive: true, force: true });
});
const git = (repo: string, ...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();
function checkout() {
  const root = temporary();
  git(root, "init", "-q");
  mkdirSync(join(root, "workbench"));
  writeFileSync(
    join(root, "workbench/config.toml"),
    "schema_version=1\n" +
      fixtureToolTable +
      '[compatibility]\nrequired=false\n[markdown]\nwrap_width=120\n[citations]\nlibrary_dir="library/citations"\n[ci]\noperating_systems=["linux"]\nenvironments=[]\n[ci.architectures]\nlinux=["x64","arm64"]\n[[check]]\nname="Native test"\npath="."\nrole="test"\ncommand=["node","-e","process.exit(0)"]\n',
  );
  writeFileSync(
    join(root, "workbench/projects.toml"),
    '[[project]]\nid="demo"\npath="."\n[[language_root]]\nlanguage="typescript"\npath="."\nci_compatibility=false\nworker_platforms=["windows-arm64","macos-x64"]\n',
  );
  writeFileSync(join(root, ".node-version"), process.versions.node);
  writeFileSync(join(root, "package.json"), JSON.stringify({ engines: { node: ">=22.0.0" } }));
  writeFileSync(join(root, ".gitignore"), "ignored\n");
  git(root, "add", ".");
  git(
    root,
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=test@example.org",
    "commit",
    "--no-gpg-sign",
    "-qm",
    "initial",
  );
  return root;
}
test("a Mac can coordinate both Linux CPUs and Windows ARM without altering the hosted matrix", () => {
  const root = checkout();
  const hosts = Object.fromEntries(
    [
      ["arm", "linux-arm64"],
      ["vm", "linux-x64"],
      ["pc", "windows-arm64"],
    ].map(([key, platform]) => [
      key ?? "",
      { platform, projects: [root], operations: platform === "windows-arm64" ? ["checks"] : ["checks", "prepare"] },
    ]),
  );
  const routes = {
    "linux-x64": { checks: "vm" },
    "linux-arm64": { prepare: "arm" },
    "windows-arm64": { checks: "pc" },
  };
  const hosted = ciTargets(root).map((t) => t.id);
  const routing = readRouting(root, { hosts, routes });
  expect(() => workerPlan(root, { release: true }, routing, "macos-arm64")).toThrow(/omit --release/);
  expect(() => workerPlan(root, { remote: "other" }, routing, "macos-arm64")).toThrow(/omit --remote/);
  expect(() => workerPlan(root, { buildImages: true, registryImages: true }, routing, "macos-arm64")).toThrow(
    /mutually exclusive/,
  );
  const plan = workerPlan(root, {}, routing, "macos-arm64");
  expect(plan.selected.map((c) => c.route.host).sort()).toEqual(["arm", "pc", "vm"]);
  expect(plan.excluded.map((x) => x.id)).toEqual([expect.stringContaining("macos:x64")]);
  expect(ciTargets(root).map((t) => t.id)).toEqual(hosted);
  expect(hosted).toHaveLength(2);
  const override = readRouting(root, { hosts, routes, checkouts: { [root]: { "linux-arm64": { routine: false } } } });
  const id = ciTargets(root).find((t) => t.architecture === "arm64")?.id ?? "";
  expect(workerPlan(root, {}, override, "macos-arm64").selected.some((row) => row.target.id === id)).toBe(false);
  expect(workerPlan(root, { target: [id] }, override, "macos-arm64").selected[0]?.route.host).toBe("arm");
  expect(() => workerPlan(root, { target: [id] }, readRouting(root, {}), "macos-arm64")).toThrow(/no emulation/);
});
test("a checkout cannot authorize an SSH host or inject a remote command", () => {
  const root = temporary();
  const worker = { projects: [root], operations: ["checks"], platform: "linux-arm64" };
  for (const hosts of [
    { "-oProxyCommand=run": worker },
    { worker: { ...worker, command: "sh" } },
    { worker: { ...worker, platform: "macos-arm64", operations: ["prepare"] } },
  ])
    expect(() => readRouting(root, { hosts })).toThrow();
  expect(() =>
    readRouting(root, { hosts: { vm: worker }, checkouts: { [root]: { "linux-x64": { checks: "vm" } } } }),
  ).toThrow();
  expect(() =>
    readRouting(root, { hosts: { vm: worker }, checkouts: { [root]: { "linux-arm64": { prepare: "vm" } } } }),
  ).toThrow();
  expect(() =>
    readRouting(root, { hosts: { vm: worker }, checkouts: { [root]: { "linux-arm64": { checks: "unknown" } } } }),
  ).toThrow();
});
test("emulation is explicit, check-only and restricted to prepared Linux containers", () => {
  const root = checkout();
  const arm = ciTargets(root).find((t) => t.architecture === "arm64");
  if (!arm) throw new Error("Missing target");
  const policy = readRouting(root, { routes: { "linux-arm64": { checks: "emulate", prepare: "local" } } });
  const choose = (host: string, profiles: { native?: string }) => resolveCheckRoute(arm, policy, profiles, true, host);
  expect(choose("linux-x64", { native: "tools" })).toMatchObject({
    mode: "emulated",
    profile: "tools",
    platform: "linux-arm64",
  });
  expect(choose("macos-arm64", { native: "tools" })).toMatch(/Linux/);
  expect(choose("linux-x64", {})).toMatch(/prepared/);
  expect(choose("linux-arm64", {})).toMatch(/different/);
});
test("a personal worker spans checkouts, survives config edits and respects project restrictions", () => {
  const home = temporary(),
    first = temporary(),
    second = temporary();
  vi.stubEnv("WORKBENCH_CONFIG_HOME", home);
  writeFileSync(
    join(home, "config.toml"),
    [
      "[workers.hosts.vm]",
      'platform="linux-arm64"',
      'operations=["checks","prepare"]',
      "[workers.routes.linux-arm64]",
      'checks="vm"',
      "[workers.checkouts." + JSON.stringify(second) + ".linux-arm64]",
      'prepare="off"',
      "[workers.hosts.limited]",
      'platform="linux-x64"',
      'operations=["checks"]',
      "projects=" + JSON.stringify([first]),
    ].join("\n") + "\n",
  );
  setUserOption("diagnostics.level", "info");
  expect(readRouting(first).routes.get("linux-arm64")).toMatchObject({ checks: "vm", prepare: "vm" });
  expect(readRouting(second).routes.get("linux-arm64")).toMatchObject({ checks: "vm", prepare: "off" });
  expect(readRouting(first).hosts.has("limited")).toBe(true);
  expect(readRouting(second).hosts.has("limited")).toBe(false);
  expect(readRouting(second, undefined, true).hosts.has("limited")).toBe(true);
});
