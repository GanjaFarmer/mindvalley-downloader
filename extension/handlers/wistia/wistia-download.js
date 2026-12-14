import { logDebug } from '../../log.js';

/**
 * Download with progress tracking similar to other handlers
 */
export async function downloadWithProgressTracking(url, fileName, downloadId) {
  return new Promise((resolve, reject) => {
    // Respect immediate cancellation before starting any browser download
    try {
      if (this.utils.getGlobalState().downloadCancelled) {
        return reject(new Error("Download cancelled by user"));
      }
    } catch {}

    // Start Chrome download with save dialog (cache-busted URL)
    const bustUrl = url + (url.includes('?') ? '&' : '?') + 'cb=' + Date.now();
    Promise.resolve(this.utils.getDownloadSaveAs?.())
      .then((value) => {
        const saveAs = typeof value === 'boolean' ? value : true;
        chrome.downloads.download({
          url: bustUrl,
          filename: fileName,
          saveAs
        }, (chromeDownloadId) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }

          logDebug(`📥 Wistia Chrome download started with ID: ${chromeDownloadId}`);
          try { this.utils.addActiveDownloadId?.(chromeDownloadId); } catch {}
          // Don't jump progress; let it start from 0 and increase monotonically

          // Track progress using the Chrome download
          let lastPercentage = 0;
          const progressInterval = setInterval(() => {
            // Check for cancellation
            if (this.utils.getGlobalState().downloadCancelled) {
              clearInterval(progressInterval);
              logDebug("🚫 Cancelling Chrome download due to user cancellation");
              chrome.downloads.cancel(chromeDownloadId, () => {
                try { this.utils.deleteActiveDownloadId?.(chromeDownloadId); } catch {}
                reject(new Error("Download cancelled by user"));
              });
              return;
            }
            
            chrome.downloads.search({ id: chromeDownloadId }, (downloads) => {
              if (downloads.length > 0) {
                const download = downloads[0];
                const percentage = download.totalBytes > 0 
                  ? Math.round((download.bytesReceived / download.totalBytes) * 100)
                  : 0;
                const clamped = Math.max(percentage, lastPercentage);
                lastPercentage = clamped;

                let status = "Downloading...";
                if (download.totalBytes > 0) {
                  const mbReceived = (download.bytesReceived / 1024 / 1024).toFixed(1);
                  const mbTotal = (download.totalBytes / 1024 / 1024).toFixed(1);
                  status = `Downloading... ${mbReceived}/${mbTotal} MB`;
                }

                // Update progress using the queue download ID
                this.utils.sendProgressToPopup(clamped, status, "", downloadId);

                if (download.state === "complete") {
                  clearInterval(progressInterval);
                  try { this.utils.deleteActiveDownloadId?.(chromeDownloadId); } catch {}
                  logDebug(`✅ Wistia download completed: ${fileName}`);
                  
                  // Send final 100% progress 
                  this.utils.sendProgressToPopup(100, "Download completed!", "", downloadId);
                  
                  // Send completion notification
                  chrome.runtime.sendMessage({
                    type: "DOWNLOAD_COMPLETE_NOTIFICATION",
                    fileName: fileName,
                  });
                  
                  resolve();
                  
                } else if (download.state === "interrupted") {
                  clearInterval(progressInterval);
                  try { this.utils.deleteActiveDownloadId?.(chromeDownloadId); } catch {}
                  logDebug(`❌ Wistia download interrupted: ${fileName}`);
                  reject(new Error(`Download interrupted: ${download.error || "Unknown error"}`));
                }
              }
            });
          }, 1000); // Check every second
        });
      })
      .catch((error) => reject(error));
  });
}

/**
 * Progressive fetch to Blob, then Save As at the end (avoids early Save As dialog)
 */
export async function downloadProgressiveViaFetch(url, fileName, downloadId) {
  try {
    // Ensure https and probe length
    url = this.enforceHttps(url);
    let total = 0;
    try {
      const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
      if (head.ok) total = parseInt(head.headers.get('content-length') || '0');
    } catch {}

    const CHUNK = 8 * 1024 * 1024; // 8MB
    let start = 0;
    const parts = [];
    while (total === 0 || start < total) {
      // Check for cancellation before issuing next request
      if (this.utils.getGlobalState().downloadCancelled) {
        throw new Error('cancelled by user');
      }
      const end = total ? Math.min(start + CHUNK - 1, total - 1) : start + CHUNK - 1;
      const resp = await fetch(url, total ? { headers: { Range: `bytes=${start}-${end}` }, cache: 'no-store' } : { cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const buf = new Uint8Array(await resp.arrayBuffer());
      parts.push(buf);
      start = end + 1;
      const downloaded = total ? Math.min(start, total) : start;
      const pct = total ? Math.round((downloaded / total) * 95) : 50;
      this.utils.sendProgressToPopup(Math.min(pct, 95), `Downloading ${((downloaded/1024/1024)|0)}MB...`, '', downloadId);
      if (total === 0 && buf.byteLength < CHUNK) break;
    }

    // Build blob and trigger Save As at the end
    const mime = fileName.endsWith('.mp4') ? 'video/mp4' : 'application/octet-stream';
    const blob = new Blob(parts, { type: mime });
    const blobUrl = URL.createObjectURL(blob);
    this.utils.sendProgressToPopup(98, 'Saving file...', '', downloadId);
    const saveAs = (await this.utils.getDownloadSaveAs?.()) ?? true;
    await new Promise((resolve) => {
      chrome.downloads.download({ url: blobUrl, filename: fileName, saveAs }, () => {
        setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch {} }, 10000);
        resolve();
      });
    });
    this.utils.sendProgressToPopup(100, 'Download started in browser', '', downloadId);
  } catch (e) {
    // Re-throw to allow fallback
    throw e;
  }
}

export async function downloadVideo(url, videoInfo = null, selectedQualityIndex = null) {
  logDebug(`🎬 Starting WISTIA download for: ${url}`);

  const globalState = this.utils.getGlobalState();
  this.utils.setGlobalState({
    // Don't reset downloadCancelled flag here - let cancellation system manage it
    activeDownloads: globalState.activeDownloads + 1,
  });

  try {
    if (!videoInfo) {
      logDebug("🔍 Extracting video info for download...");
      // Route early extraction progress to the queued download once ID is available
      const earlyId = this.utils.currentDownloadId || null;
      this.utils.sendProgressToPopup(
        5,
        "Extracting Wistia video information...",
        "",
        earlyId
      );

      const activeTabUrl = await this.getActiveTabUrl();
      videoInfo = await this.extractInfo(url, { referer: activeTabUrl, pageUrl: activeTabUrl });
      if (!videoInfo) {
        throw new Error(
          "Could not extract video information for this Wistia URL."
        );
      }
      
      // Check for cancellation after video info extraction
      if (this.utils.getGlobalState().downloadCancelled) {
        throw new Error("Download cancelled by user");
      }
    }

    logDebug("✅ Using video info for download:", videoInfo);
    logDebug("📋 Selected quality index:", selectedQualityIndex);

    if (
      videoInfo.contentType === "playlist" ||
      videoInfo.contentType === "channel"
    ) {
      throw new Error(
        `Cannot directly download ${videoInfo.contentType}. Please select a specific video from the ${videoInfo.contentType}.`
      );
    }

    if (!videoInfo.files || videoInfo.files.length === 0) {
      const explicitFormat = videoInfo?.selectedFormat || null;
      if (explicitFormat?.url) {
        videoInfo = {
          ...videoInfo,
          files: [
            {
              url: explicitFormat.url,
              ext: explicitFormat.ext || "mp4",
              width: explicitFormat.width || null,
              height: explicitFormat.height || null,
              quality: explicitFormat.format_id || explicitFormat.quality || null,
              isOriginal: false,
            },
          ],
        };
      } else {
        const fallbackId = videoInfo.id || videoInfo.videoId || videoInfo.mediaId;
        const fallbackReferer =
          videoInfo.pageUrl ||
          videoInfo.url ||
          (await this.getActiveTabUrl()) ||
          null;
        const refreshed = await this.extractInfo(
          fallbackId ? `https://wistia.com/medias/${fallbackId}` : url,
          { referer: fallbackReferer, pageUrl: fallbackReferer }
        );
        if (refreshed?.files?.length) {
          videoInfo = {
            ...refreshed,
            ...videoInfo,
            files: refreshed.files,
          };
        }
      }
    }

    if (!videoInfo.files || videoInfo.files.length === 0) {
      throw new Error("No downloadable formats found for this video");
    }

    let selectedFile = null;
    const explicitFormat = videoInfo?.selectedFormat || null;

    if (explicitFormat?.url && Array.isArray(videoInfo.files)) {
      selectedFile = videoInfo.files.find((file) => file.url === explicitFormat.url) || null;
    }

    if (!selectedFile && explicitFormat?.url) {
      selectedFile = {
        url: explicitFormat.url,
        ext: explicitFormat.ext || 'mp4',
        width: explicitFormat.width || null,
        height: explicitFormat.height || null,
        quality: explicitFormat.format_id || explicitFormat.quality || null,
        isOriginal: false,
      };
    }

    if (
      !selectedFile &&
      selectedQualityIndex !== null &&
      selectedQualityIndex !== "" &&
      videoInfo.files[selectedQualityIndex]
    ) {
      selectedFile = videoInfo.files[selectedQualityIndex];
      logDebug(
        `🎯 Using user-selected quality: ${selectedFile.quality} (${selectedFile.ext})`
      );
    } else if (!selectedFile) {
      selectedFile = videoInfo.files.reduce((best, file) => {
        if (file.isOriginal && !best.isOriginal) return file;
        if (!file.isOriginal && best.isOriginal) return best;
        return (file.height || 0) > (best.height || 0) ? file : best;
      });
      logDebug(
        `📊 Using best quality as fallback: ${selectedFile.quality} (${selectedFile.ext})`
      );
    }

    if (!selectedFile || !selectedFile.url) {
      throw new Error("Selected video format is not available for download");
    }

    // Use the download ID provided by the queue system for all progress updates
    const downloadId = this.utils.currentDownloadId;
    if (!downloadId) {
      throw new Error('No download ID available - queue system error');
    }

    const wistiaId = videoInfo.id || videoInfo.videoId || videoInfo.mediaId;
    let resolvedTitle = videoInfo.title || (wistiaId ? `Wistia Video ${wistiaId}` : 'Wistia Video');
    const looksGeneric =
      !resolvedTitle ||
      /^video from /i.test(resolvedTitle) ||
      /^wistia\b/i.test(resolvedTitle);

    if (wistiaId && looksGeneric) {
      try {
        const metaJson = await this.fetchEmbedConfig(
          wistiaId,
          'medias',
          videoInfo.pageUrl || (await this.getActiveTabUrl())
        );
        const actualTitle = metaJson?.media?.name || metaJson?.name;
        if (actualTitle && typeof actualTitle === 'string') {
          resolvedTitle = actualTitle;
          videoInfo.title = actualTitle;
        }
      } catch (metaError) {
        console.warn('⚠️ Unable to refresh Wistia metadata for title correction:', metaError);
      }
    }

    if (resolvedTitle && resolvedTitle.trim()) {
      logDebug(`🎯 Wistia resolved title for download ${downloadId}: ${resolvedTitle}`);
      try {
        await this.utils.updateDownloadTitle(downloadId, resolvedTitle.trim());
      } catch (titleError) {
        console.warn('⚠️ Failed to push Wistia title update to download manager:', titleError);
      }
    }

    const sanitizedTitle = this.utils.sanitizeFileName(
      resolvedTitle && resolvedTitle.trim().length > 0
        ? resolvedTitle
        : wistiaId
        ? `wistia_${wistiaId}`
        : 'wistia_video'
    );
    const extension = (selectedFile.ext || 'mp4').replace(/^\.+/, '');
    const fileName = `${sanitizedTitle}.${extension}`;
    logDebug(`📁 Generated filename: ${fileName}`);

    this.utils.sendProgressToPopup(0, "Starting Wistia video download...", "", downloadId);
    
    // Check for cancellation before starting download
    if (this.utils.getGlobalState().downloadCancelled) {
      throw new Error("Download cancelled by user");
    }

    logDebug(`🔽 Downloading Wistia file: ${selectedFile.url}`);
    
    logDebug(`📋 Using download ID from queue: ${downloadId}`);
    
    // Start progress tracking for this download ID
    this.utils.sendProgressToPopup(0, "Starting Wistia download...", "", downloadId);
    
    // Prefer Chrome-managed download first to avoid large in-memory blobs.
    // This streams directly to disk and keeps RAM usage low.
    try {
      await this.downloadWithProgressTracking(selectedFile.url, fileName, downloadId);
    } catch (e) {
      const msg = (e && (e.message || String(e))) || '';
      // Treat various cancel signals as user cancellation; do not fallback
      const cancelled = /cancelled by user|user_canceled|user canceled|user-canceled/i.test(msg);
      if (cancelled) throw e;
      console.warn('[Wistia] Chrome download failed, falling back to safe downloadFile():', msg);
      // Use background downloadFile utility which handles data URL fallback without createObjectURL
      await this.utils.downloadFile(selectedFile.url, fileName, downloadId);
    }

    logDebug("✅ Wistia download initiated successfully!");
    
    // Don't send immediate completion - let Chrome download progress tracking handle it
    // The downloadFile() function will track real progress and handle completion
  } catch (error) {
    console.error("❌ Wistia download failed:", error);
    const msg = (error && error.message) || '';
    if (msg.includes('cancelled by user')) {
      this.utils.sendDownloadCancelled('Wistia download cancelled');
    } else {
      this.utils.sendDownloadError(`Wistia Download Failed: ${msg}`);
    }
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
    logDebug(`📊 Wistia handler finished, activeDownloads: ${globalState.activeDownloads}, keeping offscreen open for Chrome download`);
  }
}
