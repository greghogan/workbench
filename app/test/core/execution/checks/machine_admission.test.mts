import {
  HostActivitySampler,
  cpuContended,
  availableForProcess,
  memoryLanes,
} from "../../../../src/core/execution/checks/host-activity.ts";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, test } from "vitest";
import { IdleMonitor, MachineAdmission } from "../../../../src/core/execution/checks/machine-admission.ts";

const healthy = { cpuSaturated: false, availableMemory: 4096 };

test("admission rotates runnable projects while preserving arrival order and a machine-wide job limit", async () => {
  const machine = new MachineAdmission({ maxJobs: 1, workerSlots: 4, memoryReserve: 100, settlingMs: 0 });
  machine.observe(healthy);
  const first = await machine.acquire("alice/source");
  const order: string[] = [];
  const request = (project: string, label: string) =>
    machine.acquire(project).then((lease) => {
      order.push(label);
      return lease;
    });
  const a1 = request("alice/source", "a1");
  const a2 = request("alice/source", "a2");
  const b1 = request("bob/source", "b1");
  const b2 = request("bob/source", "b2");
  expect(machine.inspect()).toEqual({ active: 1, waiting: 4, reason: "job limit" });
  await first.release();
  await nextTurn();
  expect(order).toEqual(["b1"]);
  const second = await b1;
  await first.release();
  expect(machine.inspect()).toMatchObject({ active: 1, waiting: 3 });
  await second.release();
  await nextTurn();
  expect(order).toEqual(["b1", "a1"]);
  await (await a1).release();
  await nextTurn();
  expect(order).toEqual(["b1", "a1", "b2"]);
  await (await b2).release();
  await nextTurn();
  expect(order).toEqual(["b1", "a1", "b2", "a2"]);
  await (await a2).release();
  expect(machine.inspect()).toMatchObject({ active: 0, waiting: 0 });
});

test("settling, sustained CPU recovery, and memory pressure delay fresh work without interrupting leases", async () => {
  let clock = 0;
  const machine = new MachineAdmission(
    { maxJobs: 4, workerSlots: 2, memoryReserve: 100, settlingMs: 500 },
    () => clock,
  );
  machine.observe(healthy);
  const first = await machine.acquire("one");
  const second = machine.acquire("two");
  expect(machine.inspect()).toMatchObject({ active: 1, waiting: 1, reason: "job startup" });
  clock += 500;
  machine.observe({ ...healthy, cpuSaturated: true });
  expect(machine.inspect()).toMatchObject({ active: 1, waiting: 1, reason: "CPU saturation" });
  machine.observe(healthy);
  expect(machine.inspect().reason).toBe("CPU saturation");
  machine.observe({ ...healthy, availableMemory: 99 });
  expect(machine.inspect().reason).toBe("memory pressure");
  machine.observe({ ...healthy, memoryPressure: true });
  expect(machine.inspect().reason).toBe("memory pressure");
  machine.observe(healthy);
  expect(machine.inspect()).toMatchObject({ active: 2, waiting: 0 });
  const leased = await second;
  const third = machine.acquire("three");
  expect(machine.inspect()).toMatchObject({ active: 2, waiting: 1, reason: "worker slots" });
  clock += 500;
  await first.release();
  expect(machine.inspect()).toMatchObject({ active: 2, waiting: 0 });
  await (await third).release();
  await leased.release();
  expect(machine.inspect()).toMatchObject({ active: 0, waiting: 0 });
});

test("unavailable memory observation permits one job, with cancellation and shutdown preserving active ownership", async () => {
  const machine = new MachineAdmission({ maxJobs: 4, workerSlots: 4, memoryReserve: 100, settlingMs: 0 });
  const active = await machine.acquire("one");
  const stop = new AbortController();
  const cancelled = machine.acquire("two", stop.signal);
  const waiting = machine.acquire("three");
  expect(machine.inspect()).toMatchObject({ active: 1, waiting: 2, reason: "memory pressure" });
  stop.abort(new Error("The caller stopped waiting"));
  await expect(cancelled).rejects.toThrow("The caller stopped waiting");
  machine.close();
  await expect(waiting).rejects.toThrow("stopped accepting work");
  await expect(machine.acquire("four")).rejects.toThrow("stopped accepting work");
  expect(machine.inspect()).toMatchObject({ active: 1, waiting: 0 });
  await active.release();
  expect(machine.inspect()).toMatchObject({ active: 0, waiting: 0 });
});

test("a command's implicit slot and its extra workers share capacity with other projects", async () => {
  const machine = new MachineAdmission({ maxJobs: 4, workerSlots: 3, memoryReserve: 100, settlingMs: 0 });
  machine.observe(healthy);
  const compiler = await machine.acquire("compile");
  expect(compiler.reserveWorkers(4)).toBe(2);
  const pending = machine.acquire("check");
  expect(machine.inspect()).toMatchObject({ active: 1, waiting: 1, reason: "worker slots" });
  expect(compiler.reserveWorkers(1)).toBe(0);
  compiler.returnWorkers(1);
  expect(machine.inspect()).toMatchObject({ active: 2, waiting: 0 });
  const check = await pending;
  expect(() => {
    check.returnWorkers(1);
  }).toThrow(/did not reserve/);
  await compiler.release();
  expect(check.reserveWorkers(4)).toBe(2);
  await check.release();
  const next = await machine.acquire("another");
  expect(next.reserveWorkers(4)).toBe(2);
  await next.release();
});

test("busy hosts yield to new work unless runnable work contends", async () => {
  const machine = new MachineAdmission({ maxJobs: 4, workerSlots: 4, memoryReserve: 100, settlingMs: 0 });
  machine.observe({ ...healthy, cpuSaturated: cpuContended(1, false) });
  const lease = await machine.acquire("other account");
  expect(lease.reserveWorkers(1)).toBe(1);
  machine.observe({ ...healthy, cpuSaturated: cpuContended(0.8, true) });
  const next = machine.acquire("next");
  expect(machine.inspect().reason).toBe("CPU saturation");
  expect(lease.reserveWorkers(1)).toBe(0);
  machine.observe({ ...healthy, cpuSaturated: cpuContended(0.4, true) });
  machine.observe({ ...healthy, cpuSaturated: cpuContended(1, false), memoryPressure: true });
  expect(machine.inspect().reason).toBe("memory pressure");
  machine.observe(healthy);
  await (await next).release();
  await lease.release();
});

test("process memory bounds estimates independently of the host reserve", () => {
  const gib = 1024 ** 3;
  expect(availableForProcess(128 * gib, 4 * gib)).toBe(4 * gib);
  expect(availableForProcess(undefined, gib)).toBe(gib);
  expect(memoryLanes(2 * gib, 2)).toBe(2);
  expect(memoryLanes(12 * gib, 2)).toBe(4);
});

test("Linux counter deltas and pressure control new admissions, even after a lost sample", async () => {
  const sampler = new HostActivitySampler();
  const machine = new MachineAdmission({ maxJobs: 2, workerSlots: 2, memoryReserve: 100, settlingMs: 0 });
  const observe = (stat: string, pressure: number) => {
    const sample = sampler.sampleLinux(
      stat,
      "MemAvailable: 4096 kB",
      "some avg10=" + String(pressure) + " avg60=0",
      "full avg10=0 avg60=0",
    );
    machine.observe(sample);
    return sample.cpuSaturated;
  };
  expect(observe("cpu 100 0 0 1", 99)).toBeUndefined();
  expect(observe("cpu 200 0 0 1", 0)).toBe(false);
  const lease = await machine.acquire("first");
  expect(observe("cpu 300 0 0 1", 30)).toBe(true);
  const pending = machine.acquire("second");
  expect(machine.inspect().reason).toBe("CPU saturation");
  expect(observe("cpu 1 2", 99)).toBeUndefined();
  expect(observe("cpu 400 0 0 1", 99)).toBeUndefined();
  observe("cpu 500 0 0 1", 0);
  observe("cpu 600 0 0 1", 0);
  await (await pending).release();
  await lease.release();
});

test("an idle coordinator wakes on demand or shutdown and forgets the previous waiter", async () => {
  const idle = new IdleMonitor(),
    controller = new AbortController();
  const next = idle.wait(controller.signal);
  idle.wake();
  await next;
  const stopping = idle.wait(controller.signal);
  controller.abort();
  await stopping;
  await idle.wait(controller.signal);
});
