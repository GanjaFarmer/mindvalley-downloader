export function getElementViewportIntersectionArea(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return 0;
  const rect = el.getBoundingClientRect();
  const w = Math.max(0, rect.width);
  const h = Math.max(0, rect.height);
  if (w === 0 || h === 0) return 0;

  const left = Math.max(0, rect.left);
  const top = Math.max(0, rect.top);
  const right = Math.min(window.innerWidth, rect.right);
  const bottom = Math.min(window.innerHeight, rect.bottom);
  const iw = Math.max(0, right - left);
  const ih = Math.max(0, bottom - top);
  return iw * ih;
}

export function getLikelyPlayingBonus(el) {
  try {
    const isVideo = String(el?.tagName || '').toLowerCase() === 'video';
    const video = isVideo ? el : (el?.querySelector?.('video') || el?.shadowRoot?.querySelector?.('video'));
    if (!video) return 0;
    if (video.paused === false && video.currentTime > 0) return 1_000_000_000;
  } catch (_) {}
  return 0;
}

export function pickBestVisibleElement(elements) {
  if (!Array.isArray(elements) || elements.length === 0) return null;
  let bestEl = null;
  let bestScore = -1;
  for (const el of elements) {
    const area = getElementViewportIntersectionArea(el);
    const score = area + getLikelyPlayingBonus(el);
    if (score > bestScore) {
      bestScore = score;
      bestEl = el;
    }
  }
  return bestEl;
}

export function findAuthenticatedSkoolM3u8FromPerformance(playbackId) {
  try {
    const perf = globalThis.performance;
    if (!perf || typeof perf.getEntriesByType !== 'function') return null;
    const entries = perf.getEntriesByType('resource') || [];
    const needle = playbackId ? `${playbackId}.m3u8` : null;

    let bestUrl = null;
    let bestStart = -1;

    for (const entry of entries) {
      const url = entry?.name;
      if (typeof url !== 'string') continue;
      if (!url.includes('.m3u8')) continue;
      if (!url.includes('video.skool.com')) continue;
      if (!url.includes('token=')) continue;
      if (needle && !url.includes(needle)) continue;

      const start = typeof entry.startTime === 'number' ? entry.startTime : 0;
      if (start >= bestStart) {
        bestStart = start;
        bestUrl = url;
      }
    }

    return bestUrl;
  } catch (_) {
    return null;
  }
}
