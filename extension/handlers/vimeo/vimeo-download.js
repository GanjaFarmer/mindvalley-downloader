import { logDebug } from '../../log.js';
import { ensureVimeoDnrRules } from './vimeo-dnr.js';
import { fetchJsonFromVimeoFrames } from './vimeo-frame-utils.js';
import { hlsStreamContainsAudio } from './vimeo-hls.js';
import { downloadFromPlaylistJson as downloadPlaylistJsonHelper, isPlaylistJsonUrl } from './vimeo-playlist.js';

export async function downloadVideo(url, videoInfo = null, selectedQualityIndex = null) {
  logDebug(`🎬 Starting VIMEO download for: ${url}`);

  // Use downloadId from queue system for consistent progress tracking
  this.mainDownloadId = this.utils.currentDownloadId;
  if (!this.mainDownloadId) {
    throw new Error('No download ID available - queue system error');
  }
  logDebug(`📦 Vimeo main download ID: ${this.mainDownloadId}`);

  const globalState = this.utils.getGlobalState();
  this.utils.setGlobalState({
    // Don't reset downloadCancelled flag here - let cancellation system manage it
    activeDownloads: globalState.activeDownloads + 1,
  });

  try {
    try { await ensureVimeoDnrRules(); } catch (_) {}

    const originalInfo = videoInfo;
    const selectedFormat = videoInfo?.selectedFormat || null;
    const hasDownloadData =
      videoInfo &&
      (Array.isArray(videoInfo.files) && videoInfo.files.length > 0 ||
        Array.isArray(videoInfo.download) && videoInfo.download.length > 0 ||
        videoInfo.config ||
        videoInfo.config_url ||
        videoInfo.embed_player_config_url ||
        videoInfo.hlsUrl ||
        videoInfo.dashUrl ||
        videoInfo.playlistUrl ||
        videoInfo.playlistJsonUrl ||
        (Array.isArray(videoInfo.progressiveUrls) && videoInfo.progressiveUrls.length > 0));

    if (!videoInfo || !hasDownloadData) {
      logDebug("🔍 Extracting video info for download...");
      this.utils.sendProgressToPopup(
        5,
        "Extracting Vimeo video information...",
        "",
        this.mainDownloadId
      );

      try {
        const extracted = await this.extractInfo(url);
        if (extracted) {
          videoInfo = { ...originalInfo, ...extracted };
        }
      } catch (error) {
        logDebug("⚠️ Vimeo extractInfo fallback failed:", error?.message || error);
      }

      if (!videoInfo) {
        throw new Error(
          "Could not extract video information for this Vimeo URL."
        );
      }
    }

    if (selectedFormat) {
      videoInfo = { ...videoInfo, selectedFormat };
    }

    logDebug("✅ Using video info for download:", videoInfo);
    logDebug("📋 Selected quality index:", selectedQualityIndex);

    if (
      selectedQualityIndex === null &&
      selectedFormat &&
      Array.isArray(videoInfo.files) &&
      videoInfo.files.length > 0
    ) {
      const matchedIndex = videoInfo.files.findIndex((file) => {
        const link = file?.link || file?.url || null;
        if (selectedFormat.url && link && selectedFormat.url === link) return true;
        if (selectedFormat.width && selectedFormat.height) {
          return Number(file?.width) === Number(selectedFormat.width) &&
            Number(file?.height) === Number(selectedFormat.height);
        }
        const formatId = selectedFormat.format_id || selectedFormat.quality || null;
        return formatId && (file?.quality === formatId || file?.rendition === formatId);
      });
      if (matchedIndex >= 0) {
        selectedQualityIndex = matchedIndex;
        logDebug("🎯 Matched selected format to quality index:", matchedIndex);
      }
    }

    const fileName = this.utils.sanitizeFileName(videoInfo.title) + ".mp4";

    const downloadApproaches = [];
    const playlistUrl =
      (selectedFormat?.url && isPlaylistJsonUrl(selectedFormat.url) ? selectedFormat.url : null) ||
      videoInfo.playlistUrl ||
      videoInfo.playlistJsonUrl ||
      (videoInfo.hlsUrl && isPlaylistJsonUrl(videoInfo.hlsUrl) ? videoInfo.hlsUrl : null) ||
      null;

    if (playlistUrl) {
      downloadApproaches.push(() =>
        this.downloadFromPlaylistJson(playlistUrl, videoInfo, selectedFormat)
      );
    }

    if (
      videoInfo.method === "third_party_embed" ||
      videoInfo.method === "third_party_embed_api_fallback" ||
      videoInfo.method === "third_party_embed_dom_parse"
    ) {
      downloadApproaches.push(() =>
        this.downloadFromThirdPartyEmbed(videoInfo)
      );
      downloadApproaches.push(() =>
        this.downloadFromConfig(videoInfo, selectedQualityIndex)
      );
      downloadApproaches.push(() =>
        this.downloadFromAPI(videoInfo, selectedQualityIndex)
      );
    } else if (
      videoInfo.method === "review" ||
      videoInfo.method === "ondemand" ||
      videoInfo.method === "config"
    ) {
      downloadApproaches.push(() =>
        this.downloadFromConfig(videoInfo, selectedQualityIndex)
      );
      downloadApproaches.push(() =>
        this.downloadFromAPI(videoInfo, selectedQualityIndex)
      );
    } else {
      downloadApproaches.push(() =>
        this.downloadFromAPI(videoInfo, selectedQualityIndex)
      );
      downloadApproaches.push(() =>
        this.downloadFromConfig(videoInfo, selectedQualityIndex)
      );
    }

    if (videoInfo.url && videoInfo.method === "video_element") {
      downloadApproaches.push(() => this.downloadFromVideoElement(videoInfo));
    }

    for (const approach of downloadApproaches) {
      const globalState = this.utils.getGlobalState();
      if (globalState.downloadCancelled) {
        logDebug("❌ Download cancelled - stopping fallback attempts");
        throw new Error("Download cancelled by user");
      }

      try {
        await approach();
        logDebug(
          "✅ Vimeo processing completed successfully, Chrome download will follow!"
        );
        
        // Send final 100% progress update for direct downloads 
        this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", this.mainDownloadId);
        
        // Send completion notification to properly update UI and decrement active downloads
        chrome.runtime.sendMessage({
          type: "DOWNLOAD_COMPLETE_NOTIFICATION",
          fileName: fileName,
        });
        
        return { success: true };
      } catch (error) {
        if (
          error.message === "Download cancelled by user" ||
          error.name === "AbortError"
        ) {
          logDebug("❌ Download cancelled - stopping fallback attempts");
          throw error;
        }
        console.warn("⚠️ Download approach failed, trying next:", error);
      }
    }

    throw new Error("All download approaches failed");
  } catch (error) {
    console.error("❌ Vimeo download failed:", error);
    this.utils.sendDownloadError(`Vimeo Download Failed: ${error.message}`);
    throw error;
  } finally {
    const globalState = this.utils.getGlobalState();
    if (globalState.activeDownloads > 0) {
      this.utils.setGlobalState({
        activeDownloads: globalState.activeDownloads - 1,
      });
    }
    if (globalState.downloadCancelled) {
      this.utils.setGlobalState({ downloadCancelled: false });
      logDebug("🔄 Reset downloadCancelled flag after completion");
    }
    // Don't close offscreen here - let the Chrome download completion handle it
    logDebug(
      `📊 Vimeo handler finished, activeDownloads: ${globalState.activeDownloads}, keeping offscreen open for Chrome download`
    );
  }
}

// Download from API response
export async function downloadFromAPI(videoInfo, selectedQualityIndex = null) {
  logDebug("📥 Attempting download from API data");

  // Prioritize files array with user-selected quality over download array
  if (videoInfo.files && videoInfo.files.length > 0) {
    let selectedFile = null;

    // Use selected quality if provided and valid
    if (
      selectedQualityIndex !== null &&
      selectedQualityIndex !== "" &&
      videoInfo.files[selectedQualityIndex] &&
      videoInfo.files[selectedQualityIndex].link
    ) {
      selectedFile = videoInfo.files[selectedQualityIndex];
      logDebug(
        `🎯 Using user-selected quality: ${
          selectedFile.rendition || "Unknown"
        } (${selectedFile.width}x${selectedFile.height})`
      );
    } else {
      // Find the best quality file as fallback
      selectedFile = videoInfo.files.reduce((best, file) => {
        return (file.width || 0) > (best.width || 0) ? file : best;
      });
      logDebug(
        `📊 Using best quality as fallback: ${
          selectedFile.rendition || "Unknown"
        } (${selectedFile.width}x${selectedFile.height})`
      );
    }

    if (selectedFile && selectedFile.link) {
      const fileName = this.utils.sanitizeFileName(videoInfo.title) + ".mp4";
      logDebug(`🔽 Downloading from files URL: ${selectedFile.link}`);
      await this.utils.downloadFile(selectedFile.link, fileName, this.mainDownloadId);
      return;
    }
  }

  // Fallback to download array if files array didn't work
  if (videoInfo.download && videoInfo.download.length > 0) {
    const downloadUrl = videoInfo.download[0].link;
    const fileName = this.utils.sanitizeFileName(videoInfo.title) + ".mp4";
    logDebug(`🔽 Fallback: Downloading from API URL: ${downloadUrl}`);
    await this.utils.downloadFile(downloadUrl, fileName, this.mainDownloadId);
    return;
  }

  throw new Error("No download URLs found in API response");
}

// Download from config URL
export async function downloadFromConfig(videoInfo, selectedQualityIndex = null) {
  logDebug("⚙️ Attempting download from config");

  let config = videoInfo.config;
  if (!config && videoInfo.config_url) {
    const configInfo = await this.extractVideoInfoFromConfig(
      videoInfo.config_url,
      {
        frameUrl:
          videoInfo.embedUrl ||
          videoInfo.embedSrc ||
          videoInfo.iframeSrc ||
          null,
        videoId: videoInfo.id || null,
      }
    );
    if (configInfo) {
      config = configInfo.config;
    }
  }

  if (config) {
    try {
      const needsRefresh =
        !config?.request?.files ||
        (!config.request.files?.hls && !config.request.files?.progressive);
      const refreshUrl =
        config?.request?.config_refresh_url ||
        config?.request?.config_refresh ||
        null;
      if (needsRefresh && typeof refreshUrl === "string" && refreshUrl.length > 0) {
        const frameUrl =
          videoInfo.embedUrl ||
          videoInfo.embedSrc ||
          videoInfo.iframeSrc ||
          null;
        const tabId = videoInfo?._tabId ?? null;
        let refreshed = null;
        if (tabId != null) {
          try {
            refreshed = await fetchJsonFromVimeoFrames({
              tabId,
              url: refreshUrl,
              frameUrl,
              videoId: videoInfo.id || null,
            });
          } catch (_) {}
        }
        if (!refreshed) {
          try {
            const resp = await fetch(refreshUrl, { credentials: "omit" });
            if (resp.ok) refreshed = await resp.json();
          } catch (_) {}
        }
        if (refreshed && typeof refreshed === "object") {
          const refreshedRequest =
            refreshed.request && typeof refreshed.request === "object"
              ? refreshed.request
              : refreshed;
          config.request = { ...(config.request || {}), ...(refreshedRequest || {}) };
        }
      }
    } catch (_) {}

    // Look for progressive download URLs
    const progressive = config.request?.files?.progressive;
    if (progressive && progressive.length > 0) {
      let selectedQuality = null;

      // Try to match the selected quality with progressive files
      if (
        selectedQualityIndex !== null &&
        selectedQualityIndex !== "" &&
        videoInfo.files &&
        videoInfo.files[selectedQualityIndex]
      ) {
        const selectedFile = videoInfo.files[selectedQualityIndex];
        // Find progressive file that matches the selected quality
        selectedQuality = progressive.find(
          (file) =>
            file.width === selectedFile.width &&
            file.height === selectedFile.height
        );

        if (selectedQuality) {
          logDebug(
            `🎯 Using user-selected progressive quality: ${selectedQuality.width}x${selectedQuality.height}`
          );
        }
      }

      // Fallback to best quality if no match found
      if (!selectedQuality) {
        selectedQuality = progressive.reduce((best, file) => {
          return (file.width || 0) > (best.width || 0) ? file : best;
        });
        logDebug(
          `📊 Using best progressive quality as fallback: ${selectedQuality.width}x${selectedQuality.height}`
        );
      }

      if (selectedQuality.url) {
        const fileName =
          this.utils.sanitizeFileName(videoInfo.title) + ".mp4";
        logDebug(
          `🔽 Downloading from config progressive: ${selectedQuality.url}`
        );
        await this.utils.downloadFile(selectedQuality.url, fileName, this.mainDownloadId);
        return;
      }
    }

    // Look for HLS streams
    const hls = config.request?.files?.hls;
    if (hls && hls.cdns) {
      let hlsUrl = Object.values(hls.cdns)[0]?.url;

      // Debug: Always log when we reach this point
      logDebug(
        `DEBUG: About to check FORCE_FMP4_FORMAT: ${this.TESTING_CONFIG?.FORCE_FMP4_FORMAT}`
      );

      // Testing feature: Force FMP4 format for testing
      if (this.TESTING_CONFIG.FORCE_FMP4_FORMAT) {
        logDebug(`TESTING: Original URL: ${hlsUrl}`);
        logDebug(
          `TESTING: FORCE_FMP4_FORMAT is ${this.TESTING_CONFIG.FORCE_FMP4_FORMAT}`
        );

        const originalUrl = hlsUrl;
        hlsUrl = hlsUrl.replace(/([&?])sf=ts/g, "$1sf=fmp4");

        if (originalUrl !== hlsUrl) {
          logDebug(`TESTING: Successfully replaced sf=ts with sf=fmp4`);
          logDebug(`TESTING: Modified URL: ${hlsUrl}`);
        } else {
          logDebug(`TESTING: No sf=ts found to replace in URL`);
          // Force add sf=fmp4 if sf=ts wasn't found
          if (hlsUrl.includes("?")) {
            hlsUrl += "&sf=fmp4";
          } else {
            hlsUrl += "?sf=fmp4";
          }
          logDebug(`TESTING: Added sf=fmp4 to URL: ${hlsUrl}`);
        }
      }

      if (hlsUrl) {
        const fileName =
          this.utils.sanitizeFileName(videoInfo.title) + ".mp4";
        logDebug(`🔽 Downloading from HLS: ${hlsUrl}`);

        if (isPlaylistJsonUrl(hlsUrl)) {
          await this.downloadFromPlaylistJson(hlsUrl, videoInfo, videoInfo?.selectedFormat || null);
          return;
        }

        const hasAudio = await hlsStreamContainsAudio({
          hlsUrl,
          parseM3U8: this.parseM3U8.bind(this),
          logDebug,
        });

        if (hasAudio) {
          try {
            await this.downloadHLSVideo(hlsUrl, fileName);
            return;
          } catch (error) {
            console.warn(`⚠️ Combined stream download failed: ${error.message}`);
          }
        }

        logDebug(`🔄 Using separate A/V download`);
        await this.downloadHLSVideoWithSeparateAudio(hlsUrl, fileName, hls, videoInfo);
        return;
      }
    }
  }

  throw new Error("No download URLs found in config");
}

// Download from video element URL
export async function downloadFromVideoElement(videoInfo) {
  logDebug("🎥 Attempting download from video element");

  if (videoInfo.url && videoInfo.method === "video_element") {
    const fileName = this.utils.sanitizeFileName(videoInfo.title) + ".mp4";
    logDebug(`🔽 Downloading from video element: ${videoInfo.url}`);
    await this.utils.downloadFile(videoInfo.url, fileName, this.mainDownloadId);
    return;
  }

  throw new Error("No video element URL available");
}

// Download from third-party embed
export async function downloadFromThirdPartyEmbed(videoInfo) {
  logDebug("🌐 Attempting download from third-party embed");

  if (videoInfo.config) {
    // Use config-based download with referer headers
    return this.downloadFromConfig(videoInfo);
  }

  throw new Error("No config available for third-party embed");
}

export async function downloadFromPlaylistJson(playlistUrl, videoInfo = {}, selectedFormat = null) {
  return downloadPlaylistJsonHelper({
    playlistUrl,
    videoInfo,
    selectedFormat,
    utils: this.utils,
    loomHandler: this.loomHandler,
    downloadHLSSegments: this.downloadHLSSegments,
    downloadId: this.mainDownloadId || this.utils.currentDownloadId,
  });
}

// Download HLS video with separate audio/video streams
