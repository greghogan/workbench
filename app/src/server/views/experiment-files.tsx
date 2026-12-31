import { readGitObjects, reviewEntry } from "../../core/git/git-snapshot.js";
import { workingBlob } from "../../core/review/proposed-review.js";
import { formatBytes } from "../../core/runtime/byte-size.js";
import { ownedPath } from "../../core/runtime/paths.js";
import { WebError } from "../http/errors.js";
import { routeURL } from "../routes/locations.js";
import { Route } from "../routes/routes.js";
import { sourceQuery } from "../routes/sources.js";
import type { ViewContext } from "../workspace/view-context.js";
import type { ReviewGroup } from "../workspace/workspace-service.js";

// Count physical lines across the whole file, including a final unterminated
// line. Never retain a whole row: a single JSONL entry can be several MiB.
function sample(limit: number) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const first = Buffer.alloc(limit),
    last = Buffer.alloc(limit);
  let size = 0,
    lines = 0,
    text = true,
    terminated = true;
  function observe(bytes: Buffer) {
    if (text) {
      try {
        decoder.decode(bytes, { stream: true });
      } catch {
        text = false;
      }
      if (bytes.includes(0)) text = false;
    }
    if (!text) {
      size += bytes.length;
      return;
    }
    for (let i = bytes.indexOf(10); i >= 0; i = bytes.indexOf(10, i + 1)) lines++;
    if (bytes.length) terminated = bytes.at(-1) === 10;
    if (size < limit) bytes.copy(first, size);
    const keep = Math.min(bytes.length, limit);
    last.copyWithin(0, keep);
    bytes.copy(last, limit - keep, bytes.length - keep);
    size += bytes.length;
  }
  function finish() {
    try {
      decoder.decode();
    } catch {
      text = false;
    }
    const omitted = Math.max(0, size - 2 * limit);
    const prefix = first.subarray(0, Math.min(size, limit));
    const suffix = last.subarray(limit - Math.min(limit, Math.max(0, size - limit)));
    return {
      size,
      lines: text ? lines + Number(!terminated) : undefined,
      preview: !text
        ? undefined
        : omitted
          ? new TextDecoder().decode(prefix, { stream: true }) +
            "\n… " +
            formatBytes(omitted) +
            " omitted …\n" +
            suffix.toString("utf8").replace(/^�+/, "")
          : Buffer.concat([prefix, suffix]).toString("utf8"),
    };
  }
  return { observe, finish };
}

export function experimentFiles(
  context: ViewContext,
  owner: string,
  changes: ReviewGroup["changes"],
  selected: string | undefined,
) {
  const group = context.index.reviews.byOwner.get(owner);
  const id = group?.record?.id;
  const entries = new Map(changes.map((file) => [file.path, file]));
  const paths = new Set([...entries.keys(), ...(id ? context.document(id).files.map((file) => file.path) : [])]);
  if (!paths.size) return null;
  const base = owner.slice(0, -3) + "/";
  // Bound the total preview payload even for experiments with many files.
  const limit = Math.min(16384, Math.floor((1024 * 1024) / paths.size));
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
      const preview = sample(limit);
      let href: string | undefined;
      let data: ReturnType<typeof preview.finish> | undefined;
      if (removed && change) {
        const { oid } = reviewEntry(change.before);
        const bytes = readGitObjects(context.root, [oid], 2 * 1024 * 1024, { omitOversized: true }).get(oid);
        if (bytes) {
          preview.observe(bytes);
          data = preview.finish();
        }
        href = routeURL(Route.HistoryFile, { commit: context.index.snapshot.review.head, path, side: "after" });
      } else if (id) {
        const oid = change && reviewEntry(change.after).oid;
        const actual = workingBlob(
          ownedPath(context.root, path),
          oid?.length === 64 ? "sha256" : "sha1",
          preview.observe,
        );
        if (oid && actual !== oid) throw new WebError(409, "Attachment changed. Refresh the experiment review.");
        data = preview.finish();
        href = routeURL(Route.File, { ...sourceQuery(context), id, path, download: "1" });
      }
      const open = path === selected;
      const panel = "attachment-" + String(index);
      return (
        <>
          <tr data-attachment-row="">
            <td>
              <button type="button" aria-expanded={open} aria-controls={panel}>
                {path.startsWith(base) ? path.slice(base.length) : path}
              </button>
            </td>
            <td>{status}</td>
            <td>{data?.lines?.toLocaleString("en-US") ?? "—"}</td>
            <td>{data ? formatBytes(data.size) : "—"}</td>
          </tr>
          <tr hidden={!open} id={panel}>
            <td colSpan={4}>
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
