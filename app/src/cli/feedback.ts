import { basename } from "node:path";
import * as feedback from "../core/feedback/feedback.js";
export function addFeedback(title: string, report: Parameters<typeof feedback.addFeedback>[1], json: boolean): void {
  const path = feedback.addFeedback(title, report);
  const id = basename(path, ".md");
  console.log(json ? JSON.stringify({ id, path }) : "Created feedback " + id + " at " + path);
}

export function exportFeedback(id: string): void {
  console.log(JSON.stringify(feedback.exportFeedback(id), null, 2));
}

export function importFeedback(contents: string, json: boolean): void {
  let report: unknown;
  try {
    report = JSON.parse(contents) as unknown;
  } catch {
    throw new Error("Invalid feedback export");
  }
  const entry = feedback.importFeedback(report);
  console.log(json ? JSON.stringify(entry) : "Imported feedback " + entry.id + " at " + entry.path);
}
export function resolveFeedback(...args: Parameters<typeof feedback.resolveFeedback>): void {
  console.log(`Resolved feedback at ${feedback.resolveFeedback(...args)}`);
}
export function showFeedback(id: string, json = false): void {
  const record = feedback.readFeedback(id);
  console.log(json ? JSON.stringify(record, null, 2) : `${record.path}\n${record.contents}`);
}
export function queryFeedback(
  options: Parameters<typeof feedback.queryFeedback>[0] & { json?: boolean },
  query?: string,
): void {
  const results = feedback.queryFeedback(options, query);
  if (options.json) console.log(JSON.stringify(results, null, 2));
  else if (!results.length) console.log("No matching feedback.");
  else
    for (const result of results) {
      const route = result.target ? ", " + (result.source ? result.source + " → " : "to ") + result.target : "";
      console.log(`${result.id}: ${result.title} (${result.disposition}${route})`);
    }
}
