import type { Browser } from "./browser-session.js";

const lanes = [
  { selector: "del,del img,.diff-block-removed,.diagram-removed", color: "--gutter-removed" },
  { selector: "ins,ins img,.diff-block-added,.diagram-added", color: "--gutter-added" },
  { color: "--gutter-comment" },
] as const;

const fraction = (value: number): number => Math.min(1, Math.max(0, value));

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

  const position = (bounds: DOMRect) => fraction((browser.innerHeight / 2 - bounds.top) / bounds.height);
  const updatePosition = () => {
    if (!track.hidden) control.valueAsNumber = Math.round(position(content.getBoundingClientRect()) * 100);
  };
  const jump = (offset: number) => {
    const bounds = content.getBoundingClientRect();
    browser.scrollTo({ top: browser.scrollY + bounds.top + offset * bounds.height - browser.innerHeight / 2 });
  };

  const paint = () => {
    frame = undefined;
    const bounds = content.getBoundingClientRect();
    if (!bounds.height) {
      track.hidden = true;
      return;
    }
    const highlights =
      typeof browser.Highlight === "function" ? browser.CSS.highlights.get("workbench-passage") : undefined;
    const spans = lanes.map((lane) => {
      const elements =
        "selector" in lane
          ? content.querySelectorAll(lane.selector)
          : [...(highlights ?? [])].filter(
              (range): range is Range =>
                range instanceof browser.Range && content.contains(range.commonAncestorContainer),
            );
      return [...elements]
        .flatMap((element) => Array.from(element.getClientRects()))
        .filter((rect) => rect.height > 0 && rect.width > 0)
        .map((rect) => ({
          start: fraction((rect.top - bounds.top) / bounds.height),
          end: fraction((rect.bottom - bounds.top) / bounds.height),
        }));
    });
    changes = [...new Set(spans.flatMap((lane) => lane.map(({ start }) => start)))].sort((a, b) => a - b);
    track.hidden = !changes.length;
    if (track.hidden) return;

    const ratio = browser.devicePixelRatio || 1;
    canvas.width = Math.ceil(canvas.clientWidth * ratio);
    canvas.height = Math.ceil(canvas.clientHeight * ratio);
    const style = browser.getComputedStyle(track);
    for (const [index, lane] of lanes.entries()) {
      const left = Math.round((index * canvas.width) / lanes.length);
      const right = Math.round(((index + 1) * canvas.width) / lanes.length);
      context.fillStyle = style.getPropertyValue(lane.color);
      for (const { start, end } of spans[index] ?? []) {
        const top = Math.min(canvas.height - 1, Math.floor(start * canvas.height));
        context.fillRect(left, top, right - left, Math.max(1, Math.ceil(end * canvas.height) - top));
      }
    }
    updatePosition();
  };
  const schedule = () => {
    frame ??= browser.requestAnimationFrame(paint);
  };
  const size = new browser.ResizeObserver(schedule);
  size.observe(content);
  const mutations = new browser.MutationObserver(schedule);
  mutations.observe(content, { subtree: true, childList: true, attributeFilter: ["hidden", "data-reading-note"] });
  browser.addEventListener("resize", schedule, { signal });
  browser.addEventListener("scroll", updatePosition, { signal, passive: true });
  control.addEventListener(
    "input",
    () => {
      jump(control.valueAsNumber / 100);
    },
    { signal },
  );
  control.addEventListener(
    "keydown",
    (event) => {
      const bounds = content.getBoundingClientRect();
      const current = position(bounds);
      const tolerance = 1 / bounds.height;
      let target: number | undefined;
      if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
        target = 0;
        for (const change of changes) {
          if (change >= current - tolerance) break;
          target = change;
        }
      } else if (event.key === "ArrowDown" || event.key === "ArrowRight")
        target = changes.find((change) => change > current + tolerance) ?? 1;
      else if (event.key === "Home") target = 0;
      else if (event.key === "End") target = 1;
      if (target === undefined) return;
      event.preventDefault();
      jump(target);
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
