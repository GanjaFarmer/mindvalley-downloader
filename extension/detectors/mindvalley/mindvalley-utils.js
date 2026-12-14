export function simpleStableId(input) {
  const str = String(input || "");
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash * 31 + str.charCodeAt(i)) | 0;
  }
  const abs = Math.abs(hash);
  return abs ? String(abs) : "0";
}

const MAIN_M3U8_REGEX = /(^|\/)main\.m3u8(\?|$)/i;
const M3U8_REGEX = /\.m3u8(\?|$)/i;
const MINDVALLEY_HOST_REGEX = /mindvalley/i;
const SUBTITLE_M3U8_REGEX = /(\.webvtt\.m3u8|\.vtt\.m3u8|webvtt|subtitle|captions)/i;
const ASSETS_VARIANT_REGEX =
  /assets\.mindvalley\.com\/api\/v1\/assets\/[0-9a-f-]{36}\/h264_\d+p_\d+-(video|audio)\.m3u8(\?|$)/i;
const ASSETS_HOST_REGEX = /assets\.mindvalley\.com/i;
const OTFP_HOST_REGEX = /otfp\.mindvalley\.com/i;
let cachedMainM3u8 = null;
// The lesson (page path) the cached playlist was seen on. Mindvalley moves between lessons with the
// history API, so the content script lives on and its cache must not outlive the lesson
// (conv_99af6d44: an assets URL of the new lesson was mapped to the previous lesson's otfp playlist).
let cachedPagePath = null;
// performance.now() when the current lesson path was first seen (0: the document's own page). Resource
// timing entries older than this (minus a grace period: the app may fetch the next lesson's playlist
// just before it pushes the URL) belong to an earlier lesson.
let pageStartedAt = 0;
export const PAGE_CHANGE_GRACE_MS = 2000;
const PAGE_POLL_MS = 500;
let pagePollStarted = false;
let observerStarted = false;
let fetchPatched = false;
let xhrPatched = false;
let mainWorldTrackerRequested = false;
let postMessageListenerInstalled = false;

export function normalizeMindvalleyManifestUrl(url) {
  try {
    const u = new URL(String(url || ""));
    const cached = getCachedMindvalleyMainM3u8();
    const cachedIsOtfp = OTFP_HOST_REGEX.test(String(cached || ""));
    if (cachedIsOtfp && ASSETS_HOST_REGEX.test(u.hostname)) {
      return cached;
    }
    if (cachedIsOtfp && ASSETS_VARIANT_REGEX.test(u.toString())) {
      return cached;
    }
    // Some Mindvalley pages expose variant playlists on assets.mindvalley.com that are not directly
    // fetchable from the extension (often 404 / tokened). In those cases, the stable entry point
    // is the master `main.m3u8` in the same folder.
    const m = u.pathname.match(/^(.*)\/h264_\d+p_\d+-(video|audio)\.m3u8$/i);
    if (m) {
      u.pathname = `${m[1]}/main.m3u8`;
      return u.toString();
    }
    return u.toString();
  } catch (_) {
    return String(url || "");
  }
}

function isMindvalleyPageHost() {
  try {
    const host = String(globalThis?.location?.hostname || "").toLowerCase();
    return host === "mindvalley.com" || host.endsWith(".mindvalley.com");
  } catch (_) {
    return false;
  }
}

function isMindvalleyMainM3u8(url) {
  if (!url || typeof url !== "string") return false;
  if (!M3U8_REGEX.test(url)) return false;
  if (!MAIN_M3U8_REGEX.test(url)) return false;
  if (SUBTITLE_M3U8_REGEX.test(url)) return false;
  if (MINDVALLEY_HOST_REGEX.test(url)) return true;
  // Some Mindvalley streams are served from CDN hosts without "mindvalley" in the URL.
  // When we're on a Mindvalley page, treat main.m3u8 as valid regardless of host.
  return isMindvalleyPageHost();
}

function isMindvalleyM3u8(url) {
  if (!url || typeof url !== "string") return false;
  if (!M3U8_REGEX.test(url)) return false;
  if (SUBTITLE_M3U8_REGEX.test(url)) return false;
  if (MINDVALLEY_HOST_REGEX.test(url)) return true;
  return isMindvalleyPageHost();
}

// A resource timing entry requested on the current lesson (or within the grace period before it).
function isCurrentPageEntry(entry) {
  syncMindvalleyCacheWithPage();
  if (!(pageStartedAt > 0)) return true;
  const start = entry?.startTime;
  return !(typeof start === "number" && start < pageStartedAt - PAGE_CHANGE_GRACE_MS);
}

function documentLoadPath() {
  try {
    const entry = globalThis.performance?.getEntriesByType?.("navigation")?.[0];
    return entry?.name ? new URL(entry.name).pathname : "";
  } catch (_) {
    return "";
  }
}

function currentPagePath() {
  try {
    return String(globalThis?.location?.pathname || "");
  } catch (_) {
    return "";
  }
}

// Forgets the cached playlist once the page path differs from the one it was cached on. Detection
// then falls back to the live <video> source, the newest resource timing entry and the service
// worker's (newest-first) network candidates.
export function syncMindvalleyCacheWithPage() {
  const path = currentPagePath();
  if (cachedPagePath === null) {
    cachedPagePath = path;
    // First look after an in-app navigation (the document was loaded on another lesson): what was
    // requested before now cannot be told apart from the earlier lesson's requests.
    if (path && documentLoadPath() && documentLoadPath() !== path) {
      try {
        pageStartedAt = Number(globalThis.performance?.now?.()) || 0;
      } catch (_) {}
    }
    return false;
  }
  if (path === cachedPagePath) return false;
  cachedPagePath = path;
  try {
    pageStartedAt = Number(globalThis.performance?.now?.()) || 0;
  } catch (_) {
    pageStartedAt = 0;
  }
  cachedMainM3u8 = null;
  try {
    globalThis.__mindvalleyMainM3u8 = null;
  } catch (_) {}
  return true;
}

function recordMindvalleyMainM3u8(url) {
  syncMindvalleyCacheWithPage();
  if (!isMindvalleyMainM3u8(url)) return false;
  const candidate = String(url);
  if (cachedMainM3u8 === candidate) return true;
  const cachedIsOtfp = /otfp\.mindvalley\.com/i.test(String(cachedMainM3u8 || ""));
  const candidateIsOtfp = /otfp\.mindvalley\.com/i.test(candidate);
  if (cachedIsOtfp && !candidateIsOtfp) {
    // Keep tokenized otfp manifests once we have them.
    return true;
  }
  cachedMainM3u8 = candidate;
  try {
    globalThis.__mindvalleyMainM3u8 = candidate;
  } catch (_) {}
  return true;
}

export function getCachedMindvalleyMainM3u8() {
  syncMindvalleyCacheWithPage();
  try {
    if (globalThis.__mindvalleyMainM3u8) return globalThis.__mindvalleyMainM3u8;
  } catch (_) {}
  return cachedMainM3u8;
}

export function ensureMindvalleyM3u8Tracking() {
  if (observerStarted) return;
  observerStarted = true;

  // Notice a lesson change soon after it happens (history API navigations fire no event here).
  try {
    syncMindvalleyCacheWithPage();
    if (!pagePollStarted && typeof setInterval === "function") {
      pagePollStarted = true;
      const timer = setInterval(() => {
        try {
          syncMindvalleyCacheWithPage();
        } catch (_) {}
      }, PAGE_POLL_MS);
      if (timer && typeof timer === "object" && typeof timer.unref === "function") timer.unref();
    }
  } catch (_) {}

  try {
    if (!postMessageListenerInstalled && typeof window !== "undefined") {
      postMessageListenerInstalled = true;
      window.addEventListener("message", (event) => {
        try {
          if (event?.source !== window) return;
          const data = event?.data || null;
          if (!data || data.source !== "serp-mindvalley-tracker") return;
          if (!isCurrentPageEntry({ startTime: data.startTime })) return;
          recordMindvalleyMainM3u8(data.url);
        } catch (_) {}
      });
    }
  } catch (_) {}

  try {
    if (!mainWorldTrackerRequested && typeof document !== "undefined") {
      mainWorldTrackerRequested = true;
      const script = document.createElement("script");
      script.async = true;
      script.src = chrome?.runtime?.getURL
        ? chrome.runtime.getURL("detectors/mindvalley/mindvalley-mainworld-tracker.js")
        : "";
      if (!script.src) {
        return;
      }
      (document.documentElement || document.head || document.body || document).appendChild(script);
      script.addEventListener(
        "load",
        () => {
          try {
            script.remove();
          } catch (_) {}
        },
        { once: true }
      );
      script.addEventListener(
        "error",
        () => {
          try {
            script.remove();
          } catch (_) {}
        },
        { once: true }
      );
    }
  } catch (_) {}

  try {
    if (typeof PerformanceObserver !== "undefined") {
      const observer = new PerformanceObserver((list) => {
        try {
          for (const entry of list.getEntries()) {
            if (!isCurrentPageEntry(entry)) continue;
            if (recordMindvalleyMainM3u8(entry?.name)) {
              break;
            }
          }
        } catch (_) {}
      });
      observer.observe({ type: "resource", buffered: true });
    }
  } catch (_) {}

  try {
    if (!fetchPatched && typeof fetch === "function") {
      const originalFetch = fetch;
      fetchPatched = true;
      globalThis.fetch = function patchedFetch(input, init) {
        try {
          const url = typeof input === "string" ? input : input?.url;
          recordMindvalleyMainM3u8(url);
        } catch (_) {}
        return originalFetch.call(this, input, init);
      };
    }
  } catch (_) {}

  try {
    if (!xhrPatched && typeof XMLHttpRequest !== "undefined") {
      xhrPatched = true;
      const originalOpen = XMLHttpRequest.prototype.open;
      const originalSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.open = function patchedOpen(method, url, ...rest) {
        try {
          this.__serpMindvalleyUrl = url;
        } catch (_) {}
        return originalOpen.call(this, method, url, ...rest);
      };
      XMLHttpRequest.prototype.send = function patchedSend(...args) {
        try {
          recordMindvalleyMainM3u8(this.__serpMindvalleyUrl);
        } catch (_) {}
        return originalSend.apply(this, args);
      };
    }
  } catch (_) {}
}

export function findMindvalleyMainM3u8FromPerformance() {
  try {
    const perf = globalThis.performance;
    if (!perf || typeof perf.getEntriesByType !== "function") return null;
    syncMindvalleyCacheWithPage();
    const entries = (perf.getEntriesByType("resource") || []).filter(isCurrentPageEntry);

    let bestOtfpUrl = null;
    let bestOtfpStart = -1;
    let bestMainUrl = null;
    let bestMainStart = -1;
    let fallbackUrl = null;
    let fallbackStart = -1;

    for (const entry of entries) {
      const url = entry?.name;
      const start = typeof entry.startTime === "number" ? entry.startTime : 0;
      if (isMindvalleyMainM3u8(url)) {
        if (/otfp\.mindvalley\.com/i.test(String(url || ""))) {
          if (start >= bestOtfpStart) {
            bestOtfpStart = start;
            bestOtfpUrl = url;
          }
        } else if (start >= bestMainStart) {
          bestMainStart = start;
          bestMainUrl = url;
        }
      } else if (isMindvalleyM3u8(url)) {
        if (start >= fallbackStart) {
          fallbackStart = start;
          fallbackUrl = url;
        }
      }
    }

    if (bestOtfpUrl) {
      recordMindvalleyMainM3u8(bestOtfpUrl);
      return normalizeMindvalleyManifestUrl(bestOtfpUrl);
    }
    if (bestMainUrl) {
      recordMindvalleyMainM3u8(bestMainUrl);
      return normalizeMindvalleyManifestUrl(bestMainUrl);
    }
    if (fallbackUrl) {
      try {
        globalThis.__mindvalleyMainM3u8 = fallbackUrl;
      } catch (_) {}
      return normalizeMindvalleyManifestUrl(fallbackUrl);
    }
    const cached = getCachedMindvalleyMainM3u8();
    return cached ? normalizeMindvalleyManifestUrl(cached) : cached;
  } catch (_) {
    const cached = getCachedMindvalleyMainM3u8();
    return cached ? normalizeMindvalleyManifestUrl(cached) : cached;
  }
}
