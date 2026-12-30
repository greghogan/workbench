import { spawn } from "node:child_process";
import { once } from "node:events";
import { type Readable, type Writable } from "node:stream";
import { record, string, strings } from "../../runtime/values.mjs";
import type { Content, WorkerStore } from "./worker-store.js";
import { contentID } from "./worker-store.js";

export type Message = Record<string, unknown>;
const limit = 8 * 1024 * 1024;
/** Newlines delimit bounded control messages. Bulk transfers use one verified
 * block per message and await stream backpressure, never one SSH command per file. */
async function* frames(input: Readable) {
  let buffer = "";
  input.setEncoding("utf8");
  for await (const chunk of input) {
    if (typeof chunk !== "string") throw new Error("Invalid worker stream");
    buffer += chunk;
    let pos: number;
    while ((pos = buffer.indexOf("\n")) !== -1) {
      if (pos > limit) throw new Error("Worker frame too large");
      const line = buffer.slice(0, pos);
      buffer = buffer.slice(pos + 1);
      yield record(JSON.parse(line), "Invalid worker response");
    }
    if (buffer.length > limit) throw new Error("Worker frame too large");
  }
  if (buffer) throw new Error("Incomplete worker response");
}

export class Channel {
  private readonly input: AsyncGenerator<Message>;
  constructor(
    source: Readable,
    private readonly output: Writable,
  ) {
    this.input = frames(source);
  }
  async send(message: Message) {
    const line = JSON.stringify(message);
    if (line.length > limit) throw new Error("Worker frame too large");
    if (!this.output.write(line + "\n")) await once(this.output, "drain");
  }
  async receive() {
    const next = await this.input.next();
    if (next.done) throw new Error("Worker disconnected");
    if (next.value.error !== undefined) throw new Error(string(next.value.error, "Invalid worker error"));
    return next.value;
  }
  async request(message: Message) {
    await this.send(message);
    return this.receive();
  }
}

export async function connectWorker<T>(alias: string, action: (link: Channel) => Promise<T>) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(alias)) throw new Error("Invalid SSH host alias");
  // Only the SSH config name crosses argv. No project path, command, or job
  // option is ever interpolated into the shell command received by the server.
  const child = spawn(
    "ssh",
    [
      "-T",
      "-oBatchMode=yes",
      "-oStrictHostKeyChecking=yes",
      "-oForwardAgent=no",
      "-oClearAllForwardings=yes",
      "-oConnectTimeout=15",
      "-oServerAliveInterval=15",
      "-oServerAliveCountMax=3",
      "--",
      alias,
      "workbench ci worker",
    ],
    { stdio: ["pipe", "pipe", "inherit"], windowsHide: true },
  );
  const done = new Promise<void>((ok, reject) => {
    child.once("error", reject);
    child.once("close", (code) => {
      if (code === 0) ok();
      else reject(new Error("Worker " + alias + " disconnected (SSH " + String(code) + ")"));
    });
  });
  void done.catch(() => undefined);
  child.stdin.on("error", () => child.kill());
  const cancel = () => {
    child.kill();
  };
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    const link = new Channel(child.stdout, child.stdin);
    const result = await Promise.race([
      action(link),
      done.then(() => {
        throw new Error("Worker " + alias + " exited before responding");
      }),
    ]);
    await link.send({ op: "close" });
    child.stdin.end();
    await done;
    return result;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    if (child.exitCode === null) child.kill();
  }
}
export async function sendContent(link: Channel, store: WorkerStore, files: Content[], imageFor?: string) {
  const reply = await link.request({ op: "missing", files, imageFor });
  const allowed = new Set(files.flatMap((file) => file.blocks));
  for (const key of strings(reply.need, "Missing worker transfer plan")) {
    if (!allowed.delete(contentID(key))) throw new Error("Worker requested an unrelated block");
    await link.send({ op: "block", id: key, data: store.read(key).toString("base64") });
  }
  const ack = await link.request({ op: "received" });
  if (ack.complete !== true) throw new Error("Worker has incomplete inputs");
}
export async function getContent(link: Channel, store: WorkerStore, files: Content[]) {
  const ids = store.missing(files);
  if (!ids.length) return;
  await link.send({ op: "fetch", ids });
  for (const id of ids) {
    const reply = await link.receive();
    if (reply.id !== id) throw new Error("Unexpected result block");
    store.put(id, Buffer.from(string(reply.data, "Missing result bytes"), "base64"));
  }
}
