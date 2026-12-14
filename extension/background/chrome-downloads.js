export function createChromeDownloadManager({
  getDownloadSaveAs,
  downloadTaskRegistry,
  sendProgressToPopup,
  sendDownloadError,
}) {
  const pendingChromeDownloads = new Map();

  function registerChromeDownloadPromise(chromeDownloadId, downloadId, abortSignal) {
    return new Promise((resolve, reject) => {
      if (!chromeDownloadId) {
        reject(new Error("Invalid chrome download id"));
        return;
      }

      const entry = {
        downloadId,
        abortSignal: null,
        abortListener: null,
      };

      const cleanup = () => {
        if (entry.abortSignal && entry.abortListener) {
          try {
            entry.abortSignal.removeEventListener("abort", entry.abortListener);
          } catch (_) {}
        }
        pendingChromeDownloads.delete(chromeDownloadId);
      };

      entry.resolve = (value) => {
        cleanup();
        resolve(value);
      };

      entry.reject = (error) => {
        cleanup();
        reject(error);
      };

      pendingChromeDownloads.set(chromeDownloadId, entry);

      if (abortSignal && typeof abortSignal.addEventListener === "function") {
        entry.abortSignal = abortSignal;
        entry.abortListener = () => {
          try {
            chrome.downloads.cancel(chromeDownloadId, () => {});
          } catch (_) {}
          entry.reject(new Error("cancelled by user"));
        };
        try {
          abortSignal.addEventListener("abort", entry.abortListener, { once: true });
        } catch (_) {}
        if (abortSignal.aborted) {
          entry.abortListener();
        }
      }
    });
  }

  function resolvePendingChromeDownload(chromeDownloadId, value) {
    const pending = pendingChromeDownloads.get(chromeDownloadId);
    if (pending) {
      pending.resolve(value);
    }
  }

  function rejectPendingChromeDownload(chromeDownloadId, error) {
    const pending = pendingChromeDownloads.get(chromeDownloadId);
    if (pending) {
      pending.reject(error instanceof Error ? error : new Error(error || "Download failed"));
    }
  }

  async function downloadFile(url, fileName, downloadId = null, abortSignal = null) {
    console.log(`🔽 Starting direct download from: ${url}`);

    sendProgressToPopup(0, "Starting download...", "", downloadId);

    try {
      const saveAs = await getDownloadSaveAs();
      if (!abortSignal && downloadId) {
        abortSignal = downloadTaskRegistry.get(downloadId)?.abortController?.signal || null;
      }

      try {
        sendProgressToPopup(25, "Initiating file download...", "", downloadId);

        const chromeDownloadId = await new Promise((resolve, reject) => {
          chrome.downloads.download(
            { url, filename: fileName, saveAs },
            (id) => {
              if (chrome.runtime.lastError || !id) {
                reject(new Error(chrome.runtime.lastError?.message || "Download failed to start."));
              } else {
                resolve(id);
              }
            }
          );
        });

        if (downloadId) {
          downloadTaskRegistry.attachChromeDownload(downloadId, chromeDownloadId);
        }

        console.log(`✅ Direct download initiated for: ${fileName} (ID: ${chromeDownloadId})`);

        await registerChromeDownloadPromise(chromeDownloadId, downloadId, abortSignal);
        return { success: true, title: fileName };
      } catch (directDownloadError) {
        if (directDownloadError?.message === "cancelled by user") {
          throw directDownloadError;
        }
        console.warn("⚠️ Direct download failed, trying blob approach:", directDownloadError);
      }

      sendProgressToPopup(0, "Fetching video file...", "", downloadId);
      const response = await fetch(url, { signal: abortSignal || undefined });
      if (!response.ok) {
        throw new Error(`Download failed: ${response.status} ${response.statusText}`);
      }

      sendProgressToPopup(25, "Reading video data...", "", downloadId);
      const blob = await response.blob();
      const blobSize = blob.size;
      sendProgressToPopup(
        50,
        `Processing ${(blobSize / 1024 / 1024).toFixed(1)} MB file...`,
        "",
        downloadId
      );
      sendProgressToPopup(75, "Converting file for download...", "", downloadId);

      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = (error) => reject(new Error("Failed to read blob: " + error));
        reader.readAsDataURL(blob);
      });

      sendProgressToPopup(90, "Initiating download...", "", downloadId);
      const chromeDownloadId2 = await new Promise((resolve, reject) => {
        chrome.downloads.download({ url: dataUrl, filename: fileName, saveAs }, (id) => {
          if (chrome.runtime.lastError || !id) {
            reject(new Error(chrome.runtime.lastError?.message || "Failed to start download"));
          } else {
            resolve(id);
          }
        });
      });

      if (downloadId) {
        downloadTaskRegistry.attachChromeDownload(downloadId, chromeDownloadId2);
      }

      await registerChromeDownloadPromise(chromeDownloadId2, downloadId, abortSignal);
      return { success: true, title: fileName };
    } catch (error) {
      console.error("❌ Download failed:", error);
      sendDownloadError(`Download failed: ${error.message}`);
      throw error;
    }
  }

  return {
    downloadFile,
    registerChromeDownloadPromise,
    resolvePendingChromeDownload,
    rejectPendingChromeDownload,
  };
}
