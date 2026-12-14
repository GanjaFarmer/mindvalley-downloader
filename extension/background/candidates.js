import { normalizeCandidateUrl } from "./network-candidates.js";

export function sendTabMessage(tabId, payload, timeoutMs = 2500) {
  return new Promise((resolve) => {
    if (typeof tabId !== "number") {
      resolve({ success: false, error: "Invalid tabId" });
      return;
    }
    let timeout = null;
    if (timeoutMs) {
      timeout = setTimeout(() => {
        resolve({ success: false, error: "content-timeout" });
      }, timeoutMs);
    }
    try {
      chrome.tabs.sendMessage(tabId, payload, (resp) => {
        if (timeout) clearTimeout(timeout);
        const err = chrome.runtime.lastError;
        if (err) {
          resolve({ success: false, error: err.message });
          return;
        }
        resolve(resp || { success: false, error: "No response" });
      });
    } catch (error) {
      if (timeout) clearTimeout(timeout);
      resolve({ success: false, error: error?.message || String(error) });
    }
  });
}

export async function getActiveTabId() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.id ?? null;
  } catch (_) {
    return null;
  }
}

function mergeCandidate(primary, secondary) {
  const primaryPlatform = String(primary?.platform || "");
  const secondaryPlatform = String(secondary?.platform || "");
  const preferPrimaryPlatform = primaryPlatform && primaryPlatform.toLowerCase() !== "generic";
  const preferSecondaryPlatform = secondaryPlatform && secondaryPlatform.toLowerCase() !== "generic";

  const merged = { ...(secondary || {}), ...(primary || {}) };
  if (preferPrimaryPlatform) {
    merged.platform = primaryPlatform;
  } else if (preferSecondaryPlatform) {
    merged.platform = secondaryPlatform;
  }

  merged.title = primary?.title || secondary?.title || merged.title;
  merged.thumbnail = primary?.thumbnail || secondary?.thumbnail || merged.thumbnail;
  merged.pageTitle = primary?.pageTitle || secondary?.pageTitle || merged.pageTitle;
  merged.pageUrl = primary?.pageUrl || secondary?.pageUrl || merged.pageUrl;
  merged.url = primary?.url || secondary?.url || merged.url;
  merged.format_type = primary?.format_type || secondary?.format_type || merged.format_type;
  merged.ext = primary?.ext || secondary?.ext || merged.ext;
  merged.source = primary?.source || secondary?.source || merged.source;
  return merged;
}

function mergeCandidateLists(primary = [], secondary = []) {
  const merged = new Map();
  const add = (candidate, preferPrimary) => {
    if (!candidate || !candidate.url) return;
    const normalized = normalizeCandidateUrl(candidate.url);
    if (!normalized) return;
    const key = `${candidate.format_type || candidate.ext || "unknown"}:${normalized}`;
    const existing = merged.get(key);
    const next = { ...candidate, url: normalized };
    if (!existing) {
      merged.set(key, next);
    } else {
      merged.set(key, preferPrimary ? mergeCandidate(next, existing) : mergeCandidate(existing, next));
    }
  };

  primary.forEach((candidate) => add(candidate, true));
  secondary.forEach((candidate) => add(candidate, false));
  return Array.from(merged.values());
}

async function collectContentCandidates(tabId) {
  const response = await sendTabMessage(tabId, { action: "getVideoCandidates" }, 4000);
  if (response?.success && Array.isArray(response.data)) {
    return response.data;
  }

  const fallback = await sendTabMessage(tabId, { action: "getVideoInfo" }, 3000);
  if (fallback?.success && fallback.videoInfo) {
    return [fallback.videoInfo];
  }

  return [];
}

export function createCandidateHandlers({ networkTracker }) {
  async function collectVideoCandidates(tabId) {
    const contentCandidates = await collectContentCandidates(tabId);
    const networkCandidates = networkTracker.getCandidates(tabId);
    return mergeCandidateLists(contentCandidates, networkCandidates);
  }

  async function handleDetectVideo(request, sender, sendResponse) {
    console.log("🎬 Processing detectVideoOnCurrentTab request");
    try {
      const [tab] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });

      if (!tab || !tab.url) {
        if (sendResponse) {
          sendResponse({ success: false, error: "No active tab found." });
        }
        return;
      }

      const candidates = await collectVideoCandidates(tab.id);
      const videoInfo = candidates[0] || null;

      if (videoInfo) {
        if (sendResponse) {
          sendResponse({ success: true, videoInfo: videoInfo });
        }
      } else {
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "No compatible video found on this page.",
          });
        }
      }
    } catch (error) {
      console.error("Error during video detection:", error);
      if (sendResponse) {
        sendResponse({ success: false, error: error.message });
      }
    }
  }

  async function handleGetVideoCandidates(request, sender, sendResponse) {
    try {
      const tabId = request?.tabId ?? sender?.tab?.id ?? (await getActiveTabId());
      if (!tabId) {
        sendResponse?.({ success: false, error: "No active tab found." });
        return;
      }

      const candidates = await collectVideoCandidates(tabId);
      let tabInfo = null;
      try {
        tabInfo = await chrome.tabs.get(tabId);
      } catch (_) {}

      const pageTitle = tabInfo?.title || null;
      const pageUrl = tabInfo?.url || null;
      const normalized = candidates.map((candidate) => ({
        ...candidate,
        title: candidate.title || pageTitle || candidate.url || "Video",
        pageTitle: candidate.pageTitle || pageTitle,
        pageUrl: candidate.pageUrl || pageUrl,
      }));

      sendResponse?.({ success: true, candidates: normalized });
    } catch (error) {
      sendResponse?.({ success: false, error: error?.message || String(error) });
    }
  }

  return {
    collectVideoCandidates,
    handleDetectVideo,
    handleGetVideoCandidates,
  };
}
