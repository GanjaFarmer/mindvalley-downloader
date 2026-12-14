export function registerDownloadListeners({
  downloadTaskRegistry,
  sendProgressToPopup,
  resolvePendingChromeDownload,
  rejectPendingChromeDownload,
  offscreenManager,
}) {
  chrome.downloads.onChanged.addListener((downloadDelta) => {
    const chromeDownloadId = downloadDelta.id;
    const downloadId = downloadTaskRegistry.getDownloadIdForChromeId(chromeDownloadId);

    if (downloadId) {
      chrome.downloads.search({ id: chromeDownloadId }, (downloads) => {
        if (!downloads || downloads.length === 0) {
          return;
        }

        const info = downloads[0];
        const totalBytes = info.totalBytes || 0;
        const received = info.bytesReceived || 0;
        const percentage = totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : 0;
        let statusMessage = "Downloading...";

        if (totalBytes > 0 && info.state === "in_progress") {
          const mbReceived = (received / 1024 / 1024).toFixed(1);
          const mbTotal = (totalBytes / 1024 / 1024).toFixed(1);
          statusMessage = `Downloading... ${mbReceived}/${mbTotal} MB`;
        }

        if (info.state === "in_progress") {
          sendProgressToPopup(percentage, statusMessage, "", downloadId);
        } else if (info.state === "complete") {
          sendProgressToPopup(100, "Completed", "", downloadId);
          resolvePendingChromeDownload(chromeDownloadId, true);
          downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
        } else if (info.state === "interrupted") {
          const message = info.error ? `Download interrupted: ${info.error}` : "Download interrupted";
          sendProgressToPopup(percentage, message, "", downloadId);
          rejectPendingChromeDownload(chromeDownloadId, new Error(message));
          downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
        }
      });
    }

    const hasActiveWork =
      downloadTaskRegistry.getActiveCount() > 0 ||
      downloadTaskRegistry.getTrackedChromeDownloadIds().length > 0;
    if (!hasActiveWork) {
      offscreenManager.scheduleIdleClose();
    }
  });

  chrome.runtime.onSuspend.addListener(() => {
    console.log("🧹 Extension suspending, cleaning up offscreen document...");
    offscreenManager.closeOffscreenDocument().catch(console.error);
  });
}
