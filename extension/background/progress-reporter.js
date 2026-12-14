export function createProgressReporter({
  downloadTaskRegistry,
  contentMessenger,
  updateGlobalDownloadState,
}) {
  let currentDownloadProgress = {
    percentage: 0,
    status: "",
    speed: "",
    activeDownloads: [],
    queueInfo: { queued: 0, downloading: 0, cancelled: 0, total: 0, maxConcurrent: 0 }
  };

  const lastStorageSync = new Map(); // downloadId -> { t, p, s }

  function getQueueSnapshot() {
    try {
      return downloadTaskRegistry.getQueueSnapshot();
    } catch {
      return { queued: 0, downloading: 0, cancelled: 0, total: 0, maxConcurrent: 0 };
    }
  }

  function getCurrentProgress() {
    return currentDownloadProgress;
  }

  function setCurrentProgress(next) {
    currentDownloadProgress = next;
  }

  function sendProgressToPopup(percentage, status, speed = "", downloadId = null) {
    if (downloadId) {
      console.log(`📊 [Progress] ${downloadId}: ${percentage}% - ${status} (${speed})`);
      downloadTaskRegistry.updateProgress(downloadId, {
        percentage,
        status,
        speed,
      });

      try {
        const now = Date.now();
        const last = lastStorageSync.get(downloadId) || { t: 0, p: -1, s: '' };
        const timeOk = (now - last.t) >= 400;
        const progressOk = Math.abs((percentage || 0) - (last.p || 0)) >= 1;
        const statusOk = (status || '') !== (last.s || '');
        if (timeOk || progressOk || statusOk) {
          updateGlobalDownloadState(downloadId, {
            progress: percentage,
            status,
            speed,
            downloaded: 0,
            total: 0,
          });
          lastStorageSync.set(downloadId, { t: now, p: percentage, s: status });
        }
      } catch (_) {}
    } else {
      console.warn(`⚠️ [Progress] No downloadId provided: ${percentage}% - ${status}`);
    }

    const queueStatus = getQueueSnapshot();
    const activeProgresses = downloadTaskRegistry.getProgressSnapshot();
    const avgPercentage = activeProgresses.length > 0
      ? activeProgresses.reduce((sum, item) => sum + (item.percentage || 0), 0) / activeProgresses.length
      : (typeof percentage === 'number' ? percentage : 0);

    const aggregatedStatus = queueStatus.downloading > 1 && status
      ? `${status} (${queueStatus.downloading} active, ${queueStatus.queued} queued)`
      : status;

    currentDownloadProgress = {
      percentage: avgPercentage,
      status: aggregatedStatus,
      speed,
      activeDownloads: activeProgresses,
      queueInfo: queueStatus,
    };

    try {
      chrome.runtime
        .sendMessage({
          type: "DOWNLOAD_PROGRESS",
          percentage: avgPercentage,
          status: aggregatedStatus,
          speed,
          activeDownloads: activeProgresses,
          queueInfo: queueStatus,
        })
        .catch(() => {});
    } catch (_) {}

    if (downloadId) {
      const entry = downloadTaskRegistry.get(downloadId);
      if (entry) {
        contentMessenger.sendProgressToContentScripts({
          downloadId,
          filename: entry.videoInfo?.title || "Unknown Video",
          downloaded: 0,
          total: 0,
          progress: entry.progress?.percentage ?? percentage,
          status: entry.progress?.status ?? status
        });
      }
    }
  }

  function sendDownloadComplete(status = "Download completed!") {
    currentDownloadProgress = { percentage: 100, status, speed: "" };
    console.log(`🎉 [Background] Sending download completion: ${status}`);
    try {
      chrome.runtime
        .sendMessage({
          type: "DOWNLOAD_COMPLETE",
          status,
        })
        .catch(() => {});
    } catch (_) {}
  }

  function sendDownloadError(error) {
    currentDownloadProgress = {
      percentage: 0,
      status: `Error: ${error}`,
      speed: "",
    };
    try {
      chrome.runtime
        .sendMessage({
          type: "DOWNLOAD_ERROR",
          error,
        })
        .catch(() => {});
    } catch (_) {}
  }

  function sendDownloadCancelled(message = "Download cancelled by user") {
    currentDownloadProgress = {
      percentage: 0,
      status: "Download cancelled",
      speed: "",
    };
    try {
      chrome.runtime
        .sendMessage({
          type: "DOWNLOAD_CANCELLED",
          message,
        })
        .catch(() => {});
    } catch (_) {}
  }

  return {
    getCurrentProgress,
    setCurrentProgress,
    sendProgressToPopup,
    sendDownloadComplete,
    sendDownloadError,
    sendDownloadCancelled,
  };
}
