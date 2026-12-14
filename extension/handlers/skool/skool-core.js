import { logDebug, logMemory } from './skool-logger.js';

export function getCurrentDownloadId() {
  return this.utils && this.utils.currentDownloadId
    ? this.utils.currentDownloadId
    : null;
}

/**
 * Download a Skool video with progress tracking
 * @param {Object} videoInfo - Video information 
 * @param {string|null} downloadId - Download ID from queue system
 */
export async function downloadVideo(videoInfo, downloadId = null) {
  logDebug(`🎓 Starting background Skool download for: "${videoInfo.title}"`, {
    id: downloadId || this.utils?.currentDownloadId || null,
    source: videoInfo?.source || 'unknown',
  });
  logMemory('downloadVideo:start');

  // Use provided downloadId or get from utils (queue system should always provide this now)
  const actualDownloadId = downloadId || this.utils.currentDownloadId;
  if (!actualDownloadId) {
    throw new Error('No download ID available - queue system error');
  }
  logDebug(`🎓 Using download ID: ${actualDownloadId}`);

  const globalState = this.utils.getGlobalState();
  this.utils.setGlobalState({
    // Don't reset downloadCancelled flag here - let cancellation system manage it
    activeDownloads: globalState.activeDownloads + 1,
  });

  try {
    const fileName = this.utils.sanitizeFileName(videoInfo.title) + ".mp4";

    // Get authenticated M3U8 URL from content script
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (!tab) throw new Error("No active tab found to extract video info.");

    this.utils.sendProgressToPopup(0, "Extracting authenticated video URLs...", "", actualDownloadId);

    // Get authenticated URLs from content script (detection only)
    const response = await chrome.tabs.sendMessage(tab.id, {
      action: "extractSkoolVideoInfo",
      videoInfo: videoInfo,
    });

    if (!response || !response.success) {
      throw new Error(
        response.error || "Failed to extract authenticated video URLs."
      );
    }

    const authenticatedVideoInfo = response.videoInfo;
    
    // Verify we have an authenticated M3U8 URL
    if (!authenticatedVideoInfo.m3u8Url) {
      throw new Error("No authenticated M3U8 URL found");
    }

    if (!authenticatedVideoInfo.m3u8Url.includes('token=')) {
      console.warn('⚠️ M3U8 URL may not be properly authenticated - proceeding anyway');
    }

    logDebug('✅ Found authenticated M3U8 URL:', authenticatedVideoInfo.m3u8Url.substring(0, 100) + '...');
    logDebug('🔍 Auth context received:');
    logDebug('  - Origin:', authenticatedVideoInfo.authContext?.origin);
    logDebug('  - Referrer:', authenticatedVideoInfo.authContext?.referrer);
    logDebug('  - Cookies available:', !!authenticatedVideoInfo.authContext?.cookies);
    
    // Download using hybrid approach: proxy for manifest, direct for segments
    logDebug('🚀 Starting hybrid download (proxy manifest, direct segments)...');
    await this.downloadSegmentsDirect(authenticatedVideoInfo.m3u8Url, fileName, authenticatedVideoInfo.authContext, tab.id, actualDownloadId);
    logMemory('downloadVideo:afterDirect');
    
  } catch (error) {
    console.error("❌ Skool background download failed:", error?.stack || error);
    
    // Check if this was a cancellation rather than an actual error
    if (error.message.includes('cancelled by user')) {
      logDebug('🚫 Download was cancelled, sending cancellation notification');
      this.utils.sendDownloadCancelled('Skool download cancelled');
    } else {
      this.utils.sendDownloadError(`Skool Download Failed: ${error.message}`);
    }
    
    const globalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      activeDownloads: Math.max(0, globalState.activeDownloads - 1),
    });
    throw error;
  }
}

