import { inferProviderLabelFromUrl } from "./provider-hints.js";

export function normalizeCandidateUrl(url) {
  if (!url) return null;
  try {
    return new URL(url).toString();
  } catch (_) {
    return String(url);
  }
}

export function classifyCandidate(url, contentType = "") {
  const lowerUrl = String(url || "").toLowerCase();
  const ct = String(contentType || "").toLowerCase();
  if (/\.(m4s|ts|m4a|aac|webm)(\?|$)/.test(lowerUrl)) {
    return null;
  }
  if (/playlist\.json(\?|$)/.test(lowerUrl)) {
    return { ext: "json", format_type: "playlist_json" };
  }
  if (lowerUrl.includes(".m3u8") || ct.includes("application/vnd.apple.mpegurl") || ct.includes("application/x-mpegurl")) {
    return { ext: "m3u8", format_type: "hls" };
  }
  if (lowerUrl.includes(".mpd") || ct.includes("application/dash+xml")) {
    return { ext: "mpd", format_type: "dash" };
  }
  const videoExtMatch = lowerUrl.match(/\.(mp4|webm|mov|mkv)(\?|$)/);
  if (videoExtMatch || ct.startsWith("video/")) {
    const ext = videoExtMatch ? videoExtMatch[1] : "mp4";
    return { ext, format_type: "mp4" };
  }
  const audioExtMatch = lowerUrl.match(/\.(mp3)(\?|$)/);
  if (audioExtMatch || ct.startsWith("audio/mpeg") || ct.startsWith("audio/mp3")) {
    const ext = audioExtMatch ? audioExtMatch[1] : "mp3";
    return { ext, format_type: "audio" };
  }
  return null;
}

// Candidates are kept per tab and dropped when the tab moves to another page (2026-12-01,
// conv_99af6d44). Mindvalley is a single-page app: moving to the next lesson changes the URL
// through the history API, so the previous lesson's playlist stayed in the list (and first, in
// arrival order) and was downloaded instead of the lesson on screen.
// A candidate requested just before the URL change is kept: an app can fetch the next lesson's
// playlist before it pushes the lesson's URL.
export const NAVIGATION_GRACE_MS = 2000;

// The page a tab shows: origin and path. Mindvalley lessons are paths
// (/quests/en/<quest>/days/<n>); a query or fragment change (player time, tracking) keeps the
// candidates of the video that is playing.
export function candidatePageKey(url) {
  if (!url) return null;
  try {
    const parsed = new URL(String(url));
    return `${parsed.origin}${parsed.pathname}`;
  } catch (_) {
    return String(url).split(/[?#]/)[0] || null;
  }
}

function createNetworkCandidateTracker({ logger = console, isDebugEnabled, now = () => Date.now() } = {}) {
  const networkCandidatesByTab = new Map();
  const pageKeyByTab = new Map();

  function addNetworkCandidate(details, overrides = {}) {
    try {
      if (!details || typeof details.tabId !== "number" || details.tabId < 0) return;
      const normalized = normalizeCandidateUrl(details.url);
      if (!normalized) return;
      const classified = classifyCandidate(normalized, overrides.contentType);
      if (!classified) return;

      const list = networkCandidatesByTab.get(details.tabId) || [];
      const key = `${classified.format_type}:${normalized}`;
      if (list.some((entry) => entry._key === key)) return;

      const candidate = {
        _key: key,
        platform: inferProviderLabelFromUrl(normalized) || "Generic",
        url: normalized,
        format_type: classified.format_type,
        ext: classified.ext,
        source: "network",
        detectedBy: "webRequest",
        pageUrl: overrides.pageUrl || details.documentUrl || details.initiator || null,
        ts: typeof details.timeStamp === "number" ? details.timeStamp : now(),
        statusCode: typeof details.statusCode === "number" ? details.statusCode : null,
        requestId: details.requestId || null,
        initiator: details.initiator || null,
      };
      list.push(candidate);
      networkCandidatesByTab.set(details.tabId, list);
      if (typeof isDebugEnabled === "function" && isDebugEnabled()) {
        logger?.debug?.("📡 Network candidate added", {
          tabId: details.tabId,
          url: normalized,
          format: classified.format_type,
          statusCode: candidate.statusCode,
          pageUrl: candidate.pageUrl,
        });
      }
    } catch (_) {}
  }

  function getCandidates(tabId) {
    if (tabId == null) return [];
    return (networkCandidatesByTab.get(tabId) || []).map((entry) => ({ ...entry }));
  }

  function clearCandidates(tabId) {
    if (tabId == null) return;
    networkCandidatesByTab.delete(tabId);
    pageKeyByTab.delete(tabId);
  }

  // The tab's URL changed (full load or history API). Candidates of the previous page are dropped;
  // ones that arrived within NAVIGATION_GRACE_MS before the change stay (see above).
  function handleTabUrlChange(tabId, url) {
    if (typeof tabId !== "number" || tabId < 0 || !url) return;
    const key = candidatePageKey(url);
    const previous = pageKeyByTab.get(tabId);
    pageKeyByTab.set(tabId, key);
    if (previous === key) return; // query or fragment change: same page
    const list = networkCandidatesByTab.get(tabId);
    if (!list || !list.length) return;
    const cutoff = now() - NAVIGATION_GRACE_MS;
    const kept = list.filter((entry) => typeof entry.ts === "number" && entry.ts >= cutoff);
    if (kept.length) networkCandidatesByTab.set(tabId, kept);
    else networkCandidatesByTab.delete(tabId);
    if (kept.length !== list.length && typeof isDebugEnabled === "function" && isDebugEnabled()) {
      logger?.debug?.("📡 Network candidates of the previous page dropped", {
        tabId,
        dropped: list.length - kept.length,
        kept: kept.length,
      });
    }
  }

  function registerListeners() {
    try {
      chrome.webRequest?.onCompleted?.addListener(
        (details) => {
          addNetworkCandidate(details);
        },
        { urls: ["<all_urls>"], types: ["media", "xmlhttprequest"] }
      );

      chrome.webRequest?.onHeadersReceived?.addListener(
        (details) => {
          try {
            const headers = details?.responseHeaders || [];
            const contentType = headers.find((h) => String(h.name || "").toLowerCase() === "content-type")?.value || "";
            addNetworkCandidate(details, { contentType });
          } catch (_) {}
        },
        { urls: ["<all_urls>"], types: ["media", "xmlhttprequest"] },
        ["responseHeaders"]
      );

      chrome.tabs?.onRemoved?.addListener((tabId) => {
        clearCandidates(tabId);
      });

      chrome.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
        try {
          if (changeInfo?.url) handleTabUrlChange(tabId, changeInfo.url);
        } catch (_) {}
      });
    } catch (_) {}
  }

  registerListeners();

  return {
    getCandidates,
    clearCandidates,
    handleTabUrlChange,
  };
}

export { createNetworkCandidateTracker };
