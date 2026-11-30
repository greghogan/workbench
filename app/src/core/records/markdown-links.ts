import MarkdownIt, { type Token } from "markdown-it";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
const parser = new MarkdownIt({ html: true });

export function leadingMarkdownTitle(tokens: readonly Token[]): string | undefined {
  return tokens[0]?.type === "heading_open" && tokens[0].tag === "h1" && tokens[1]?.type === "inline"
    ? tokens[1].content
    : undefined;
}

export function markdownHeadingId(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}_\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/^-|-$/g, "");
}

/** A literal "name-1" can also be the second occurrence of "name". Reserve both. */
export function nextHeadingId(text: string, used: Map<string, number>): string {
  const base = markdownHeadingId(text);
  let suffix = used.get(base) ?? 1;
  let id = base;
  while (used.has(id)) id = base + "-" + String(suffix++);
  used.set(base, suffix);
  if (id !== base) used.set(id, 1);
  return id;
}

export function markdownAnchors(contents: string): Set<string> {
  const used = new Map<string, number>();
  const tokens = parser.parse(contents, {});
  for (const [index, token] of tokens.entries()) {
    if (token.type === "heading_open") nextHeadingId(tokens[index + 1]?.content ?? "", used);
  }
  return new Set(used.keys());
}

/** Separate URL delimiters before decoding. Encoded # and ? are filename characters. */
export function markdownDestination(href: string) {
  if (/^(?:https?:\/\/|mailto:)/i.test(href)) return { external: true } as const;
  const hash = href.indexOf("#");
  try {
    const path = decodeURIComponent(href.slice(0, hash < 0 ? undefined : hash).split("?")[0] ?? "");
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path) || /[\\\0]/.test(path)) return;
    const anchor = hash < 0 ? "" : decodeURIComponent(href.slice(hash + 1)).toLowerCase();
    return { external: false, path, anchor } as const;
  } catch {
    return;
  }
}

/** Encode a filesystem path as one Markdown link destination, without inventing a fragment or query. */
export function markdownPath(path: string): string {
  return encodeURI(path.split(sep).join("/"))
    .replaceAll("#", "%23")
    .replaceAll("?", "%3F")
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
}

export function markdownLabel(value: string): string {
  return value.replace(/[\\[\]]/g, "\\$&");
}

/** CommonMark resolves reference definitions and excludes code examples and comments. */
export function markdownLinks(contents: string): { target: string; image: boolean }[] {
  return parser.parse(contents, {}).flatMap((block) =>
    (block.children ?? []).flatMap((token) => {
      const image = token.type === "image";
      const target = image ? token.attrGet("src") : token.type === "link_open" ? token.attrGet("href") : null;
      return typeof target === "string" && target ? [{ target, image }] : [];
    }),
  );
}

export function markdownImages(contents: string): string[] {
  return markdownLinks(contents)
    .filter(({ image }) => image)
    .map(({ target }) => target);
}

/** Literal examples are source text, not links or task steps to interpret and rewrite. */
export function markdownLiteralLines(contents: string): ReadonlySet<number> {
  const lines = new Set<number>();
  for (const token of parser.parse(contents, {}))
    if (["fence", "code_block", "html_block"].includes(token.type) && token.map)
      for (let line = token.map[0]; line < token.map[1]; line++) lines.add(line);
  return lines;
}

/** Copy only sections that the reference author marked as usable in a starter. */
export function starterMarkdown(contents: string, titles: readonly string[]) {
  const lines = contents.split(/\r?\n/);
  const tokens = parser.parse(contents, {});
  const headings = tokens.flatMap((token, index) =>
    token.type === "heading_open" && token.tag === "h2" && token.level === 0 && token.map
      ? [{ start: token.map[0], title: tokens[index + 1]?.content }]
      : [],
  );
  const sections = headings.flatMap(({ start, title }, index) =>
    title && titles.includes(title)
      ? [
          lines
            .slice(start, headings[index + 1]?.start)
            .join("\n")
            .trimEnd(),
        ]
      : [],
  );
  // A starter keeps its docs gate even when the executable example was introduced
  // in a repository-specific section. Preserve the original command and output.
  const selected = sections.join("\n\n");
  for (const token of tokens) {
    if (token.type !== "fence" || token.info.trim() !== "console" || !token.map) continue;
    const sample = lines.slice(...token.map).join("\n");
    if (!selected.includes(sample)) sections.push(sample);
  }
  return sections;
}

/** Relocate link destinations without reserializing human-authored Markdown or touching code examples. */
export function relocateMarkdownLinks(
  contents: string,
  source: string,
  destination: string,
  options: {
    absolute?: boolean;
    mapTarget?: (path: string, suffix: string) => { path: string; suffix?: string } | undefined;
  } = {},
): string {
  const lines = contents.split(/(?<=\n)/);
  const code = markdownLiteralLines(contents);
  const target = (href: string): string => {
    if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(href) || isAbsolute(href)) return href;
    const match = /^([^?#]*)([?#].*)?$/.exec(href);
    if (!match) return href;
    let path: string;
    try {
      path = decodeURIComponent(match[1] ?? "").replace(/\\([() ])/g, "$1");
    } catch {
      return href;
    }
    const original = path ? resolve(dirname(source), path) : source;
    const mapped = options.mapTarget ? options.mapTarget(original, match[2] ?? "") : { path: original };
    const resolved = mapped?.path;
    if (resolved === undefined) return href;
    const relocated = options.absolute ? resolved : relative(dirname(destination), resolved);
    return markdownPath(relocated) + (mapped?.suffix ?? match[2] ?? "");
  };
  return lines
    .map((line, lineNumber) => {
      if (code.has(lineNumber)) return line;
      const edits: { start: number; end: number; value: string }[] = [];
      const replace = (start: number, end: number) => {
        const href = line.slice(start, end);
        const value = target(href);
        if (href !== value) edits.push({ start, end, value });
      };
      const definition = /^ {0,3}\[[^\]]+\]:\s*(<[^>]+>|\S+)/.exec(line);
      if (definition?.[1]) {
        const start = line.indexOf(definition[1], definition[0].indexOf(":") + 1);
        replace(
          start + (definition[1].startsWith("<") ? 1 : 0),
          start + definition[1].length - (definition[1].endsWith(">") ? 1 : 0),
        );
      } else {
        for (let index = 0; index < line.length; index++) {
          if (line[index] === "\\") {
            index++;
            continue;
          }
          if (line[index] === "`") {
            let end = index + 1;
            while (line[end] === "`") end++;
            const closing = line.indexOf(line.slice(index, end), end);
            index = closing < 0 ? end - 1 : closing + end - index - 1;
            continue;
          }
          if (line[index] !== "]" || line[index + 1] !== "(" || line.lastIndexOf("[", index) < 0) continue;
          let start = index + 2;
          while (/\s/.test(line[start] ?? "") && start < line.length) start++;
          const angle = line[start] === "<";
          if (angle) start++;
          let end = start,
            depth = 0;
          for (; end < line.length; end++) {
            const character = line[end];
            if (character === "\\") {
              end++;
              continue;
            }
            if (angle) {
              if (character === ">") break;
            } else if (character === "(") depth++;
            else if (character === ")") {
              if (!depth) break;
              depth--;
            } else if (/\s/.test(character ?? "")) break;
          }
          if (end < line.length) replace(start, end);
          index = end;
        }
      }
      for (const edit of edits.reverse()) line = line.slice(0, edit.start) + edit.value + line.slice(edit.end);
      return line;
    })
    .join("");
}
