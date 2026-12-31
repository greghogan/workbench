import { reviewEntry } from "../../core/git/git-snapshot.js";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { constants } from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { formatBytes } from "../../core/runtime/byte-size.js";
import { ownedPath } from "../../core/runtime/paths.js";
import { WebError } from "../http/errors.js";
import { routeURL } from "../routes/locations.js";
import { Route } from "../routes/routes.js";
import { sourceQuery } from "../routes/sources.js";
import type { ViewContext } from "../workspace/view-context.js";
import type { ReviewGroup } from "../workspace/workspace-service.js";

import { sample, type AttachmentSample } from "../../core/review/attachment-sample.js";
type Preview = AttachmentSample & { oid: string };
export async function inspectAttachment(
  context: ViewContext,
  owner: string,
  changes: ReviewGroup["changes"],
  path: string,
): Promise<Preview> {
  const change = changes.find((entry) => entry.path === path);
  const record = context.index.reviews.byOwner.get(owner)?.record;
  const known = record && context.document(record.id).files.find((f) => f.path === path);
  if (!change && !known) throw new WebError(404, "Unknown experiment attachment");
  const expected = change && !change.after.startsWith("000000:") ? reviewEntry(change.after).oid : undefined;
  const scanned = expected && context.index.snapshot.review.samples?.get(path);
  if (expected && scanned && scanned.oid === expected) return scanned;
  const preview = sample(16384);
  if (change?.after.startsWith("000000:")) {
    const { oid } = reviewEntry(change.before);
    const child = spawn("git", ["-C", context.root, "cat-file", "blob", oid], {
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const done = once(child, "close");
    void done.catch(() => undefined);
    try {
      for await (const part of child.stdout as AsyncIterable<Buffer>) preview.observe(part);
      if ((await done)[0] !== 0) throw new WebError(409, "Removed attachment unavailable");
      return { ...preview.finish(), oid };
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
  }
  const file = await open(
    ownedPath(context.root, path),
    constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK),
  );
  try {
    const before = await file.stat();
    if (!before.isFile()) throw new WebError(404, "Invalid attachment");
    const hash = createHash(expected?.length === 64 ? "sha256" : "sha1").update("blob " + String(before.size) + "\0");
    for await (const part of file.createReadStream({
      autoClose: false,
      end: Math.max(0, before.size - 1),
    }) as AsyncIterable<Buffer>) {
      hash.update(part);
      preview.observe(part);
    }
    const oid = hash.digest("hex");
    const after = await file.stat();
    if ((expected && oid !== expected) || before.size !== after.size || before.ctimeMs !== after.ctimeMs)
      throw new WebError(409, "Attachment changed. Refresh the experiment review.");
    return { ...preview.finish(), oid };
  } finally {
    await file.close();
  }
}
export function experimentFiles(
  context: ViewContext,
  owner: string,
  changes: ReviewGroup["changes"],
  selected: string | undefined,
  inspected?: Preview,
) {
  const group = context.index.reviews.byOwner.get(owner);
  const id = group?.record?.id;
  const entries = new Map(changes.map((file) => [file.path, file]));
  const sizes = new Map(id ? context.document(id).files.map((file) => [file.path, file.size]) : []);
  const paths = new Set([...entries.keys(), ...sizes.keys()]);
  if (!paths.size) return null;
  const base = owner.slice(0, -3) + "/";
  const rows = Array.from(paths)
    .sort()
    .map((path, index) => {
      const change = entries.get(path);
      const removed = change?.after.startsWith("000000:");
      const status = !change
        ? "Unchanged"
        : removed
          ? "Deleted"
          : change.before.startsWith("000000:")
            ? "Added"
            : "Modified";
      const open = path === selected && !!inspected;
      const data = open ? inspected : undefined;
      const href = removed
        ? routeURL(Route.HistoryFile, { commit: context.index.snapshot.review.head, path, side: "after" })
        : id && data
          ? routeURL(Route.File, { ...sourceQuery(context), id, path, download: "1", blob: data.oid })
          : undefined;
      const summary = data ?? context.index.snapshot.review.samples?.get(path);
      const size = summary?.size ?? sizes.get(path);
      const inspect = routeURL(Route.Review, { ...sourceQuery(context), path: owner, attachment: path });
      const panel = "attachment-" + String(index);
      return (
        <>
          <tr data-attachment-row="">
            <td>
              <button
                data-preview={open ? undefined : inspect}
                data-evidence={path}
                type="button"
                aria-expanded={open}
                aria-controls={panel}
              >
                {path.startsWith(base) ? path.slice(base.length) : path}
              </button>
            </td>
            <td>{status}</td>
            <td>{summary?.lines?.toLocaleString("en-US") ?? "—"}</td>
            <td>{size === undefined ? "—" : formatBytes(size)}</td>
          </tr>
          <tr hidden={!open} id={panel}>
            <td colSpan={4}>
              {open && (
                <>
                  {data?.preview !== undefined ? (
                    <pre>{data.preview}</pre>
                  ) : (
                    <p>{data ? "Binary file" : "Preview unavailable"}</p>
                  )}
                  {href && (
                    <a href={href} download>
                      Download full file
                    </a>
                  )}
                </>
              )}
            </td>
          </tr>
        </>
      );
    });
  return (
    <section aria-label="Attachments">
      <h2>Attachments</h2>
      <table class="experiment-files">
        <thead>
          <tr>
            <th>Filename</th>
            <th>Change</th>
            <th>Lines</th>
            <th>Size</th>
          </tr>
        </thead>
        <tbody>{rows}</tbody>
      </table>
    </section>
  );
}
