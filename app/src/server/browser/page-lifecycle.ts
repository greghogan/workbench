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

/** At most one reload per burst. Real updates supersede retries, even across tab suspension. */
export function refreshSchedule(browser: Browser, refresh: () => void) {
  let timer: number | undefined;
  let retrying = false;
  let hidden = false;
  const cancel = () => {
    if (timer !== undefined) browser.clearTimeout(timer);
    timer = undefined;
    hidden = false;
  };
  function request(delay = 100) {
    if (timer !== undefined && !retrying) return;
    cancel();
    hidden = browser.document.visibilityState === "hidden";
    if (hidden) return;
    retrying = delay > 100;
    timer = browser.setTimeout(() => {
      timer = undefined;
      hidden = browser.document.visibilityState === "hidden";
      if (!hidden) refresh();
    }, delay);
  }
  return {
    request: () => {
      request();
    },
    cancel,
    resume: () => {
      if (hidden) request();
    },
    retry: (failures: number) => {
      request(Math.min(30_000, 500 * 2 ** Math.min(6, failures - 1)));
    },
  };
}
