import type { ComponentChildren, JSX } from "preact";
import { renderToString } from "preact-render-to-string";
import MarkdownIt, { type Env, type Token, type MarkdownIt as MarkdownParser } from "markdown-it";
import { dirname, resolve, relative, posix } from "node:path";
import { splitFrontmatter } from "../../core/records/record-document.js";
import { yamlMetadata } from "../../core/records/record-metadata.js";
import type { BrowserRecord } from "../../core/records/record-service.js";
import type { RecordLookup } from "../../core/records/record-lookup.js";
import { recordURL, routeURL } from "../routes/locations.js";
import { Route } from "../routes/routes.js";
import { metadataSections } from "./record-content.js";
import { referenceAttributes } from "./record-links.js";
import { normalizedNumber } from "../../core/records/record-identity.js";
import { experimentIsResult } from "../../core/experiments/experiment-workflow.js";
import { isDocumentationSvg, isSvg } from "../documents/document-image.js";
import { required } from "../../core/runtime/invariants.js";
import { diagramView, diagramComparisonView } from "./diagram-view.js";
import { markdownHeadingId } from "../../core/records/markdown-links.js";
const documentPrefix = "document-";

export type RenderedImages = Map<string, Set<string>>;
interface MarkdownEnvironment extends Env {
  renderedImages?: RenderedImages;
}

/** Raw HTML remains visible text; local links resolve only to registered records or their owned files. */
export type MarkdownRecord = Pick<BrowserRecord, "directory" | "path"> & {
  title?: string;
  scope?: string;
  type?: BrowserRecord["type"];
  history?: { commit: string; paths: ReadonlySet<string>; location?: (path: string) => string };
  planFiles?: { reference: string; files: ReadonlyMap<string, string>; version?: "approved"; base?: string };
};
function planFilePath(record: NonNullable<MarkdownRecord["planFiles"]>, relative: string): string {
  const resolved = posix.normalize(posix.join(record.base ?? "", relative));
  return record.base === undefined ? resolved.replace(/^files\//, "") : resolved;
}
export function markdownParser(
  record: MarkdownRecord | undefined,
  records: RecordLookup,
  prefix = documentPrefix,
  headings = new Map<string, number>(),
): MarkdownParser {
  const destination = (target: BrowserRecord): string =>
    record?.history
      ? (record.history.location?.(target.path) ??
        routeURL(Route.History, { commit: record.history.commit, path: target.path }))
      : recordURL(target.id);
  const parser = new MarkdownIt({ html: false, linkify: false, typographer: false });
  const owner = record
    ? (records.path(resolve(record.directory, record.path)) ?? records.owner(resolve(record.directory, record.path)))
    : undefined;
  parser.core.ruler.after("inline", "record-references", (state) => {
    for (const block of state.tokens) {
      if (!block.children) continue;
      let links = 0;
      block.children = block.children.flatMap((token) => {
        if (token.type === "link_open") links++;
        if (token.type === "link_close") links--;
        if (token.type !== "text" || links) return [token];
        const output: Token[] = [];
        let offset = 0;
        const pattern =
          /(?<![\p{L}\p{N}_:/-])(?:([a-z][a-z0-9_-]*):)?(?:(ADR|TSK|EXP|ENV|CIT|REL)-([0-9a-z][0-9a-z_]*)|plan\/([a-z][a-z0-9_-]{0,119}))(?![\p{L}\p{N}_/-])/giu;
        for (const match of token.content.matchAll(pattern)) {
          const scope = match[1]?.toLowerCase() ?? record?.scope ?? owner?.scope;
          if (!scope) continue;
          const reference = match[4]
            ? `${scope}:plan/${match[4]}`
            : match[2] && match[3]
              ? `${scope}:${match[2].toUpperCase()}-${normalizedNumber(match[3])}`
              : undefined;
          const target = reference ? records.record(reference) : undefined;
          if (!target) continue;
          const text = (value: string) => {
            const part = new state.Token("text", "", 0);
            part.content = value;
            return part;
          };
          if (match.index > offset) output.push(text(token.content.slice(offset, match.index)));
          const open = new state.Token("link_open", "a", 1);
          // Compare the record identity. Resolve the side's URL and preview metadata when rendering.
          open.attrSet("data-record-reference", target.id);
          output.push(open, text(match[0]), new state.Token("link_close", "a", -1));
          offset = match.index + match[0].length;
        }
        if (!output.length) return [token];
        if (offset < token.content.length) {
          const tail = new state.Token("text", "", 0);
          tail.content = token.content.slice(offset);
          output.push(tail);
        }
        return output;
      });
    }
  });
  const safeLink = (href: string): { href: string; target?: BrowserRecord } | undefined => {
    if (href.startsWith("#")) return { href: href === "#" ? "#main" : "#" + prefix + href.slice(1) };
    if (/^(https?:|mailto:)/i.test(href)) return { href };
    if (!record || /^[a-z][a-z\d+.-]*:/i.test(href) || href.startsWith("//")) return undefined;
    let decoded: string;
    try {
      decoded = decodeURIComponent(href.split("#")[0] ?? "");
    } catch {
      return undefined;
    }
    const fragment = href.includes("#") ? "#" + documentPrefix + href.slice(href.indexOf("#") + 1) : "";
    if (record.planFiles) {
      const name = planFilePath(record.planFiles, decoded);
      if (!record.planFiles.files.has(name)) return undefined;
      return {
        href:
          routeURL(Route.PlanFile, {
            id: record.planFiles.reference,
            path: name,
            ...(record.planFiles.version ? { version: record.planFiles.version } : {}),
          }) + fragment,
      };
    }
    const target = resolve(record.directory, dirname(record.path), decoded);
    if (record.history) {
      const path = relative(record.directory, target).replaceAll("\\", "/");
      const linked = records.path(target);
      return record.history.paths.has(path)
        ? {
            href:
              (record.history.location?.(path) ?? routeURL(Route.History, { commit: record.history.commit, path })) +
              fragment,
            ...(linked ? { target: linked } : {}),
          }
        : undefined;
    }
    const linked = records.path(target);
    if (linked)
      return {
        href: destination(linked) + fragment,
        target: linked,
      };
    const owner = records.owner(target);
    if (owner)
      return {
        href:
          routeURL(Route.File, { id: owner.id, path: relative(owner.directory, target).replaceAll("\\", "/") }) +
          fragment,
      };
    return undefined;
  };
  parser.renderer.rules.heading_open = (tokens, index, options, _environment: unknown, renderer) => {
    const token = tokens[index];
    const text = tokens[index + 1]?.content ?? "";
    const base = markdownHeadingId(text);
    const count = headings.get(base) ?? 0;
    headings.set(base, count + 1);
    token?.attrSet("id", prefix + (count ? `${base}-${String(count)}` : base));
    return renderer.renderToken(tokens, index, options);
  };
  parser.renderer.rules.link_open = (tokens, index, options, _environment: unknown, renderer) => {
    const token = tokens[index];
    if (token) {
      const reference = String(token.attrGet("data-record-reference") ?? "");
      const target = reference ? records.record(reference) : undefined;
      const link = target ? { href: destination(target), target } : safeLink(String(token.attrGet("href") ?? ""));
      token.attrSet("href", link?.href ?? "#unavailable-link");
      if (link?.target)
        for (const [key, value] of Object.entries(referenceAttributes(link.target))) token.attrSet(key, value);
      if (!link) token.attrSet("title", "This link is outside the registered record views.");
      token.attrSet("rel", "noreferrer noopener");
    }
    return renderer.renderToken(tokens, index, options);
  };
  // Fixed wrappers keep wide authored tables scrollable and keyboard-accessible within the document.
  parser.renderer.rules.table_open = (tokens, index, options, _environment: unknown, renderer) =>
    '<div class="table-wrap" role="region" aria-label="Document table" tabindex="0">' +
    renderer.renderToken(tokens, index, options);
  parser.renderer.rules.table_close = (tokens, index, options, _environment: unknown, renderer) =>
    renderer.renderToken(tokens, index, options) + "</div>";
  parser.renderer.rules.image = (tokens, index, _options, environment?: MarkdownEnvironment) => {
    const token = tokens[index],
      alt = token?.content ?? "",
      source = String(token?.attrGet("src") ?? "");
    if (record?.planFiles && source) {
      try {
        const relative = decodeURIComponent(source);
        if (!/^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(relative)) {
          const name = planFilePath(record.planFiles, relative);
          const image = record.planFiles.files.get(name);
          if (image && isSvg(name)) {
            if (environment?.renderedImages) {
              const versions = environment.renderedImages.get(name) ?? new Set<string>();
              versions.add(image);
              environment.renderedImages.set(name, versions);
            }
            return renderToString(
              <img
                src={routeURL(Route.PlanFile, {
                  id: record.planFiles.reference,
                  path: name,
                  image,
                  ...(record.planFiles.version ? { version: record.planFiles.version } : {}),
                })}
                alt={alt}
                loading="lazy"
              />,
            );
          }
        }
      } catch {
        // Preserve alternate text when an image path cannot be resolved.
      }
    }
    if (record && owner && !record.history && !owner.archive && !owner.collection && !owner.local && source) {
      let path = "";
      try {
        const target = decodeURIComponent(source);
        if (!/^(?:[a-z][a-z\d+.-]*:|[/\\])/i.test(target))
          path = relative(record.directory, resolve(record.directory, dirname(record.path), target)).replaceAll(
            "\\",
            "/",
          );
      } catch {
        // Preserve readable image text for malformed destinations.
      }
      if (isDocumentationSvg(path))
        return renderToString(<img src={routeURL(Route.DocumentImage, { path })} alt={alt} loading="lazy" />);
    }
    return renderToString(<span class="muted">[Image: {alt}]</span>);
  };
  const fence = required(parser.renderer.rules.fence, "Markdown code renderer is unavailable");
  parser.renderer.rules.fence = (tokens, index, options, environment, renderer) => {
    const token = tokens[index];
    return token?.info.trim().split(/\s+/, 1)[0]?.toLowerCase() === "mermaid"
      ? renderToString(diagramView(token.content))
      : fence(tokens, index, options, environment, renderer);
  };
  parser.renderer.rules.review_diagram = (tokens, index, options, environment, renderer) => {
    const token = tokens[index];
    if (!token) return "";
    const attribute = (name: string) => {
      const value = token.attrGet(name);
      return value === null ? null : String(value);
    };
    const side = attribute("side");
    if (side !== "unified" && side !== "previous" && side !== "current")
      throw new Error("Invalid diagram comparison side");
    const source = renderer.renderInline(token.children ?? [], options, environment);
    return renderToString(
      diagramComparisonView(
        attribute("before"),
        attribute("after"),
        attribute("comparison") ?? "",
        side,
        <pre>
          <code class="language-mermaid" dangerouslySetInnerHTML={{ __html: source }} />
        </pre>,
      ),
    );
  };
  return parser;
}

/** The renderer accepts only tokens produced with raw HTML disabled and trusted review annotations. */
export function markdownTokens(
  parser: MarkdownParser,
  tokens: Token[],
  anchor = "",
  environment: MarkdownEnvironment = {},
): JSX.Element {
  return (
    <article
      class="document"
      dangerouslySetInnerHTML={{ __html: anchor + parser.renderer.render(tokens, parser.options, environment) }}
    />
  );
}

export function markdown(
  contents: string,
  record: MarkdownRecord | undefined,
  records: RecordLookup,
  pageTitle?: string,
  prefix = documentPrefix,
): JSX.Element {
  const headings = new Map<string, number>();
  const parser = markdownParser(record, records, prefix, headings);
  const parts = splitFrontmatter(contents);
  let metadata: ComponentChildren = null;
  if (parts) {
    try {
      const fields = yamlMetadata(parts.yaml),
        { status, ...rest } = fields;
      metadata = metadataSections(
        record?.type === "EXP" && typeof status === "string" && experimentIsResult(status)
          ? { "Candidate verdict": status, ...rest }
          : fields,
        records,
      );
    } catch {
      metadata = (
        <section>
          <h2>Metadata</h2>
          <p class="notice">Metadata could not be parsed. Exact source:</p>
          <pre class="source">{parts.yaml}</pre>
        </section>
      );
    }
  }
  const tokens = parser.parse(parts?.body ?? contents, {});
  let anchor = "";
  if (tokens[0]?.type === "heading_open" && tokens[0].tag === "h1" && tokens[1]?.content === pageTitle) {
    const id = markdownHeadingId(tokens[1]?.content ?? "");
    anchor = renderToString(<span id={prefix + id} />);
    headings.set(id, 1);
    tokens.splice(0, 3);
  }
  for (const token of tokens)
    if (["heading_open", "heading_close"].includes(token.type) && token.tag === "h1") token.tag = "h2";
  // MarkdownIt escapes document text and restricts links above; this is the sole raw HTML boundary.
  return (
    <>
      {metadata}
      {markdownTokens(parser, tokens, anchor)}
    </>
  );
}
