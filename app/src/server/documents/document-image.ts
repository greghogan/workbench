import { posix } from "node:path";
import type { ServerResponse } from "node:http";
import { SaxesParser, type SaxesTagPlain } from "saxes";
import { send } from "../http/http.js";

export interface SvgSize {
  width: number;
  height: number;
}

/** Image dimensions come from the bounded root header. The SVG is still served as a separate image. */
export function svgSize(bytes: Buffer): SvgSize | undefined {
  let root: SaxesTagPlain | undefined;
  const parser = new SaxesParser();
  parser.on("opentag", (tag) => {
    root ??= tag;
  });
  parser.on("error", (error) => {
    if (!root) throw error;
  });
  try {
    parser.write(bytes.subarray(0, 8192).toString("utf8"));
  } catch {
    return undefined;
  }
  if (root?.name !== "svg") return;

  const pixels = (value: string | undefined) =>
    value && /^\d*\.?\d+(?:px)?$/i.test(value.trim()) ? Number.parseFloat(value) : 0;
  const viewBox =
    root.attributes.viewBox
      ?.trim()
      .split(/[\s,]+/)
      .map(Number) ?? [];
  const width = pixels(root.attributes.width);
  const height = pixels(root.attributes.height);
  const [boxWidth, boxHeight] =
    viewBox.length === 4 && viewBox.every(Number.isFinite) ? [viewBox[2] ?? 0, viewBox[3] ?? 0] : [0, 0];
  const ratio = boxWidth > 0 && boxHeight > 0 ? boxWidth / boxHeight : 0;
  const size = {
    width: Math.round(width || (height && ratio ? height * ratio : boxWidth)),
    height: Math.round(height || (width && ratio ? width / ratio : boxHeight)),
  };
  return Number.isSafeInteger(size.width) && Number.isSafeInteger(size.height) && size.width > 0 && size.height > 0
    ? size
    : undefined;
}

/** Shared illustrations live outside record attachments and their approval snapshots. */
export function isDocumentationSvg(path: string): boolean {
  return path.startsWith("docs/images/") && isSvg(path);
}

export function isSvg(path: string): boolean {
  return posix.extname(path).toLowerCase() === ".svg";
}

export function sendSandboxedSvg(response: ServerResponse, bytes: Buffer): void {
  response.setHeader(
    "content-security-policy",
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  );
  response.setHeader("cross-origin-resource-policy", "same-origin");
  send(response, 200, "image/svg+xml", bytes);
}
