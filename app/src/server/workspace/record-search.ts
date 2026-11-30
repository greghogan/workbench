import { setImmediate as yieldTurn } from "node:timers/promises";
import { readGitObjects } from "../../core/git/git-snapshot.js";
import { contentDigest, previewLimit, recordBytes, type BrowserRecord } from "../../core/records/record-service.js";
import { WeightedCache } from "../../core/storage/weighted-cache.js";
import type { WorkspaceSnapshot } from "./workspace-service.js";

function recordMetadataMatches(record: BrowserRecord, query: string): boolean {
  return [record.id, record.title, record.summary, record.status].join(" ").toLowerCase().includes(query);
}

export function searchRecordCandidates(candidates: readonly BrowserRecord[], query: string) {
  const metadata: string[] = [];
  const bodies: string[] = [];
  for (const record of candidates) (recordMetadataMatches(record, query) ? metadata : bodies).push(record.id);
  return { metadata, bodies };
}

/** Search snapshot bodies using bounded batches. The cache key follows the document bytes across refreshes. */
export class RecordBodySearch {
  private readonly text = new WeightedCache<string>(8 * 1024 * 1024);

  async find(
    snapshot: WorkspaceSnapshot,
    references: readonly string[],
    query: string,
    signal?: AbortSignal,
  ): Promise<string[]> {
    signal?.throwIfAborted();
    const wanted = new Set(references);
    const matching: string[] = [];
    const pending = new Map<string, { record: BrowserRecord; oid: string }[]>();
    let inspected = 0;
    for (const record of snapshot.records) {
      if (++inspected % 256 === 0) await yieldTurn(undefined, { signal });
      if (!wanted.has(record.id)) continue;
      const document = snapshot.documents.get(record.id);
      if (!document || document.body.state === "unavailable") continue;
      const cached = this.text.get(document.digest);
      if (cached !== undefined) {
        if (cached.includes(query)) matching.push(record.id);
      } else if (document.body.state === "loaded") {
        if (this.matches(document.digest, document.body.contents, query)) matching.push(record.id);
      } else {
        const oid = document.body.object ?? record.archive?.oid;
        if (oid) {
          const repository = record.archive?.repository ?? snapshot.root;
          const entries = pending.get(repository) ?? [];
          entries.push({ record, oid });
          pending.set(repository, entries);
        } else {
          try {
            if (this.matchesBytes(document.digest, recordBytes(record), query)) matching.push(record.id);
          } catch {
            // A body may have disappeared since acquisition. Metadata remains searchable.
          }
        }
      }
    }
    for (const [repository, entries] of pending)
      for (let offset = 0; offset < entries.length; offset += 16) {
        await yieldTurn(undefined, { signal });
        const batch = entries.slice(offset, offset + 16);
        const bodies = readGitObjects(
          repository,
          batch.map(({ oid }) => oid),
          previewLimit,
          { omitOversized: true },
        );
        for (const { record, oid } of batch) {
          const body = bodies.get(oid);
          const digest = snapshot.documents.get(record.id)?.digest;
          if (body && digest && this.matchesBytes(digest, body, query)) matching.push(record.id);
        }
      }
    for (const plan of snapshot.tasks.plans) {
      if (++inspected % 256 === 0) await yieldTurn(undefined, { signal });
      if (wanted.has(plan.reference) && plan.contents.toLowerCase().includes(query)) matching.push(plan.reference);
    }
    return matching;
  }

  private matchesBytes(digest: string, body: Buffer, query: string): boolean {
    return contentDigest(body) === digest && this.matches(digest, body.toString("utf8"), query);
  }

  private matches(digest: string, contents: string, query: string): boolean {
    const text = contents.toLowerCase();
    this.text.set(digest, text, 2 * (digest.length + text.length));
    return text.includes(query);
  }
}
