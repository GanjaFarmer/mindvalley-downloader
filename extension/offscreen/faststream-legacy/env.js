import "../../site-config.js";
import "../../logger.js";
import {
  bytesToHex,
  bytesToAscii,
  toUint8Array,
  peekBlobHeader,
  containsMP4Box,
  containsEBML,
  detectContainerFromBytes,
  isAdtsFrame,
  isSegmentFMP4,
  getMP4BoxType,
  containsBox,
} from "../faststream-utils.js";

try {
  const map = { none: "silent", error: "error", warn: "warn", log: "info", info: "info", debug: "debug" };
  const sc = globalThis.SiteConfig || {};
  const lvl = map[String(sc.LOG_LEVEL || "").toLowerCase()] || undefined;
  if (globalThis.sLogger) {
    try {
      globalThis.__SERP_VIDEO_LOG_FILE__ =
        globalThis.__SERP_VIDEO_LOG_FILE__ || "serp-video-downloader/log.txt";
    } catch (_) {}
    globalThis.sLogger.setPrefix("SERP-VIDEO-OFFSCREEN");
    if (lvl) globalThis.sLogger.setLevel(lvl);
    try {
      globalThis.sLogger.file.header("offscreen-faststream-legacy start");
    } catch (_) {}
  }
} catch (_) {}

console.log("🚀 FastStream Offscreen script starting...", {
  ua: typeof navigator !== "undefined" && navigator.userAgent ? navigator.userAgent : "unknown",
});

export function logMemory(tag = "mem") {
  try {
    const m = typeof performance !== "undefined" && performance.memory ? performance.memory : null;
    if (m) {
      console.log(`🧠 ${tag}: used=${m.usedJSHeapSize} total=${m.totalJSHeapSize} limit=${m.jsHeapSizeLimit}`);
    }
  } catch (_) {}
}

export const getBatchSize = (totalSegments) => Math.min(10, totalSegments);

export const debugLog = (message, level = "info") => {
  const msg = String(message || "");
  const isImportant =
    /[❌✅]/.test(msg) ||
    /\b(starting|failed|completed|error|exception)\b/i.test(msg) ||
    /\b(mux|muxing|fmp4|dash a\/v|split a\/v|audio|video)\b/i.test(msg) ||
    level === "error";

  if (isImportant) {
    console.log(msg);
    try {
      chrome.runtime
        .sendMessage({
          type: "DEBUG_MESSAGE",
          message: `📱 FASTSTREAM OFFSCREEN: ${msg}`,
          level: level,
        })
        .catch(() => {});
    } catch (error) {}
  }
};

export const parseMpdData = (mpdData) => {
  try {
    let mpdXml = "";
    if (typeof mpdData === "string") {
      mpdXml = mpdData;
    } else if (mpdData.mpdContent) {
      mpdXml = mpdData.mpdContent;
    } else if (mpdData.manifestContent) {
      mpdXml = mpdData.manifestContent;
    } else {
      debugLog("DASH MPD: Unknown data format, using defaults");
      mpdXml = "";
    }

    debugLog(`DASH MPD: Processing XML length: ${mpdXml.length} chars`);

    let totalDuration = 509.037;
    const durationMatch = mpdXml.match(/mediaPresentationDuration="PT([\d.]+)S"/);
    if (durationMatch) {
      totalDuration = parseFloat(durationMatch[1]);
      debugLog(`DASH MPD: Found duration: ${totalDuration}s`);
    }

    const timescale = 1000000;
    const segmentTimeline = { video: [], audio: [] };

    const audioAdaptationMatch = mpdXml.match(
      /<AdaptationSet[^>]*contentType="audio"[^>]*>.*?<\/AdaptationSet>/s
    );
    if (audioAdaptationMatch) {
      const audioSection = audioAdaptationMatch[0];
      const audioTimelineMatches = [...audioSection.matchAll(/<S t="(\d+)" d="(\d+)"/g)];
      audioTimelineMatches.forEach((match) => {
        const t = parseInt(match[1]);
        const d = parseInt(match[2]);
        segmentTimeline.audio.push({ t, d });
      });
      debugLog(`DASH MPD: Found ${segmentTimeline.audio.length} audio timeline entries`);
    }

    const allAdaptationSets = [...mpdXml.matchAll(/<AdaptationSet[^>]*>.*?<\/AdaptationSet>/gs)];
    for (const adaptationSet of allAdaptationSets) {
      const section = adaptationSet[0];
      if (section.includes('contentType="audio"')) continue;

      const representations = [...section.matchAll(/<Representation[^>]*bandwidth="(\d+)"[^>]*>/g)];
      const hasHighBandwidth = representations.some((rep) => parseInt(rep[1]) > 500000);

      if (hasHighBandwidth) {
        const videoTimelineMatches = [...section.matchAll(/<S t="(\d+)" d="(\d+)"/g)];
        videoTimelineMatches.forEach((match) => {
          const t = parseInt(match[1]);
          const d = parseInt(match[2]);
          segmentTimeline.video.push({ t, d });
        });
        debugLog(`DASH MPD: Found ${segmentTimeline.video.length} video timeline entries`);
        break;
      }
    }

    return { totalDuration, timescale, segmentTimeline };
  } catch (error) {
    debugLog(`DASH MPD: Parse failed, using defaults: ${error.message}`);
    return {
      totalDuration: 509.037,
      timescale: 1000000,
      segmentTimeline: { video: [], audio: [] },
    };
  }
};

const normalizeMediaDownloadFileName = (fileName, mimeType = '') => {
  const safeName = String(fileName || 'video.mp4').replace(/[\/:*?"<>|]+/g, '_').trim() || 'video.mp4';
  const ext = mimeType.includes('webm') ? 'webm' : 'mp4';
  if (mimeType.includes('video/') || mimeType.includes('audio/')) {
    if (/\.(mp4|m4a|webm|mkv|mov)$/i.test(safeName)) return safeName;
    if (/\.txt$/i.test(safeName)) return safeName.replace(/\.txt$/i, `.${ext}`);
    return `${safeName}.${ext}`;
  }
  return safeName;
};

export const downloadBlob = async (blob, fileName, notificationName = fileName) => {
  fileName = normalizeMediaDownloadFileName(fileName, blob?.type || '');
  notificationName = normalizeMediaDownloadFileName(notificationName, blob?.type || '');
  const expectedType = /\.webm$/i.test(fileName) ? 'video/webm' : (/\.(mp4|m4a|mov)$/i.test(fileName) ? 'video/mp4' : (blob?.type || ''));
  if (expectedType && blob?.type !== expectedType) {
    debugLog(`[YT-FILENAME-FIX-20260523] Retyping output blob for ${fileName}: ${blob?.type || 'empty'} -> ${expectedType}`);
    blob = new Blob([blob], { type: expectedType });
  }
  debugLog(`[YT-FILENAME-FIX-20260523] Requesting browser download: ${fileName} (${blob?.type || 'empty'}, ${blob?.size || 0} bytes)`);
  const blobUrl = URL.createObjectURL(blob);
  const notifyComplete = (extra = {}) => {
    try {
      chrome.runtime
        .sendMessage({
          type: "DOWNLOAD_COMPLETE_NOTIFICATION",
          fileName: notificationName,
          ...extra,
        })
        .catch(() => {});
    } catch (error) {}
  };
  const revokeLater = (delayMs = 60000) => {
    setTimeout(() => {
      try { URL.revokeObjectURL(blobUrl); } catch {}
    }, delayMs);
  };

  try {
    const response = await chrome.runtime.sendMessage({
      type: 'DOWNLOAD_BLOB_URL',
      blobUrl,
      fileName,
      notificationName,
      mimeType: blob?.type || '',
    });
    if (response?.success) {
      revokeLater();
      return response;
    }
    throw new Error(response?.error || 'background blob download failed');
  } catch (error) {
    debugLog(`⚠️ background blob download unavailable, using anchor: ${error?.message || error}`);
  }

  const a = document.createElement("a");
  a.href = blobUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  notifyComplete({ downloadInitiated: true, fallback: 'anchor' });
  revokeLater();
};

export {
  bytesToHex,
  bytesToAscii,
  toUint8Array,
  peekBlobHeader,
  containsMP4Box,
  containsEBML,
  detectContainerFromBytes,
  isAdtsFrame,
  isSegmentFMP4,
  getMP4BoxType,
  containsBox,
};
