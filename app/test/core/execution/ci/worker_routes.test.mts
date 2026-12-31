import { setUserOption } from "../../../../src/core/configuration/user-config.ts";
import { afterEach, expect, test, vi } from "vitest";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRouting } from "../../../../src/core/execution/ci/ci-routing.ts";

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
