import { test, expect, vi } from "vitest";
import { runWindowsAdmittedCheck } from "../../../../src/core/execution/checks/windows-jobserver-client.ts";

// Drive the real monitor for a minute of virtual time without requiring an SCM installation.
const service = vi.hoisted(() => ({
  generation: "a".repeat(32),
  commands: [] as string[],
  delays: [] as number[],
  exit: Promise.withResolvers<undefined>(),
}));
vi.mock("../../../../src/core/distribution/windows-service.ts", () => ({
  windowsMainService: "test",
  windowsServiceHelper: () => "helper",
}));
vi.mock("../../../../src/core/execution/checks/windows-jobserver-protocol.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/core/execution/checks/windows-jobserver-protocol.ts")>()),
  windowsJobControl: (_path: string, args: string[]) => {
    const command = args[2]?.split(" ")[0] ?? "";
    service.commands.push(command);
    if (service.commands.length === 26) service.exit.resolve(undefined);
    return {
      generation: service.generation,
      state: command === "start" ? "waiting" : command === "release" ? "released" : "granted",
      reason: "capacity",
    };
  },
}));
vi.mock("node:timers/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:timers/promises")>()),
  setTimeout: async (ms: number, _value: unknown, options: { signal: AbortSignal }) => {
    if (service.commands.length >= 26)
      await new Promise<void>((resolve) => {
        options.signal.addEventListener(
          "abort",
          () => {
            resolve();
          },
          { once: true },
        );
      });
    options.signal.throwIfAborted();
    service.delays.push(ms);
  },
}));
vi.mock("../../../../src/core/runtime/owned-child.mjs", () => ({
  runOwnedChild: async (
    _command: string,
    _args: string[],
    options: { windowsAdmission: { wait(pid: number, signal: AbortSignal): Promise<void> }; signal: AbortSignal },
  ) => {
    await options.windowsAdmission.wait(42, options.signal);
    await service.exit.promise;
    return { code: 0 };
  },
}));

test("Windows requests a grant promptly and renews a running job four times per lease", async () => {
  const events = vi.fn();
  await runWindowsAdmittedCheck(
    ".",
    service.generation,
    "b".repeat(64),
    "tool",
    [],
    new AbortController().signal,
    undefined,
    undefined,
    events,
  );
  expect(service.commands).toEqual(["start", "poll", ...Array<string>(24).fill("poll"), "release"]);
  expect(service.delays).toEqual([500, ...Array<number>(24).fill(2500)]);
  expect(events.mock.calls).toEqual([["capacity"], []]);
});
