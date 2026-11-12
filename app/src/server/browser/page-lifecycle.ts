import type { Browser, BrowserSession } from "./browser-session.js";

/** A brief tab switch should not reopen the connection. Two missed
 * heartbeats release the server's view unless notifications still need it. */
export function visibleStream(
  browser: Browser,
  options: { resume: () => void; pause: () => void; background?: () => boolean },
) {
  const document = browser.document;
  let timer: number | undefined;
  const clear = () => {
    if (timer !== undefined) browser.clearTimeout(timer);
    timer = undefined;
  };
  const visibility = () => {
    if (document.visibilityState !== "hidden" || options.background?.()) {
      clear();
      options.resume();
    } else
      timer ??= browser.setTimeout(() => {
        timer = undefined;
        if (document.visibilityState === "hidden" && !options.background?.()) options.pause();
      }, 30_000);
  };
  document.addEventListener("visibilitychange", visibility);
  visibility();
  return () => {
    clear();
    document.removeEventListener("visibilitychange", visibility);
  };
}

// Bound the complete response, including a stalled body. Event streams have their own lifetime.
export function readSignal(session: BrowserSession) {
  const { AbortSignal } = session.browser;
  return AbortSignal.any([session.signal, AbortSignal.timeout(30000)]);
}
export async function readPage(session: BrowserSession, response: Response) {
  const source = await response.text();
  session.signal.throwIfAborted();
  if (response.url && new URL(response.url, session.browser.location.href).origin !== session.browser.location.origin)
    throw new Error("Unexpected page origin.");
  return new session.browser.DOMParser().parseFromString(source, "text/html");
}

export async function fetchFragment(session: BrowserSession, href: string, failure: string) {
  const response = await session.browser.fetch(href, { headers: { Accept: "text/html" }, signal: readSignal(session) });
  if (!response.ok) throw new Error(failure);
  return readPage(session, response);
}
