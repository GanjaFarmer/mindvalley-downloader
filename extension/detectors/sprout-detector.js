import { logDebug } from '../log.js';

const EMBED_REGEX = /videos\.sproutvideo\.com\/embed\/([a-f0-9]{18})/i;
const IFRAME_SELECTOR = [
  'iframe[src*="sproutvideo"]',
  'iframe[src*="vids.io"]',
  'iframe[data-src*="sproutvideo"]',
  'iframe[data-src*="vids.io"]',
  'iframe[data-lazy-src*="sproutvideo"]',
  'iframe[data-lazy-src*="vids.io"]',
].join(', ');
const VIDEO_HOST_HINT = /(sproutvideo|cloudfront)\./i;

function normalizeUrl(url) {
  if (!url) return null;
  try {
    return new URL(url, window.location.href).toString();
  } catch (_) {
    return String(url);
  }
}

function extractEmbedInfo(url) {
  const match = String(url || "").match(EMBED_REGEX);
  if (!match) return null;
  return {
    id: match[1],
    embedUrl: normalizeUrl(url)?.replace(/&amp;/g, "&") || url
  };
}

function buildCandidate({ id, embedUrl, directVideoUrl, source }) {
  const title = document.title || (id ? `SproutVideo ${id}` : "SproutVideo");
  const pageUrl = window.location.href;
  const pageTitle = document.title || null;
  return {
    platform: "SproutVideo",
    id: id || null,
    url: embedUrl || directVideoUrl || null,
    embedUrl: embedUrl || null,
    directVideoUrl: directVideoUrl || null,
    title,
    pageTitle,
    pageUrl,
    source: source || "dom"
  };
}

export function isSproutDomain() {
  const host = window.location.hostname || "";
  return /sproutvideo\.com$/i.test(host) || /vids\.io$/i.test(host);
}

export function findSproutEmbed() {
  const all = findAllSproutEmbeds();
  return all.length ? all[0] : null;
}

export function findAllSproutEmbeds() {
  const candidates = [];
  const seen = new Set();

  const addCandidate = (candidate) => {
    if (!candidate || (!candidate.url && !candidate.directVideoUrl)) return;
    const key = `${candidate.id || "unknown"}:${candidate.url || candidate.directVideoUrl}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push(candidate);
  };

  try {
    const embedInfo = extractEmbedInfo(window.location.href);
    if (embedInfo) {
      addCandidate(buildCandidate({ ...embedInfo, source: "page" }));
    }
  } catch (_) {}

  try {
    const videos = Array.from(document.querySelectorAll("video"));
    for (const video of videos) {
      const src = video.currentSrc || video.src;
      if (src && VIDEO_HOST_HINT.test(src)) {
        addCandidate(buildCandidate({ directVideoUrl: normalizeUrl(src), source: "video" }));
      }
      const sources = Array.from(video.querySelectorAll("source"));
      for (const source of sources) {
        const sourceUrl = source.src || source.getAttribute("src");
        if (sourceUrl && VIDEO_HOST_HINT.test(sourceUrl)) {
          addCandidate(buildCandidate({ directVideoUrl: normalizeUrl(sourceUrl), source: "video-source" }));
        }
      }
    }
  } catch (_) {}

  try {
    const iframes = Array.from(document.querySelectorAll(IFRAME_SELECTOR));
    for (const frame of iframes) {
      const src =
        frame.getAttribute("src") ||
        frame.getAttribute("data-src") ||
        frame.getAttribute("data-lazy-src") ||
        frame.dataset?.src ||
        frame.dataset?.lazySrc ||
        frame.src;
      if (!src) continue;
      const embedInfo = extractEmbedInfo(src);
      if (embedInfo) {
        addCandidate(buildCandidate({ ...embedInfo, source: "iframe" }));
      }
    }
  } catch (_) {}

  try {
    const scripts = Array.from(document.querySelectorAll("script"));
    for (const script of scripts) {
      const content = script.textContent || "";
      const match = content.match(EMBED_REGEX);
      if (match) {
        const embedUrl = `https://videos.sproutvideo.com/embed/${match[1]}`;
        addCandidate(buildCandidate({ id: match[1], embedUrl, source: "script" }));
      }
    }
  } catch (error) {
    logDebug("Sprout script scan failed:", error);
  }

  return candidates;
}
