export function createDownloadQueue({
  downloadTaskRegistry,
  contentMessenger,
  sendProgressToPopup,
  updateGlobalDownloadState,
  removeFromGlobalDownloadState,
  rejectPendingChromeDownload,
  maxConcurrentDownloads = 1,
  trialReservationTracker = null,
}) {
  function generateDownloadId() {
    return downloadTaskRegistry.generateId();
  }

  function queueDownload(videoInfo, handler, handlerMethod = 'downloadVideo', downloadIdAwareUtils = null, downloadId = null, reservation = null) {
    const entry = downloadTaskRegistry.registerDownload({
      id: downloadId,
      videoInfo,
      handler,
      handlerMethod,
      utils: downloadIdAwareUtils,
      reservation,
    });

    console.log(`📋 Queued download: "${videoInfo.title}" (ID: ${entry.id})`);

    sendProgressToPopup(0, `Queued: ${videoInfo.title}`, "", entry.id);

    processDownloadQueue();

    return entry.id;
  }

  function processDownloadQueue() {
    const activeCount = downloadTaskRegistry.getActiveCount();
    const queuedItems = downloadTaskRegistry.getQueuedEntries();

    console.log(`📊 Queue status: ${activeCount} active, ${queuedItems.length} queued (max: ${maxConcurrentDownloads})`);

    if (activeCount >= maxConcurrentDownloads) {
      console.log("⏸️ Max concurrent downloads reached, waiting for slots to open");
      return;
    }

    const slotsAvailable = Math.max(0, maxConcurrentDownloads - activeCount);
    const itemsToStart = queuedItems.slice(0, slotsAvailable);

    for (const item of itemsToStart) {
      startQueuedDownload(item);
    }
  }

  async function startQueuedDownload(entry) {
    if (!entry) return;

    const { id, videoInfo, handler, handlerMethod, utils } = entry;

    console.log(`🚀 Starting download: "${videoInfo.title}" (ID: ${id})`);

    const abortController = new AbortController();
    const activeEntry = downloadTaskRegistry.markActive(id, { abortController });

    sendProgressToPopup(0, `Starting: ${videoInfo.title}`, "", id);

    const downloadPromise = (async () => {
      const originalUtils = handler.utils;

      try {
        if (utils) {
          console.log(`🔧 Restoring downloadIdAwareUtils for handler (ID: ${id})`);
          handler.utils = utils;
        } else {
          console.warn(`⚠️ No stored utils found for download ${id}, using original utils`);
        }

        await handler[handlerMethod](videoInfo, abortController.signal);
        console.log(`✅ Download completed: "${videoInfo.title}" (ID: ${id})`);
        return { success: true, id, title: videoInfo.title };
      } catch (error) {
        console.error(`❌ Download failed: "${videoInfo.title}" (ID: ${id}):`, error);
        return { success: false, id, title: videoInfo.title, error: error.message };
      } finally {
        handler.utils = originalUtils;
        console.log(`🔄 Restored original utils for handler after completion (ID: ${id})`);
      }
    })();

    if (activeEntry) {
      activeEntry.promise = downloadPromise;
    }

    downloadPromise
      .then((result) => {
        handleDownloadCompletion(id, result);
      })
      .catch((error) => {
        console.error(`❌ Unhandled error in download ${id}:`, error);
        handleDownloadCompletion(id, {
          success: false,
          id,
          title: videoInfo.title,
          error: error?.message || String(error),
        });
      });
  }

  function handleDownloadCompletion(downloadId, result) {
    const entry = downloadTaskRegistry.get(downloadId);
    const title = result.title || entry?.videoInfo?.title || 'Unknown download';

    console.log(`🧹 Cleaning up download: "${title}" (ID: ${downloadId})`);

    const wasCancelled = !!entry?.cancelled || entry?.status === 'cancelled';

    const LINGER_MS = 2000;

    if (result.success) {
      downloadTaskRegistry.markCompleted(downloadId);
      void trialReservationTracker?.settle(downloadId, 'succeeded');
      try {
        updateGlobalDownloadState(downloadId, { progress: 100, status: `Completed: ${title}`, isCompleted: true, lingerMs: LINGER_MS });
      } catch (_) {}
      sendProgressToPopup(100, `Completed: ${title}`, "", downloadId);
    } else if (wasCancelled || (result.error && result.error.includes && result.error.includes('cancelled'))) {
      console.log(`🚫 Download was cancelled (${downloadId}), suppressing failure toast`);
      downloadTaskRegistry.markCancelled(downloadId, result.error || 'cancelled');
      void trialReservationTracker?.settle(downloadId, 'cancelled');
      sendProgressToPopup(0, `Cancelled: ${title}`, "", downloadId);
    } else {
      downloadTaskRegistry.markFailed(downloadId, result.error || 'Unknown error');
      void trialReservationTracker?.settle(downloadId, 'failed');
      sendProgressToPopup(0, `Failed: ${title}`, "", downloadId);
    }

    downloadTaskRegistry.remove(downloadId);
    setTimeout(() => {
      try { removeFromGlobalDownloadState(downloadId); } catch (_) {}
    }, LINGER_MS);

    console.log(`✅ Final cleanup completed for: "${title}" (ID: ${downloadId})`);

    processDownloadQueue();
  }

  async function cancelDownload(downloadId) {
    const entry = downloadTaskRegistry.get(downloadId);

    if (!entry) {
      console.warn(`⚠️ Download not found for cancellation: ${downloadId}`);
      await contentMessenger.sendCancelToContentScripts(downloadId);
      contentMessenger.sendProgressToContentScripts({
        downloadId,
        filename: "Download cancelled",
        downloaded: 0,
        total: 0,
        progress: 0,
        status: "cancelled"
      });
      sendProgressToPopup(0, "Download cancelled", "", downloadId);
      removeFromGlobalDownloadState(downloadId);
      return false;
    }

    const { status, abortController } = entry;

    downloadTaskRegistry.markCancelled(downloadId, 'user');
    void trialReservationTracker?.settle(downloadId, 'cancelled');

    if (status === 'downloading' && abortController) {
      try {
        abortController.abort();
        console.log(`🚫 Signalled cancellation for active download: ${downloadId}`);
      } catch (error) {
        console.warn(`⚠️ Failed to abort controller for ${downloadId}:`, error?.message || error);
      }
    } else if (status === 'queued') {
      downloadTaskRegistry.updateProgress(downloadId, { percentage: 0, status: 'Cancelled' });
      downloadTaskRegistry.remove(downloadId);
    }

    if (entry.chromeDownloadIds && entry.chromeDownloadIds.size > 0) {
      for (const chromeId of entry.chromeDownloadIds) {
        try {
          chrome.downloads.cancel(chromeId, () => {
            if (chrome.runtime.lastError) {
              console.warn(`⚠️ Failed to cancel Chrome download ${chromeId}: ${chrome.runtime.lastError.message}`);
            } else {
              console.log(`🚫 Cancelled Chrome download ${chromeId} for ${downloadId}`);
            }
          });
        } catch (error) {
          console.warn(`⚠️ Error cancelling Chrome download ${chromeId}:`, error?.message || error);
        }
        downloadTaskRegistry.detachChromeDownload(chromeId);
        rejectPendingChromeDownload(chromeId, new Error('cancelled by user'));
      }
    }

    await contentMessenger.sendCancelToContentScripts(downloadId);
    contentMessenger.sendProgressToContentScripts({
      downloadId,
      filename: "Download cancelled",
      downloaded: 0,
      total: 0,
      progress: 0,
      status: "cancelled"
    });
    sendProgressToPopup(0, "Download cancelled", "", downloadId);
    removeFromGlobalDownloadState(downloadId);

    processDownloadQueue();

    return true;
  }

  async function cancelAllDownloads() {
    console.log("🚫 Cancelling all downloads...");

    const ids = Array.from(downloadTaskRegistry.entries(), ([id]) => id);
    await Promise.all(ids.map((id) => cancelDownload(id)));

    console.log("🚫 All downloads have been signalled to cancel.");
  }

  function getQueueStatus() {
    return downloadTaskRegistry.getQueueSnapshot();
  }

  return {
    generateDownloadId,
    queueDownload,
    processDownloadQueue,
    cancelDownload,
    cancelAllDownloads,
    getQueueStatus,
  };
}
