import { spawn } from "node:child_process";
import { Channel } from "./worker-channel.js";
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
  const link = new Channel(child.stdout, child.stdin);
  try {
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
  } catch (error) {
    if (
      child.exitCode !== null ||
      child.signalCode !== null ||
      (error instanceof Error &&
        /disconnected|exited before responding|EPIPE|ECONNRESET|premature close/i.test(error.message))
    )
      throw new Error(`Worker ${alias} disconnected during ${link.describe()}.`, { cause: error });
    throw error;
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
}
