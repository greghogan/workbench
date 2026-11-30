import type { Browser } from "./browser-session.js";

const lanes = [
  { selector: "del,del img,.diff-block-removed,.diagram-removed", color: "--gutter-removed" },
  { selector: "ins,ins img,.diff-block-added,.diagram-added", color: "--gutter-added" },
  { color: "--gutter-comment" },
] as const;

const fraction = (value: number): number => Math.min(1, Math.max(0, value));
const changeBlock = ".diff-block-added,.diff-block-removed,p,li,pre,blockquote,h1,h2,h3,h4,h5,h6,td,th,figure";

/** Center a change where possible and clamp both ends to the scrollable page. */
export function gutterProjection(top: number, height: number, viewport: number, limit: number) {
  const target = (offset: number) => Math.max(0, Math.min(limit, top - viewport / 2 + offset * height));
  const start = target(0),
    length = target(1) - start;
  return {
    range: { start, length },
    target,
    offset: (value: number) => (length ? fraction((target(value) - start) / length) : value),
  };
}

function gutter(
  browser: Browser,
  content: HTMLElement,
  track: HTMLElement,
  control: HTMLInputElement,
  canvas: HTMLCanvasElement,
) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const lifetime = new browser.AbortController();
  const { signal } = lifetime;
  let frame: number | undefined;
  let changes: number[] = [];
  let range = { start: 0, length: 0 };
  const updatePosition = () => {
    if (!track.hidden)
      control.valueAsNumber = range.length
        ? Math.round(fraction((browser.scrollY - range.start) / range.length) * 100)
        : 0;
  };

  // Highlight updates can repaint comments without measuring every changed line again.
  // A layout or content change invalidates all document-relative offsets.
  type Lane = (typeof lanes)[number];
  interface Measures {
    spans: { start: number; end: number }[];
    stops: number[];
  }
  const geometry = new Map<Lane, Measures>();
  const paint = () => {
    frame = undefined;
    const bounds = content.getBoundingClientRect();
    if (!bounds.height) {
      track.hidden = true;
      return;
    }
    const highlights =
      typeof browser.Highlight === "function" ? browser.CSS.highlights.get("workbench-passage") : undefined;
    const lineHeights = new Map<Element, number>();
    const offset = (y: number) => fraction((y - bounds.top) / bounds.height);
    const spans = lanes.map((lane) => {
      const retained = geometry.get(lane);
      if (retained) return retained;
      const stops = new Map<Element, number>();
      const elements =
        "selector" in lane
          ? content.querySelectorAll(lane.selector)
          : [...(highlights ?? [])].filter(
              (range): range is Range =>
                range instanceof browser.Range && content.contains(range.commonAncestorContainer),
            );
      const spans = [...elements].flatMap((element) => {
        const isRange = element instanceof browser.Range;
        const anchor = isRange ? (element.commonAncestorContainer.parentElement ?? content) : element;
        const block = anchor.closest(changeBlock) ?? anchor;
        let lineHeight = 0;
        if (isRange || anchor.matches("ins,del")) {
          lineHeight = lineHeights.get(block) ?? (Number.parseFloat(browser.getComputedStyle(block).lineHeight) || 0);
          lineHeights.set(block, lineHeight);
        }
        return [...element.getClientRects()].flatMap((rect) => {
          if (rect.height <= 0 || rect.width <= 0) return [];
          stops.set(block, Math.min(stops.get(block) ?? 1, offset(rect.top)));
          // Inline rectangles omit line spacing. Fill the line height so adjacent changed lines meet.
          const padding = Math.max(0, lineHeight - rect.height) / 2;
          return [{ start: offset(rect.top - padding), end: offset(rect.bottom + padding) }];
        });
      });

      const measurements = { spans, stops: [...stops.values()] };
      if ("selector" in lane) geometry.set(lane, measurements);
      return measurements;
    });
    const offsets = spans.flatMap((lane) => lane.stops);
    track.hidden = !offsets.length;
    if (track.hidden) return;

    const ratio = browser.devicePixelRatio || 1;
    canvas.width = Math.ceil(canvas.clientWidth * ratio);
    canvas.height = Math.ceil(canvas.clientHeight * ratio);
    const style = browser.getComputedStyle(track);
    const viewport = browser.document.scrollingElement;
    const limit = viewport ? viewport.scrollHeight - viewport.clientHeight : Infinity;
    const projection = gutterProjection(browser.scrollY + bounds.top, bounds.height, browser.innerHeight, limit);
    range = projection.range;
    changes = [...new Set(offsets.map(projection.target))].sort((a, b) => a - b);
    const trackOffset = projection.offset;
    for (const [index, lane] of lanes.entries()) {
      const left = Math.round((index * canvas.width) / lanes.length);
      const right = Math.round(((index + 1) * canvas.width) / lanes.length);
      context.fillStyle = style.getPropertyValue(lane.color);
      for (const { start, end } of spans[index]?.spans ?? []) {
        const top = Math.min(canvas.height - 1, Math.floor(trackOffset(start) * canvas.height));
        context.fillRect(left, top, right - left, Math.max(1, Math.ceil(trackOffset(end) * canvas.height) - top));
      }
    }
    updatePosition();
  };
  const schedule = () => {
    frame ??= browser.requestAnimationFrame(paint);
  };
  const remeasure = () => {
    geometry.clear();
    schedule();
  };
  const size = new browser.ResizeObserver(remeasure);
  size.observe(content);
  size.observe(browser.document.body);
  const mutations = new browser.MutationObserver(remeasure);
  mutations.observe(content, {
    subtree: true,
    childList: true,
    characterData: true,
    attributeFilter: ["hidden", "data-reading-note", "open", "width", "height", "style", "class"],
  });
  // A font swap or an image loading can move two hunks without changing total height.
  browser.document.fonts.addEventListener("loadingdone", remeasure, { signal });
  content.addEventListener("load", remeasure, { signal, capture: true });
  browser.addEventListener("resize", remeasure, { signal });
  browser.addEventListener("scroll", updatePosition, { signal, passive: true });
  control.addEventListener(
    "input",
    () => {
      const { start, length } = range;
      browser.scrollTo({ top: start + (length * control.valueAsNumber) / 100 });
    },
    { signal },
  );
  control.addEventListener(
    "keydown",
    (event) => {
      const current = browser.scrollY;
      const end = range.start + range.length;
      let target: number | undefined;
      if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        target = range.start;
        for (const position of changes) {
          if (position >= current - 1) break;
          target = position;
        }
      } else if (event.key === "ArrowDown" || event.key === "ArrowRight")
        target = changes.find((position) => position > current + 1) ?? end;
      else if (event.key === "Home") target = range.start;
      else if (event.key === "End") target = end;
      if (target === undefined) return;
      event.preventDefault();
      browser.scrollTo({ top: target });
    },
    { signal },
  );
  schedule();
  return {
    schedule,
    close() {
      lifetime.abort();
      size.disconnect();
      mutations.disconnect();
      if (frame !== undefined) browser.cancelAnimationFrame(frame);
    },
  };
}

/** The gutter reads the rendered comparison and leaves its text and annotations in place. */
export function startDocumentGutters(browser: Browser) {
  const active = new Map<HTMLElement, NonNullable<ReturnType<typeof gutter>>>();
  const watch = () => {
    if (typeof browser.ResizeObserver !== "function") return;
    for (const [track, painter] of active) {
      if (track.isConnected) continue;
      painter.close();
      active.delete(track);
    }
    for (const track of browser.document.querySelectorAll<HTMLElement>(".document-gutter")) {
      if (active.has(track)) continue;
      const content = track.closest(".document-comparison-body")?.querySelector<HTMLElement>(".document-diff");
      const canvas = track.querySelector("canvas");
      const control = track.querySelector("input");
      const painter = content && canvas && control && gutter(browser, content, track, control, canvas);
      if (painter) active.set(track, painter);
    }
  };
  watch();
  return {
    watch,
    repaintFor: (annotation: HTMLElement) => {
      const track = annotation.closest(".document-comparison-body")?.querySelector<HTMLElement>(".document-gutter");
      if (track) active.get(track)?.schedule();
    },
    close: () => {
      for (const painter of active.values()) painter.close();
      active.clear();
    },
  };
}
