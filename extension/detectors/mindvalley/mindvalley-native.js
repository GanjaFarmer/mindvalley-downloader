import { logDebug } from "../../log.js";
import {
  findMindvalleyMainM3u8FromPerformance,
  simpleStableId,
  ensureMindvalleyM3u8Tracking,
  normalizeMindvalleyManifestUrl,
} from "./mindvalley-utils.js";

export function isMindvalleyDomain() {
  try {
    const host = String(window.location.hostname || "").toLowerCase();
    return host === "mindvalley.com" || host.endsWith(".mindvalley.com");
  } catch (_) {
    return false;
  }
}

export function findMindvalleyNativeVideo() {
  logDebug("🔍 Searching for Mindvalley native videos...");

  if (!isMindvalleyDomain()) {
    logDebug("🔍 Not on Mindvalley domain, skipping Mindvalley detection");
    return null;
  }

  ensureMindvalleyM3u8Tracking();

  const extractAssetId = (url) => {
    const match = String(url || "").match(/assets\/([0-9a-f-]{36})/i);
    return match ? match[1] : null;
  };

  const getVisibleArea = (el) => {
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return 0;
      // Only count area that intersects the viewport.
      const w = Math.max(0, Math.min(rect.right, window.innerWidth) - Math.max(rect.left, 0));
      const h = Math.max(0, Math.min(rect.bottom, window.innerHeight) - Math.max(rect.top, 0));
      return w * h;
    } catch (_) {
      return 0;
    }
  };

  const looksLikeSubtitlePlaylist = (url) =>
    /(\.webvtt\.m3u8|\.vtt\.m3u8|subtitle|captions)/i.test(String(url || ""));
  const looksLikeDirectMedia = (url) =>
    /\.(mp3|mp4|webm|mov|mkv)(\?|$)/i.test(String(url || "")) &&
    /mindvalley/i.test(String(url || ""));

  // Prefer pulling the playlist from the active <video> element directly. Performance entries can contain
  // prefetches for other lessons, which causes mismatched thumbnails.
  const findFromDom = () => {
    const videos = Array.from(document.querySelectorAll("video"));
    const candidates = [];

    for (const vid of videos) {
      const sources = Array.from(vid.querySelectorAll("source[src]"))
        .map((s) => s.getAttribute("src") || "")
        .filter(Boolean);
      const hlsSource = sources.find((src) => src.includes(".m3u8") && !looksLikeSubtitlePlaylist(src));
      if (!hlsSource) continue;

      const container = vid.closest(".video-js, .mv-video-item-container, .mv-universal-player-container") || vid;
      let score = getVisibleArea(container);
      try {
        const root = vid.closest(".video-js") || null;
        if (root?.classList?.contains("vjs-user-active")) score += 10_000_000;
        if (root?.classList?.contains("vjs-playing")) score += 5_000_000;
      } catch (_) {}

      candidates.push({ vid, url: hlsSource, score });
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates[0] || null;
  };

  const findDirectMediaFromDom = () => {
    const mediaEls = Array.from(document.querySelectorAll("video, audio"));
    const candidates = [];

    for (const media of mediaEls) {
      const sources = Array.from(media.querySelectorAll("source[src]"))
        .map((s) => s.getAttribute("src") || "")
        .filter(Boolean);
      const current = media.currentSrc || media.src || "";
      const directSource = [current, ...sources].find(looksLikeDirectMedia);
      if (!directSource) continue;

      const container =
        media.closest(".video-js, .mv-video-item-container, .mv-universal-player-container") ||
        media;
      let score = getVisibleArea(container);
      try {
        if (media.readyState >= 2) score += 10_000_000;
        if (!media.paused) score += 5_000_000;
        if (Number(media.currentTime || 0) > 0) score += 1_000_000;
      } catch (_) {}

      candidates.push({ vid: media, url: directSource, score });
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates[0] || null;
  };

  const domPick = findFromDom();
  const directPick = domPick ? null : findDirectMediaFromDom();

  // The URL is often only present after playback starts. If we can't get it from DOM, fall back to performance.
  const m3u8UrlRaw = domPick?.url || (!directPick ? findMindvalleyMainM3u8FromPerformance() : null);
  const m3u8Url = normalizeMindvalleyManifestUrl(m3u8UrlRaw);
  const directUrl = directPick?.url || "";
  const mediaUrl = m3u8Url || directUrl;
  if (!mediaUrl) {
    logDebug("❌ No Mindvalley HLS playlist found (try pressing play)");
    return null;
  }

  const h1 = document.querySelector("h1");
  const titleFromDom = h1 ? (h1.textContent || "").trim() : "";
  const pageTitle = (document.title || "").trim();
  const title = titleFromDom || pageTitle || "Mindvalley Video";

  const findVideoElementForStream = (streamUrl) => {
    try {
      const assetId = extractAssetId(streamUrl);
      if (assetId) {
        const sourceEl = document.querySelector(`source[src*="${assetId}"]`);
        const sourceVideo = sourceEl?.closest?.("video") || null;
        if (sourceVideo) return sourceVideo;
      }
      const videos = Array.from(document.querySelectorAll("video"));
      for (const vid of videos) {
        const sources = Array.from(vid.querySelectorAll("source[src]")).map((s) => s.getAttribute("src") || "");
        const current = vid.currentSrc || vid.src || "";
        const haystack = [current, ...sources].filter(Boolean);
        if (haystack.some((value) => value === streamUrl)) return vid;
        if (assetId && haystack.some((value) => value.includes(assetId))) return vid;
      }
    } catch (_) {}
    return document.querySelector("video") || null;
  };

  const videoEl = domPick?.vid || directPick?.vid || findVideoElementForStream(m3u8Url);
  const thumbnail = (() => {
    const normalize = (value) => String(value || "").trim();
    const looksValid = (value) => {
      if (!value) return false;
      if (value.startsWith("data:")) return false;
      return true;
    };
    const isLikelyThumb = (value) => {
      const url = normalize(value);
      if (!looksValid(url)) return false;
      if (/(\.jpg|\.jpeg|\.png|\.webp|\.gif)(\?|$)/i.test(url)) return true;
      if (/assets\.mindvalley\.com/i.test(url)) return true;
      if (/(thumb|thumbnail|poster|preview)/i.test(url)) return true;
      return false;
    };
    const extractStyleUrl = (el) => {
      if (!el) return null;
      try {
        const style = el.style?.backgroundImage || "";
        const computed = typeof getComputedStyle === "function" ? getComputedStyle(el).backgroundImage : "";
        const raw = style || computed || "";
        const match = raw.match(/url\(["']?(.*?)["']?\)/i);
        return match?.[1] || null;
      } catch (_) {
        return null;
      }
    };
    const getImgSrc = (img) => {
      if (!img) return null;
      return (
        img.getAttribute?.("src") ||
        img.getAttribute?.("data-src") ||
        img.dataset?.src ||
        img.dataset?.lazySrc ||
        img.dataset?.original ||
        img.currentSrc ||
        img.src ||
        null
      );
    };

    const candidates = [];
    const scored = [];

    const pushCandidate = (url, score = 0) => {
      const normalized = normalize(url);
      if (!normalized) return;
      candidates.push(normalized);
      scored.push({ url: normalized, score });
    };

    const getArea = (el) => {
      try {
        const rect = el.getBoundingClientRect();
        return Math.max(0, rect.width) * Math.max(0, rect.height);
      } catch (_) {
        return 0;
      }
    };

    try {
      if (videoEl?.poster) pushCandidate(videoEl.poster, 1);
    } catch (_) {}

    try {
      const containerSelectors = [
        ".video-js",
        ".mv-video-item-container",
        ".mv-universal-player-container",
        ".mv-universal-player",
      ];
      const closest = videoEl?.closest?.(containerSelectors.join(", ")) || null;
      const searchContainers = closest ? [closest] : [];

      for (const container of searchContainers) {
        const containerArea = getArea(container);
        const posterRoots = container.querySelectorAll(
          ".vjs-poster, .video-js .vjs-poster, picture.vjs-poster"
        );
        posterRoots.forEach((root) => {
          const styleUrl = extractStyleUrl(root);
          if (styleUrl) pushCandidate(styleUrl, containerArea);
          const imgs = root.querySelectorAll("img");
          imgs.forEach((img) => pushCandidate(getImgSrc(img), containerArea));
        });

        const posterImgs = container.querySelectorAll(
          "img[src*=\"assets.mindvalley.com\"], img[data-src*=\"assets.mindvalley.com\"], picture img"
        );
        posterImgs.forEach((img) => {
          const score =
            (img.naturalWidth || 0) * (img.naturalHeight || 0) || containerArea;
          pushCandidate(getImgSrc(img), score);
        });
      }
    } catch (_) {}

    try {
      const og = document.querySelector('meta[property="og:image"], meta[name="og:image"]');
      if (og?.content) candidates.push(og.content);
    } catch (_) {}

    const pickedFromScores = scored
      .filter((entry) => isLikelyThumb(entry.url))
      .sort((a, b) => b.score - a.score)[0]?.url;
    if (pickedFromScores) return pickedFromScores;

    const picked = candidates.map(normalize).find(isLikelyThumb);
    if (picked) return picked;

    try {
      const og = document.querySelector('meta[property="og:image"], meta[name="og:image"]');
      if (og?.content && isLikelyThumb(og.content)) return og.content;
    } catch (_) {}

    return null;
  })();
  const isDirectAudio = /\.mp3(\?|$)/i.test(directUrl);
  // A direct progressive file (e.g. assets.mindvalley.com/...mp4) is not an HLS playlist.
  const directVideoExt = !isDirectAudio && mediaUrl === directUrl
    ? (String(directUrl || "").match(/\.(mp4|m4v|webm|mov)(\?|$)/i)?.[1] || "").toLowerCase()
    : "";
  const ext = isDirectAudio ? "mp3" : directVideoExt || "m3u8";
  const formatType = isDirectAudio ? "audio" : directVideoExt ? "mp4" : "hls";
  const id = `mindvalley-${simpleStableId(mediaUrl)}`;

  return {
    id,
    playbackId: id,
    title,
    url: mediaUrl,
    m3u8Url: m3u8Url || null,
    element: videoEl,
    platform: "Mindvalley",
    source: isDirectAudio ? "dom_direct_audio" : directVideoExt ? "dom_direct_video" : "performance_main_m3u8",
    pageUrl: window.location.href,
    pageTitle,
    thumbnail,
    duration: null,
    format_type: formatType,
    ext,
    selectedFormat: {
      url: mediaUrl,
      ext,
      format_type: formatType,
      format_id: "auto"
    }
  };
}

export function findAllMindvalleyNativeVideos() {
  const first = findMindvalleyNativeVideo();
  return first ? [first] : [];
}

try {
  if (isMindvalleyDomain()) {
    ensureMindvalleyM3u8Tracking();
  }
} catch (_) {}
