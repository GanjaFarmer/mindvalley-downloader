import { logDebug } from '../../log.js';
import {
  LOOM_UNAVAILABLE_MESSAGE,
  callLoomUrlApi,
  fetchLoomEmbedPageState,
  resolveLoomVideoMetadata,
} from './loom-api.js';
import { downloadLoomDash } from './loom-dash.js';
import { downloadLoomHls } from './loom-hls.js';

// Loom publishes each DASH (.mpd) video as HLS too: .../dash/<file>.mpd becomes .../hls/playlist.m3u8 and the
// same signed query (Policy, Signature, Key-Pair-Id) authorizes it. Returns null for any other URL.
export function loomDashToHlsUrl(dashUrl) {
  let url;
  try {
    url = new URL(dashUrl);
  } catch (_) {
    return null;
  }
  if (!/(^|\.)loom\.com$/i.test(url.hostname)) return null;
  const match = url.pathname.match(/^(.*)\/dash\/[^/]+\.mpd$/i);
  if (!match) return null;
  url.pathname = `${match[1]}/hls/playlist.m3u8`;
  return url.href;
}

export async function isLoomHlsManifestAvailable(hlsUrl, fetchImpl = fetch) {
  try {
    const response = await fetchImpl(hlsUrl, { credentials: 'omit', cache: 'no-store' });
    if (!response?.ok) return false;
    const text = await response.text();
    return text.trimStart().startsWith('#EXTM3U');
  } catch (_) {
    return false;
  }
}

export async function extractInfo(url, password = null) {
  const videoIdMatch = url.match(/\/(?:share|embed)\/([a-f0-9]{32})/);
  if (!videoIdMatch) return null;

  const videoId = videoIdMatch[1];
  const isEmbedUrl = url.includes("/embed/");

  logDebug(`🆔 Video ID: ${videoId}`);
  logDebug(`🔗 Is embed URL: ${isEmbedUrl}`);

  const { metadata, cdnUrl } = await resolveLoomVideoMetadata({ videoId, password });

  if (!metadata) {
    throw new Error(LOOM_UNAVAILABLE_MESSAGE);
  }

  if (metadata.__typename === "VideoPasswordMissingOrIncorrect") {
    throw new Error(
      "This Loom video is password-protected. Please provide the correct password."
    );
  }

  if (metadata.__typename === "PrivateVideo") {
    throw new Error(
      metadata.message || "This video is private and cannot be accessed."
    );
  }

  if (metadata.__typename !== "RegularUserVideo") {
    throw new Error(
      metadata.message || "Could not retrieve Loom video metadata."
    );
  }

  return {
    platform: "Loom",
    url: url,
    id: metadata.id || videoId,
    title: metadata.name || `Loom Video ${videoId}`,
    owner: metadata.owner?.display_name || null,
    duration: metadata.video_properties?.duration || 0,
    width: metadata.video_properties?.width || null,
    height: metadata.video_properties?.height || null,
    description: metadata.description || null,
    isEmbed: isEmbedUrl,
    // Signed playlist URL from the embed page, used when raw-url/transcoded-url are unavailable.
    cdnUrl: cdnUrl || null,
    files: [],
  };
}

export async function downloadVideo(url, password) {
  logDebug(`🎬 Starting LOOM download for: ${url}`);

  // Use downloadId from queue system for consistent progress tracking
  const downloadId = this.utils.currentDownloadId;
  if (!downloadId) {
    throw new Error('No download ID available - queue system error');
  }
  logDebug(`📦 Loom download ID: ${downloadId}`);

  const globalState = this.utils.getGlobalState();
  this.utils.setGlobalState({
    // Don't reset downloadCancelled flag here - let cancellation system manage it
    activeDownloads: globalState.activeDownloads + 1,
  });

  // Remove duplicate counting for DASH downloads - they handle their own completion notifications
  
  try {
    const videoInfo = await this.extractInfo(url, password);
    if (!videoInfo) throw new Error("Could not extract Loom video metadata.");

    // Update the queue/task title so the download card shows the real Loom title
    try { await this.utils.updateDownloadTitle(downloadId, videoInfo.title); } catch (_) {}

    this.utils.sendProgressToPopup(0, "Getting download URLs...", "", downloadId);

    logDebug(`🔍 Getting download URLs for video ID: ${videoInfo.id}`);
    
    let rawUrl = null;
    try {
      rawUrl = await callLoomUrlApi({
        endpoint: 'raw-url',
        videoId: videoInfo.id,
        password,
        uuidv4: this.utils.uuidv4,
      });
    } catch (error) {
      console.warn("⚠️ raw-url failed, trying other Loom sources:", error.message);
    }
    logDebug(`🔗 Raw URL result: ${rawUrl}`);
    
    let transcodedUrl = null;
    try {
      transcodedUrl = await callLoomUrlApi({
        endpoint: 'transcoded-url',
        videoId: videoInfo.id,
        password,
        uuidv4: this.utils.uuidv4,
      });
      logDebug(`🔗 Transcoded URL result: ${transcodedUrl}`);
    } catch (error) {
      console.warn(
        "⚠️ transcoded-url failed, will use raw-url if available:",
        error.message
      );
    }

    const isDirectMp4 = (candidate) => /\.mp4(\?|$)/i.test(candidate || "");
    const preferTranscoded = transcodedUrl && isDirectMp4(transcodedUrl);
    let downloadUrl = preferTranscoded ? transcodedUrl : (rawUrl || transcodedUrl || videoInfo.cdnUrl);
    if (!downloadUrl) {
      // Last resort: the embed page carries a signed playlist URL for viewable videos.
      const fromEmbed = await fetchLoomEmbedPageState(videoInfo.id);
      downloadUrl = fromEmbed?.cdnUrl || null;
    }
    if (!downloadUrl) {
      throw new Error(LOOM_UNAVAILABLE_MESSAGE);
    }

    logDebug("🔗 Final Download URL:", downloadUrl);
    logDebug("🔍 URL analysis:", {
      isM3U8: downloadUrl.includes(".m3u8"),
      isMPD: downloadUrl.includes(".mpd"),
      hasSplit: downloadUrl.includes("-split"),
      url: downloadUrl
    });

    const fileName = this.utils.sanitizeFileName(videoInfo.title) + ".mp4";

    if (downloadUrl.includes(".m3u8")) {
      await downloadLoomHls({
        hlsUrl: downloadUrl,
        fileName,
        isEmbedUrl: videoInfo.isEmbed,
        videoInfo,
        downloadId,
        utils: this.utils,
        downloadDASHSegments: this.downloadDASHSegments.bind(this),
        downloadHLSSegments: this.downloadHLSSegments.bind(this),
      });
    } else if (downloadUrl.includes(".mpd")) {
      // A Loom .mpd source is downloaded from its HLS copy when Loom serves one. Off-screen QA
      // (2026-11-10, 5 GB container): Mindvalley 4.0.13's DASH path crashed the browser while merging a
      // 37-minute Loom whose transcoded-url is 204 (it passed with 12 GB); the HLS copy saved one
      // playable H.264/AAC MP4 at the same resolution. DASH stays as the fallback.
      const hlsCopyUrl = loomDashToHlsUrl(downloadUrl);
      if (hlsCopyUrl && (await isLoomHlsManifestAvailable(hlsCopyUrl))) {
        logDebug("📺 Loom DASH source: using its HLS copy");
        await downloadLoomHls({
          hlsUrl: hlsCopyUrl,
          fileName,
          isEmbedUrl: videoInfo.isEmbed,
          videoInfo,
          downloadId,
          utils: this.utils,
          downloadDASHSegments: this.downloadDASHSegments.bind(this),
          downloadHLSSegments: this.downloadHLSSegments.bind(this),
        });
      } else {
        logDebug("📺 Loom DASH source: no HLS copy, using DASH");
        await downloadLoomDash({
          dashUrl: downloadUrl,
          fileName,
          isEmbedUrl: videoInfo.isEmbed,
          videoInfo,
          downloadId,
          utils: this.utils,
          downloadDASHSegments: this.downloadDASHSegments.bind(this),
        });
      }
    } else {
      // For direct downloads, use the main downloadId for consistency
      this.utils.sendProgressToPopup(50, "Starting direct download...", "", downloadId);
      
      await this.utils.downloadFile(downloadUrl, fileName, downloadId);
      
      // Send final 100% progress update for direct downloads
      this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", downloadId);
    }

    // Don't send download complete here - let the actual Chrome download completion handle it
    logDebug("📥 Loom processing completed, awaiting Chrome download completion");
  } catch (error) {
    console.error("❌ Loom download failed:", error);
    this.utils.sendDownloadError(`Loom Download Failed: ${error.message}`);
    throw error;
  } finally {
    const globalState = this.utils.getGlobalState();
    // Don't decrement activeDownloads here - DASH downloads handle this via DOWNLOAD_COMPLETE_NOTIFICATION
    // This prevents double-decrementing the counter
    // Don't close offscreen here - let the Chrome download completion handle it
    logDebug(`📊 Loom handler finished, activeDownloads: ${globalState.activeDownloads}, keeping offscreen open for Chrome download`);
  }
}

export async function downloadHLS(hlsUrl, fileName, isEmbedUrl = false, videoInfo = null, downloadId = null, options = null) {
  return downloadLoomHls({
    hlsUrl,
    fileName,
    isEmbedUrl,
    videoInfo,
    downloadId,
    options,
    utils: this.utils,
    downloadDASHSegments: this.downloadDASHSegments.bind(this),
    downloadHLSSegments: this.downloadHLSSegments.bind(this),
  });
}

export async function downloadDASH(dashUrl, fileName, isEmbedUrl = false, videoInfo = null, downloadId = null) {
  return downloadLoomDash({
    dashUrl,
    fileName,
    isEmbedUrl,
    videoInfo,
    downloadId,
    utils: this.utils,
    downloadDASHSegments: this.downloadDASHSegments.bind(this),
  });
}
