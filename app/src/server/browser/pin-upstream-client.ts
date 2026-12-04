import type { Browser } from "./browser-session.js";

export function startPinUpstream(browser: Browser, batches: string): () => void {
  const controller = new browser.AbortController();
  const refresh = async (url: string) => {
    const response = await browser.fetch(url, { signal: controller.signal, headers: { accept: "application/json" } });
    if (!response.ok) return;
    const data: unknown = await response.json();
    if (controller.signal.aborted || !data || typeof data !== "object") return;
    for (const cell of browser.document.querySelectorAll<HTMLElement>("[data-pin-upstream]")) {
      const tool = cell.dataset.pinUpstream;
      if (!tool || !Object.hasOwn(data, tool)) continue;
      const entry: unknown = Reflect.get(data, tool);
      if (!entry || typeof entry !== "object" || !("label" in entry) || typeof entry.label !== "string") continue;
      if ("description" in entry && typeof entry.description === "string") cell.title = entry.description;
      else cell.removeAttribute("title");
      if ("url" in entry && typeof entry.url === "string" && entry.url.startsWith("https://")) {
        const link = browser.document.createElement("a");
        link.href = entry.url;
        link.textContent = entry.label;
        cell.replaceChildren(link);
      } else cell.textContent = entry.label;
    }
  };
  const run = async () => {
    const urls: unknown = JSON.parse(batches);
    if (!Array.isArray(urls)) return;
    for (const url of urls)
      if (typeof url === "string" && !controller.signal.aborted) await refresh(url).catch(() => undefined);
  };
  void run().catch(() => undefined);
  return () => {
    controller.abort();
  };
}
