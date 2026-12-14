function normalizeUrl(url) {
  if (!url) return null;
  try {
    return new URL(url, window.location.href).toString();
  } catch (error) {
    return String(url);
  }
}

function classifyMediaUrl(url, typeHint = "") {
  const lowerUrl = String(url || "").toLowerCase();
  const hint = String(typeHint || "").toLowerCase();
  if (
    lowerUrl.includes(".m3u8") ||
    hint.includes("application/vnd.apple.mpegurl") ||
    hint.includes("application/x-mpegurl")
  ) {
    return { ext: "m3u8", format: "hls" };
  }
  if (lowerUrl.includes(".mpd") || hint.includes("application/dash+xml")) {
    return { ext: "mpd", format: "dash" };
  }
  const videoExtMatch = lowerUrl.match(/\.(mp4|webm|mov|mkv)(\?|$)/);
  if (videoExtMatch || hint.startsWith("video/")) {
    const ext = videoExtMatch ? videoExtMatch[1] : "mp4";
    return { ext, format: "mp4" };
  }
  return null;
}

export function detectGenericVideoSources() {
  const candidates = [];
  const seen = new Set();
  const pageTitle = document.title || "Video";
  const pageUrl = window.location.href;

  const addCandidate = (url, meta = {}) => {
    const normalized = normalizeUrl(url);
    if (!normalized) return;
    const classified = classifyMediaUrl(normalized, meta.type);
    if (!classified) return;
    const key = `${classified.format}:${normalized}`;
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({
      platform: "Generic",
      url: normalized,
      format_type: classified.format,
      ext: classified.ext,
      source: meta.source || "dom",
      title: meta.title || pageTitle,
      pageTitle,
      pageUrl,
    });
  };

  try {
    const videos = Array.from(document.querySelectorAll("video"));
    for (const video of videos) {
      addCandidate(video.currentSrc || video.src, { source: "video" });
      const sources = Array.from(video.querySelectorAll("source"));
      for (const source of sources) {
        addCandidate(source.src || source.getAttribute("src"), {
          source: "video-source",
          type: source.type || source.getAttribute("type"),
        });
      }
    }

    const sources = Array.from(document.querySelectorAll("source[src], source[data-src]"));
    for (const source of sources) {
      addCandidate(source.src || source.getAttribute("data-src"), {
        source: "source",
        type: source.type || source.getAttribute("type"),
      });
    }

    const links = Array.from(document.querySelectorAll('a[href*=".mp4"], a[href*=".m3u8"], a[href*=".mpd"]'));
    for (const link of links) {
      addCandidate(link.href, { source: "link", title: link.textContent?.trim() || pageTitle });
    }
  } catch (error) {
    console.warn("Generic media detection failed:", error);
  }

  return candidates;
}
