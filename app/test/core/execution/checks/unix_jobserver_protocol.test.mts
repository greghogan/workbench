import { Socket } from "node:net";
import { once } from "node:events";
import { expect, test } from "vitest";
import { readJobFrames } from "../../../../src/core/execution/checks/unix-jobserver-protocol.ts";

test("coalesced jobserver messages count against the per-message limit", () => {
  const socket = new Socket();
  const received: unknown[] = [];
  readJobFrames(socket, (message) => received.push(message));
  const first = { label: "a".repeat(2400) };
  const second = { label: "b".repeat(2400) };
  const combined = `${JSON.stringify(first)}\n${JSON.stringify(second)}\n`;
  socket.emit("data", combined.slice(0, 17));
  socket.emit("data", combined.slice(17));
  expect(received).toEqual([first, second]);
  socket.destroy();
});

test.each([
  ["x".repeat(4097), "Oversized jobserver message"],
  ["broken JSON\n", "Invalid jobserver message"],
])("invalid or oversized frames terminate their connection", async (input, message) => {
  const socket = new Socket();
  const result = once(socket, "error");
  const received: unknown[] = [];
  readJobFrames(socket, (frame) => received.push(frame));
  socket.emit("data", input);
  expect(await result).toEqual([expect.objectContaining({ message })]);
  expect(received).toEqual([]);
});
