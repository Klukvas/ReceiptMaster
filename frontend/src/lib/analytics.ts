import { BLOG_POST_PATH, findPrerenderedRoute } from "../prerender/routes";

const beacon = "https://static.cloudflareinsights.com/beacon.min.js";
// /blog/:slug also matches missing posts. site-prerender checks filenames against
// registered slugs, so we can use just the file names without loading article text.
const blogFiles = Object.keys(import.meta.glob("/content/blog/*.md", { query: "?raw" }));

export function isPublicPath(path: string): boolean {
  if (path.length > 512 || path.includes("//") || !/^\/[a-z0-9/-]*$/.test(path)) return false;
  const route = findPrerenderedRoute(path);
  if (!route) return false;
  return route.path !== BLOG_POST_PATH || blogFiles.includes(`/content${path.replace(/\/$/, "")}.md`);
}

export function isPublicVisit(url: URL): boolean {
  if (!isPublicPath(url.pathname)) return false;
  const fragment = new URLSearchParams(url.hash.slice(1));
  return ![...url.searchParams.keys(), ...fragment.keys()].some(
    (key) => /token|^code$|^share$/i.test(key),
  );
}

// Observe same-document navigation only while the external script is pending.
function watchLocation(check: () => void) {
  const navigation = "navigation" in window && window.navigation;
  if (navigation instanceof EventTarget && "oncurrententrychange" in navigation) {
    navigation.addEventListener("currententrychange", check);
    return () => navigation.removeEventListener("currententrychange", check);
  }

  // Older browsers don't fire popstate for a router push or replace.
  const { history } = window;
  const restore = (["pushState", "replaceState"] as const).map((method) => {
    const original = history[method];
    const wrapped: History[typeof method] = (...args) => {
      original.apply(history, args);
      check();
    };
    history[method] = wrapped;
    return () => {
      if (history[method] === wrapped) history[method] = original;
    };
  });
  window.addEventListener("popstate", check, true);
  window.addEventListener("hashchange", check);
  return () => {
    window.removeEventListener("popstate", check, true);
    window.removeEventListener("hashchange", check);
    restore.forEach((undo) => undo());
  };
}

let scheduled = false;

export function injectBeacon(token: string, initialPath: string) {
  if (scheduled || !token.trim() || typeof document === "undefined") return;
  const eligible = () => {
    const current = new URL(window.location.href);
    return current.pathname === initialPath && isPublicVisit(current);
  };
  if (!eligible()) return;
  scheduled = true;

  const append = () => {
    if (!eligible() || document.querySelector(`script[data-cf-beacon], script[src="${beacon}"]`)) return;
    const script = document.createElement("script");
    script.src = beacon;
    script.defer = true;
    script.referrerPolicy = "no-referrer";
    script.dataset.cfBeacon = JSON.stringify({ token, spa: false });

    const stop = watchLocation(() => {
      if (!eligible()) discard();
    });
    function discard() {
      stop();
      delete script.dataset.cfBeacon;
      // Removal alone doesn't stop a pending script. Changing its owner document
      // makes the HTML script execution algorithm skip it when the response arrives.
      document.implementation.createHTMLDocument().adoptNode(script);
    }
    script.onload = () => eligible() ? stop() : discard();
    script.onerror = discard;
    document.head.appendChild(script);
  };

  const afterLoad = () => {
    if (!eligible()) return;
    if (typeof window.requestIdleCallback === "function")
      window.requestIdleCallback(append, { timeout: 2000 });
    else window.setTimeout(append, 0);
  };
  if (document.readyState === "complete") afterLoad();
  else window.addEventListener("load", afterLoad, { once: true });
}
