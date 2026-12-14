export function createFireAndForgetHandler({
  telemetryBuffer,
  isDebugEnabled,
  offscreenManager,
  getDownloadSaveAs,
  sendDownloadComplete,
  sendDownloadError,
}) {
  return function handleFireAndForgetMessages(request, sender, sendResponse) {
    switch (request.type) {
      case "TELEMETRY_LOG":
        try {
          telemetryBuffer?.add?.({
            ts: request.ts || Date.now(),
            evt: request.evt || "telemetry.unknown",
            source: request.source || "unknown",
            ctx: request.ctx || null,
            data: request.data || {},
          });
        } catch (_) {}
        break;
      case "LOG_MIRROR":
        try {
          telemetryBuffer?.add?.({
            ts: request.ts || Date.now(),
            evt: "log.mirror",
            source: "log-mirror",
            data: {
              level: request.level,
              prefix: request.prefix,
              args: request.args,
              pageUrl: request.pageUrl,
            },
          });
        } catch (_) {}
        break;
      case "MERGE_COMPLETE":
        console.log(`✅ Merge complete for request: ${request.requestId}, cleaning up...`);
        sendDownloadComplete("Processing complete!");
        break;
      case "FASTSTREAM_OFFSCREEN_READY":
        offscreenManager.setCreated(true);
        console.log("✅ Offscreen (FastStream) document is ready.");
        break;
      case "OFFSCREEN_DOCUMENT_READY":
        console.log("✅ Offscreen document is ready.");
        break;
      case "OFFSCREEN_ERROR":
        console.log("❌ Offscreen document error received.");
        break;
      case "DEBUG_MESSAGE":
        if (isDebugEnabled()) {
          try {
            const msg = String(request.message || "");
            const isImportant =
              msg.includes("❌") ||
              (msg.includes("✅") && /completed/i.test(msg)) ||
              /failed|error|exception|mux|muxing|fmp4|dash a\/v|split a\/v/i.test(msg) ||
              request.level === "error";
            if (isImportant) console.log(`🔍 OFFSCREEN: ${msg}`);
            try {
              chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
                const t = tabs && tabs[0];
                if (!t?.id) return;
                chrome.tabs.sendMessage(t.id, { type: "SERP_VIDEO_DEBUG_MESSAGE", message: msg }, () => {
                  void chrome.runtime.lastError;
                });
              });
            } catch {}
          } catch {}
        }
        break;
      case "DOWNLOAD_PROCESSED_FILE":
        console.log(
          `📥 Processing download request: ${request.fileName} (${(
            request.size /
            1024 /
            1024
          ).toFixed(2)} MB)`
        );
        try {
          getDownloadSaveAs()
            .then((saveAs) => {
              chrome.downloads.download(
                {
                  url: request.blobUrl,
                  filename: request.fileName,
                  saveAs,
                },
                (downloadId) => {
                  if (chrome.runtime.lastError) {
                    console.error("❌ Download error:", chrome.runtime.lastError);
                    sendDownloadError("Failed to save the final file.");
                  } else {
                    console.log(`✅ Download started with ID: ${downloadId}`);
                    sendDownloadComplete("Download completed!");
                    setTimeout(() => {
                      try {
                        URL.revokeObjectURL(request.blobUrl);
                        console.log(`🧹 Revoked blob URL for download: ${downloadId}`);
                      } catch (error) {
                        console.log(`⚠️ Could not revoke blob URL: ${downloadId}`);
                      }
                    }, 10000);
                  }
                }
              );
            })
            .catch((error) => {
              console.error("❌ Error resolving download preferences:", error);
            });
        } catch (error) {
          console.error("❌ Error initiating download:", error);
        }
        break;
      case "videoDetected":
        console.log("🎥 Video detected:", request.videoInfo);
        chrome.storage.local.set({
          detectedVideo: {
            ...request.videoInfo,
            timestamp: Date.now(),
          },
        });
        break;
      case "SAVE_RAW_SEGMENTS_FASTSTREAM":
        // Offscreen document also receives this message and performs the save.
        break;
      case "PONG":
        console.log(`✅ Received PONG with testId: ${request.testId}`);
        break;
      case "DOWNLOAD_COMPLETE":
        console.log("✅ Download completion notification received:", request.fileName || "unknown");
        if (request.blobUrl && request.fileName) {
          console.log(
            `📥 Processing download request: ${request.fileName} (${(
              (request.size || 0) /
              1024 /
              1024
            ).toFixed(2)} MB)`
          );
          try {
            getDownloadSaveAs()
              .then((saveAs) => {
                chrome.downloads.download(
                  {
                    url: request.blobUrl,
                    filename: request.fileName,
                    saveAs,
                  },
                  (downloadId) => {
                    if (chrome.runtime.lastError) {
                      console.error("❌ Download error:", chrome.runtime.lastError);
                      sendDownloadError("Failed to save the final file.");
                    } else {
                      console.log(`✅ Download started with ID: ${downloadId}`);
                      setTimeout(() => {
                        try {
                          URL.revokeObjectURL(request.blobUrl);
                          console.log(`🧹 Revoked blob URL for download: ${downloadId}`);
                        } catch (error) {
                          console.log(`⚠️ Could not revoke blob URL: ${downloadId}`);
                        }
                      }, 10000);
                    }
                  }
                );
              })
              .catch((error) => {
                console.error("❌ Error resolving download preferences:", error);
              });
          } catch (error) {
            console.error("❌ Error initiating download:", error);
          }
        } else {
          sendDownloadComplete(`Download completed: ${request.fileName || "unknown"}`);
        }
        break;
      case "DOWNLOAD_BLOB_URL": {
        const normalizeMediaDownloadFileName = (name, mimeType = '') => {
          const safeName = String(name || 'video.mp4').replace(/[\/:*?"<>|]+/g, '_').trim() || 'video.mp4';
          const ext = mimeType.includes('webm') ? 'webm' : 'mp4';
          if (mimeType.includes('video/') || mimeType.includes('audio/')) {
            if (/\.(mp4|m4a|webm|mkv|mov)$/i.test(safeName)) return safeName;
            if (/\.txt$/i.test(safeName)) return safeName.replace(/\.txt$/i, `.${ext}`);
            return `${safeName}.${ext}`;
          }
          return safeName;
        };
        const fileName = normalizeMediaDownloadFileName(request.fileName || 'video.mp4', request.mimeType || '');
        const blobUrl = request.blobUrl || request.url;
        console.log('[YT-FILENAME-FIX-20260523] DOWNLOAD_BLOB_URL request', {
          requestedFileName: request.fileName,
          normalizedFileName: fileName,
          mimeType: request.mimeType || '',
          urlScheme: typeof blobUrl === 'string' ? blobUrl.split(':')[0] : 'unknown'
        });
        if (!blobUrl) {
          sendDownloadError('Missing blob URL for download');
          sendResponse?.({ success: false, error: 'Missing blob URL for download' });
          break;
        }
        chrome.downloads.download({ url: blobUrl, filename: fileName, saveAs: true, conflictAction: 'uniquify' }, (chromeDownloadId) => {
          const err = chrome.runtime?.lastError;
          if (err) {
            console.error(' Blob URL download failed:', err.message || err);
            sendDownloadError(`Download failed: ${err.message || err}`);
            sendResponse?.({ success: false, error: err.message || String(err) });
            return;
          }
          console.log('[YT-FILENAME-FIX-20260523] Blob URL download started:', { fileName, chromeDownloadId });
          sendDownloadComplete(`Download completed: ${request.notificationName || fileName}`);
          sendResponse?.({ success: true, chromeDownloadId });
        });
        break;
      }
      case "DOWNLOAD_COMPLETE_NOTIFICATION":
        console.log("✅ Download completion notification received:", request.fileName);
        sendDownloadComplete(`Download completed: ${request.fileName}`);
        break;
      case "MERGE_SEPARATE_AV_RESPONSE":
        console.log("✅ DASH stream merge completed:", request.requestId);
        sendDownloadComplete("Download completed!");
        break;
      case "MERGE_SEGMENTS_RESPONSE":
        console.log("✅ HLS segments merge completed:", request.requestId);
        sendDownloadComplete("Download completed!");
        break;
      default:
        if (request.action) {
          console.warn("❓ Unknown action received:", request.action);
          if (sendResponse) {
            sendResponse({
              success: false,
              error: `Unknown action: ${request.action}`,
            });
          }
        } else {
          console.warn("⚠️ Unhandled message:", request);
          if (sendResponse) {
            sendResponse({
              success: false,
              error: "Unhandled message type",
            });
          }
        }
    }
  };
}
