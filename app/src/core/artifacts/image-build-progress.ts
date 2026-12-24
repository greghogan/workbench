import { rmSync } from "node:fs";
import { readdir, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  diagnostic,
  DiagnosticOperation,
  DiagnosticOutcome,
  LogLevel,
  writeDiagnosticText,
} from "../diagnostics/diagnostics.mjs";
import { safeOutput } from "../diagnostics/terminal-output.js";
import { writeAtomic } from "../runtime/file-publication.mjs";
import { readBoundedFile, readBoundedFileAsync } from "../runtime/file-reads.js";
import { inspectProcessOwner, processGone } from "../storage/process-lock.js";
import { userDirectory } from "../storage/storage.js";
import { imageHash, imageProfileLock } from "./image-contract.js";
import type { ImageTool, ImageToolPhase } from "./image-tool-progress.mjs";

const tools = ["native", "nix", "guix", "ruby", "php", "perl", "rakudo", "erlang", "ghc"] as const;
const phases = ["snapshot", "acquire", "build", "configure", "compile", "install", "assemble", "verify"] as const;
type Tool = (typeof tools)[number];
type Phase = (typeof phases)[number];

interface ImageBuild {
  project: string;
  profile: string;
  tool: Tool;
  phase: Phase;
  host: string;
  target: string;
  started: number;
  since: number;
}

const duration = (ms: number) => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${String(seconds)}s` : `${String(Math.floor(seconds / 60))}m ${String(seconds % 60)}s`;
};
export function imageBuildLabel(build: ImageBuild, now = Date.now()): string {
  const execution = build.target === build.host ? "native" : `emulated on linux-${build.host}`;
  return `${build.project} / ${build.profile} · linux-${build.target} (${execution}) · ${build.tool} ${build.phase} · ${duration(now - build.since)} in phase, ${duration(now - build.started)} elapsed`;
}

/** Progress belongs to the same owner as the build and disappears when its operation lock is released. */
export class ImageBuildReporter {
  private readonly build: ImageBuild;
  private timer?: ReturnType<typeof setInterval>;
  private entry?: string;
  constructor(
    root: string,
    profile: string,
    private readonly builder: Tool,
    target: string,
    private readonly write = writeDiagnosticText,
  ) {
    const started = Date.now();
    this.build = {
      project: safeOutput(basename(root))
        .replace(/[\n\t]/g, " ")
        .slice(0, 120),
      profile,
      tool: builder,
      phase: "snapshot",
      host: process.arch,
      target,
      started,
      since: started,
    };
    // The unique process-lock token also ensures cleanup of a crashed build cannot race its successor.
    try {
      const lease = imageProfileLock(root, profile, target) + ".activity";
      const raw: unknown = JSON.parse(
        readBoundedFile(join(lease, "owner.json"), 256 * 1024, "image build owner").toString(),
      );
      const owner = inspectProcessOwner(raw);
      if (owner?.pid === process.pid)
        this.entry = join(activeDirectory(), `${imageHash(root)}.${profile}.${target}.${owner.token}`);
    } catch (error) {
      reportUnavailable(error);
    }
    this.announce();
  }
  set(phase: Phase, tool: Tool = this.builder): void {
    if (this.build.phase === phase && this.build.tool === tool) return;
    Object.assign(this.build, { phase, tool, since: Date.now() });
    this.announce();
  }
  native = (tool: ImageTool, phase: ImageToolPhase): void => {
    if (phase === "complete") this.set("build");
    else this.set(phase, tool);
  };
  private announce() {
    if (this.entry) {
      try {
        writeAtomic(this.entry, JSON.stringify(this.build), 0o600);
      } catch (error) {
        reportUnavailable(error);
      }
    }
    diagnostic(LogLevel.Info, DiagnosticOperation.Command, DiagnosticOutcome.Started, {
      command: "image build phase",
      ...this.build,
    });
    this.write(imageBuildLabel(this.build));
    if (this.timer) clearInterval(this.timer);
    this.timer = setInterval(
      () => {
        this.write(imageBuildLabel(this.build));
      },
      process.stderr.isTTY ? 60000 : 300000,
    );
    this.timer.unref();
  }
  close(): void {
    if (this.timer) clearInterval(this.timer);
    try {
      if (this.entry) rmSync(this.entry, { force: true });
    } catch (error) {
      reportUnavailable(error);
    }
  }
}

const activeDirectory = () => join(userDirectory("cache"), "active-image-builds");
function reportUnavailable(error: unknown) {
  diagnostic(
    LogLevel.Warn,
    DiagnosticOperation.Command,
    DiagnosticOutcome.Unavailable,
    { operation: "record image build progress" },
    error,
  );
}

function isBuild(value: unknown): value is ImageBuild {
  if (!value || typeof value !== "object") return false;
  const b = value as Partial<ImageBuild>;
  return (
    typeof b.project === "string" &&
    b.project.length <= 120 &&
    typeof b.profile === "string" &&
    /^[a-z][a-z0-9_-]*$/.test(b.profile) &&
    tools.some((tool) => tool === b.tool) &&
    phases.some((phase) => phase === b.phase) &&
    (b.target === "x64" || b.target === "arm64") &&
    (b.host === "x64" || b.host === "arm64") &&
    Number.isSafeInteger(b.started) &&
    Number.isSafeInteger(b.since)
  );
}

/** Only live operations register here. Historical receipt directories are never enumerated. */
export async function activeImageBuilds(scope?: string): Promise<string[]> {
  const directory = activeDirectory();
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const result: string[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || (scope && !entry.name.startsWith(scope + "."))) continue;
    const match = /^([a-f0-9]{64})\.([a-z][a-z0-9_-]*)\.(x64|arm64)\.([a-f0-9-]{36})$/.exec(entry.name);
    if (!match) continue;
    const [, project = "", profile = "", arch = "", token] = match;
    const path = join(directory, entry.name);
    const lease = join(
      userDirectory("cache"),
      "offline-profiles",
      project,
      `${profile}.${arch}.operation.activity`,
      "owner.json",
    );
    try {
      const owner = inspectProcessOwner(
        JSON.parse((await readBoundedFileAsync(lease, 256 * 1024, "image build owner")).toString()),
      );
      if (!owner) continue; // Another host may own this build on a shared filesystem.
      if (owner.token !== token || processGone(owner.pid)) {
        await unlink(path);
        continue;
      }
      const build: unknown = JSON.parse((await readBoundedFileAsync(path, 2048, "image build progress")).toString());
      if (isBuild(build)) result.push(imageBuildLabel(build));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") await unlink(path).catch(() => undefined);
    }
  }
  return result.sort();
}
