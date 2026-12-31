import { createHash } from "node:crypto";
import { open, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { readArchiveIndex } from "../../core/records/archive-store.js";
import { closeSync, constants, createReadStream, fstatSync, openSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { basename, join } from "node:path";
import { DiagnosticOperation } from "../../core/diagnostics/diagnostics.mjs";
import { ownedPath } from "../../core/runtime/paths.js";
import { WebError } from "./errors.js";
import { streamFailure } from "./observability.js";

/** The descriptor has one owner throughout header construction, streaming, and client cancellation. */
export function sendDownload(response: ServerResponse, directory: string, path: string): void {
  if (response.destroyed) return;
  const absolute = ownedPath(directory, path);
  const descriptor = openSync(absolute, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW));
  let transferred = false;
  try {
    const stat = fstatSync(descriptor);
    if (!stat.isFile()) throw new WebError(404, "supporting file is not a regular file");
    response.setHeader("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}`);
    const stream = createReadStream(absolute, { fd: descriptor, autoClose: true });
    transferred = true;
    stream.on("error", (error) => {
      streamFailure(response, DiagnosticOperation.SupportingFile, error);
    });
    response.once("close", () => stream.destroy());
    try {
      response.writeHead(200, { "content-type": "application/octet-stream", "content-length": stat.size });
      stream.pipe(response);
    } catch (error) {
      stream.destroy();
      throw error;
    }
  } finally {
    if (!transferred) closeSync(descriptor);
  }
}

/** Immutable Git blobs stream directly, including large evidence files; no working copy is created. */
export function sendArchivedDownload(
  response: ServerResponse,
  source: { repository: string; revision: string },
  path: string,
): void {
  if (response.destroyed) return;
  const archive = readArchiveIndex(source.repository, source.revision),
    entry = archive.files.get(path);
  if (!entry) throw new WebError(404, "archived supporting file not found");
  sendGitDownload(response, archive.repository, entry.oid, path, archive.sizes.get(path));
}

export function sendGitDownload(
  response: ServerResponse,
  repository: string,
  oid: string,
  path: string,
  size?: number,
): void {
  if (response.destroyed) return;
  const child = spawn("git", ["-C", repository, "cat-file", "blob", oid], {
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  });
  let errorText = "";
  child.stderr.on("data", (bytes: Buffer) => {
    errorText = (errorText + bytes.toString()).slice(0, 4096);
  });
  child.once("error", (error) => {
    streamFailure(response, DiagnosticOperation.SupportingFile, error);
  });
  child.stdout.once("error", (error) => {
    streamFailure(response, DiagnosticOperation.SupportingFile, error);
  });
  response.once("close", () => {
    child.stdout.destroy();
    child.kill();
  });
  child.once("close", (code) => {
    if (response.destroyed) return;
    if (code === 0) response.end();
    else
      streamFailure(response, DiagnosticOperation.SupportingFile, new Error(`Git blob download failed: ${errorText}`));
  });
  response.setHeader("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(basename(path))}`);
  response.writeHead(200, {
    "content-type": "application/octet-stream",
    ...(size === undefined ? {} : { "content-length": size }),
  });
  child.stdout.pipe(response, { end: false });
}

// A reviewed download must survive edits after the comparison. Never publish a
// prefix of the wrong version. Keep the temporary copy only until HTTP closes.
export async function sendReviewedDownload(response: ServerResponse, directory: string, path: string, oid: string) {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) throw new WebError(400, "Invalid attachment version");
  const source = ownedPath(directory, path);
  const scratch = await mkdtemp(join(tmpdir(), "workbench-evidence-"));
  const filename = basename(path);
  const cleanup = () => rm(scratch, { force: true, recursive: true });
  try {
    const input = await open(source, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW));
    try {
      const stat = await input.stat();
      if (!stat.isFile()) throw new WebError(404, "Invalid attachment");
      const hash = createHash(oid.length === 64 ? "sha256" : "sha1").update("blob " + String(stat.size) + "\0");
      const output = await open(join(scratch, filename), "wx", 0o600);
      try {
        const buffer = Buffer.allocUnsafe(65536);
        for (let offset = 0; offset < stat.size;) {
          if (response.destroyed) throw new WebError(409, "Download cancelled");
          const { bytesRead } = await input.read(buffer, 0, Math.min(buffer.length, stat.size - offset), offset);
          if (!bytesRead) throw new WebError(409, "Attachment truncated");
          const chunk = buffer.subarray(0, bytesRead);
          hash.update(chunk);
          await output.writeFile(chunk);
          offset += bytesRead;
        }
        if (hash.digest("hex") !== oid || (await input.stat()).size !== stat.size)
          throw new WebError(409, "Attachment changed. Refresh the experiment review.");
      } finally {
        await output.close();
      }
    } finally {
      await input.close();
    }
    if (response.destroyed) {
      await cleanup();
      return;
    }
    response.once("close", () => {
      void cleanup().catch((error: unknown) => {
        streamFailure(response, DiagnosticOperation.SupportingFile, error);
      });
    });
    sendDownload(response, scratch, filename);
  } catch (error) {
    await cleanup();
    throw error;
  }
}
