import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  accessSync,
  chmodSync,
  chownSync,
  constants,
  lstatSync,
  mkdirSync,
  renameSync,
  rmdirSync,
  unlinkSync,
} from "node:fs";
import { forwardAccountRequest } from "./worker-forwarding.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isAbsolute, join } from "node:path";
import { linuxAccountLauncher } from "../../core/distribution/service-command.js";
import { captureOwnedChild } from "../../core/runtime/owned-child.mjs";
import { errorFrom } from "../../core/runtime/values.mjs";
import { settleCleanup } from "../../core/diagnostics/diagnostic-errors.mjs";
import { diagnostic, DiagnosticOperation, DiagnosticOutcome, LogLevel } from "../../core/diagnostics/diagnostics.mjs";
import { WebError } from "./errors.js";
import { bounded, startupMs, shutdownMs } from "./worker-lifetime.js";
export const workerToken = "WORKBENCH_ACCOUNT_WORKER_TOKEN";
export const workerReady = "account worker ready";
export interface ServiceAccount {
  uid: number;
  gid: number;
  name: string;
  home: string;
}

type AccountIdentity = Pick<ServiceAccount, "uid" | "name" | "home">;

function sameAccount(account: ServiceAccount, identity: AccountIdentity): boolean {
  return account.uid === identity.uid && account.name === identity.name && account.home === identity.home;
}

async function readAccount(command: string, args: string[]) {
  const result = await captureOwnedChild(
    command,
    args,
    { cwd: "/", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" }, signal: AbortSignal.timeout(5000) },
    8192,
  );
  if (result.error || result.status !== 0) throw new Error("Account directory lookup failed");
  return result.stdout;
}

async function linuxAccount(uid: number): Promise<ServiceAccount | undefined> {
  const record = await readAccount("/usr/bin/getent", ["passwd", String(uid)]);
  const [name, , user, group, , home] = record.trimEnd().split(":");
  if (
    !name ||
    /[\r\n]/.test(record.trimEnd()) ||
    Number(user) !== uid ||
    !group ||
    !/^\d+$/.test(group) ||
    !Number.isSafeInteger(Number(group)) ||
    !home ||
    !isAbsolute(home)
  )
    return undefined;
  return { uid, gid: Number(group), name, home };
}

// Share only in-flight OS observations. Each sign-in gets a fresh lookup
// once the previous request finishes, including after a failed lookup.
export function accountDirectory(lookup: (uid: number) => Promise<ServiceAccount | undefined>) {
  const pending = new Map<number, Promise<ServiceAccount | undefined>>();
  return (uid: number) => {
    if (!Number.isSafeInteger(uid) || uid <= 0) return Promise.resolve(undefined);
    const current = pending.get(uid);
    if (current) return current;
    const request = lookup(uid).finally(() => {
      pending.delete(uid);
    });
    pending.set(uid, request);
    return request;
  };
}

export const serviceAccount = accountDirectory(async (uid) => {
  try {
    if (process.platform !== "darwin") return await linuxAccount(uid);
    const answer = await readAccount("/usr/bin/dscacheutil", ["-q", "user", "-a", "uid", String(uid)]);
    const fields = new Map<string, string>();
    for (const match of answer.matchAll(/^(name|uid|gid|dir): (.+)$/gm)) {
      const [, name, value] = match;
      if (name === undefined || value === undefined || fields.has(name)) return undefined;
      fields.set(name, value);
    }
    const name = fields.get("name"),
      group = fields.get("gid"),
      home = fields.get("dir");
    if (
      fields.get("uid") !== String(uid) ||
      !name ||
      /[:\p{Cc}]/u.test(name) ||
      !group ||
      !/^\d+$/.test(group) ||
      !Number.isSafeInteger(Number(group)) ||
      !home ||
      /\p{Cc}/u.test(home) ||
      !isAbsolute(home)
    )
      return undefined;
    return { uid, gid: Number(group), name, home };
  } catch {
    return undefined;
  }
});

function accountWorkerPath(): string {
  const system = "/usr/local/bin:/usr/bin:/bin";
  if (process.platform !== "darwin") return system;
  try {
    // The system Git shim may invoke Xcode's interactive setup for an account without a graphical session.
    const developer = execFileSync("/usr/bin/xcode-select", ["--print-path"], {
      encoding: "utf8",
      env: { PATH: system },
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 8192,
      timeout: 5000,
      killSignal: "SIGKILL",
    }).trimEnd();
    if (!isAbsolute(developer) || /[:\0\r\n]/.test(developer)) throw new Error("Invalid developer tools path");
    const tools = join(developer, "usr/bin");
    accessSync(join(tools, "git"), constants.X_OK);
    return `${tools}:${system}`;
  } catch (error) {
    throw new Error(
      "Select an installed Xcode or Command Line Tools directory before starting the Workbench system service.",
      {
        cause: error,
      },
    );
  }
}

async function openWorker(
  distribution: string,
  directory: string,
  account: ServiceAccount,
  path: string,
  signal: AbortSignal,
) {
  const nonce = randomBytes(12).toString("hex");
  const staging = join(directory, nonce);
  const source = join(staging, "hub.sock");
  const destination = join(directory, "ready", nonce);
  const token = randomBytes(32).toString("base64url");
  if (Buffer.byteLength(source) > 103)
    throw new Error("The Workbench service runtime directory is too long for a worker socket");
  mkdirSync(staging, { mode: 0o700 });
  chownSync(staging, account.uid, account.gid);
  const args = [join(distribution, "bundle/main.cjs"), "web-account", source];
  // Initialize Linux account groups before loading any code under the user's identity.
  const linux = process.platform === "linux";
  const child = spawn(
    linux ? linuxAccountLauncher : process.execPath,
    linux
      ? [
          "--reuid",
          String(account.uid),
          "--regid",
          String(account.gid),
          "--init-groups",
          "--",
          process.execPath,
          ...args,
        ]
      : args,
    {
      ...(linux ? {} : { uid: account.uid, gid: account.gid }),
      cwd: account.home,
      env: {
        HOME: account.home,
        USER: account.name,
        LOGNAME: account.name,
        PATH: path,
        WORKBENCH_DISTRIBUTION_ROOT: distribution,
        [workerToken]: token,
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      signal,
    },
  );
  const exited = new Promise<void>((resolve, reject) => {
    // A successful spawn proves termination at exit, independently of the IPC channel closing.
    child.once(child.pid === undefined ? "close" : "exit", () => {
      try {
        if (lstatSync(destination, { throwIfNoEntry: false })) unlinkSync(destination);
        const socket = lstatSync(source, { throwIfNoEntry: false });
        if (socket?.isSocket() && socket.uid === account.uid) unlinkSync(source);
        removeEmptyDirectory(staging);
        resolve();
      } catch (error) {
        reject(errorFrom(error));
      }
    });
  });
  void exited.catch(() => undefined);
  const close = async () => {
    if (child.connected) child.disconnect();
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    const kill = () => {
      if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
      try {
        child.kill("SIGKILL");
      } catch (error) {
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Failed,
          { operation: "stop account worker", uid: account.uid },
          error,
        );
      }
    };
    const timer = setTimeout(kill, shutdownMs);
    timer.unref();
    try {
      await bounded(exited, shutdownMs * 2, "shutdown");
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    await bounded(
      new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", () => {
          reject(new Error("The Workbench account worker stopped before startup"));
        });
        child.once("message", (message: unknown) => {
          if (message === workerReady) resolve();
          else reject(new Error("The Workbench account worker returned an invalid startup response"));
        });
      }),
      startupMs,
      "startup",
    );
    signal.throwIfAborted();
    renameSync(source, destination);
    const listener = lstatSync(destination);
    if (!listener.isSocket() || listener.uid !== account.uid)
      throw new Error("The Workbench account worker did not publish an authorized socket");
    return {
      forward: (request: IncomingMessage, response: ServerResponse) =>
        forwardAccountRequest(destination, token, request, response),
      close,
      exited,
    };
  } catch (error) {
    await settleCleanup([close], error);
    throw error;
  }
}

interface WorkerUse {
  worker: ReturnType<typeof openWorker>;
  account: ServiceAccount;
  cancellation: AbortController;
  requests: number;
  idle?: ReturnType<typeof setTimeout>;
  retiring?: Promise<void>;
}

function removeEmptyDirectory(path: string): void {
  try {
    rmdirSync(path);
  } catch (error) {
    if (!["ENOENT", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

export class AccountWorkers {
  private readonly workers = new Map<number, WorkerUse>();
  private readonly workerPath: string;
  private closed = false;

  constructor(
    readonly distribution: string,
    readonly directory: string,
    readonly idleMilliseconds: number,
    private readonly platform = { serviceAccount, openWorker, accountWorkerPath },
  ) {
    this.workerPath = platform.accountWorkerPath();
    mkdirSync(directory, { mode: 0o700 });
    chmodSync(directory, 0o711);
    mkdirSync(join(directory, "ready"), { mode: 0o700 });
  }

  async request(identity: AccountIdentity, request: IncomingMessage, response: ServerResponse): Promise<void> {
    const use = await this.acquire(identity);
    try {
      const worker = await use.worker;
      if (!response.destroyed && !this.closed) await worker.forward(request, response);
    } catch (error) {
      throw new WebError(503, "The Workbench account worker is unavailable", { cause: errorFrom(error) });
    } finally {
      use.requests--;
      this.scheduleIdle(use);
    }
  }

  private assertOpen() {
    if (this.closed) throw new WebError(503, "Workbench service is stopping");
  }

  private async acquire(identity: AccountIdentity): Promise<WorkerUse> {
    for (;;) {
      this.assertOpen();
      const use = this.workers.get(identity.uid);
      if (use?.retiring) {
        await use.retiring;
        continue;
      }
      if (use && sameAccount(use.account, identity)) {
        clearTimeout(use.idle);
        use.requests++;
        return use;
      }
      const account = await this.platform.serviceAccount(identity.uid);
      this.assertOpen();
      if (use !== this.workers.get(identity.uid) || use?.retiring) continue;
      if (!account || !sameAccount(account, identity))
        throw new WebError(403, "The Workbench sign-in account is unavailable");
      if (use) {
        await this.retire(use);
        continue;
      }
      const cancellation = new AbortController();
      const worker = this.platform.openWorker(
        this.distribution,
        this.directory,
        account,
        this.workerPath,
        cancellation.signal,
      );
      const started: WorkerUse = { worker, account, cancellation, requests: 1 };
      this.workers.set(account.uid, started);
      const retire = () => {
        clearTimeout(started.idle);
        if (this.workers.get(account.uid) === started) this.workers.delete(account.uid);
      };
      void worker.then((value) => {
        void value.exited.then(retire, retire);
      }, retire);
      return started;
    }
  }

  private scheduleIdle(use: WorkerUse): void {
    if (
      this.workers.get(use.account.uid) !== use ||
      this.closed ||
      !this.idleMilliseconds ||
      use.requests !== 0 ||
      use.retiring
    )
      return;
    use.idle = setTimeout(() => {
      void this.retire(use).catch((error: unknown) => {
        diagnostic(
          LogLevel.Warn,
          DiagnosticOperation.WebService,
          DiagnosticOutcome.Failed,
          { operation: "retire idle worker", uid: use.account.uid },
          error,
        );
      });
    }, this.idleMilliseconds);
    use.idle.unref();
  }

  private retire(use: WorkerUse): Promise<void> {
    if (use.retiring) return use.retiring;
    clearTimeout(use.idle);
    use.retiring = use.worker
      .then(
        (worker) => worker.close(),
        () => undefined,
      )
      .then(
        () => {
          if (this.workers.get(use.account.uid) === use) this.workers.delete(use.account.uid);
        },
        (error: unknown) => {
          delete use.retiring;
          this.scheduleIdle(use);
          throw new WebError(503, "The previous account worker is still stopping", { cause: errorFrom(error) });
        },
      );
    return use.retiring;
  }

  private shutdown?: Promise<void>;
  close(): Promise<void> {
    this.closed = true;
    this.shutdown ??= this.drain();
    return this.shutdown;
  }
  private async drain(): Promise<void> {
    // Start stops concurrently. Collect every error before removing the socket directories.
    const results = await Promise.allSettled(
      [...this.workers.values()].map((use) => {
        use.cancellation.abort();
        return this.retire(use);
      }),
    );
    await settleCleanup([
      ...results.flatMap((result) =>
        result.status === "rejected"
          ? [
              () => {
                throw errorFrom(result.reason);
              },
            ]
          : [],
      ),
      () => {
        removeEmptyDirectory(join(this.directory, "ready"));
      },
      () => {
        removeEmptyDirectory(this.directory);
      },
    ]);
  }
}
