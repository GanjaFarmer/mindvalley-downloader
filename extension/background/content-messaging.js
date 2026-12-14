export function createContentMessenger({ logger } = {}) {
  const log = logger || console;

  const queryCandidateTabs = async () => {
    try {
      return await chrome.tabs.query({ url: ["http://*/*", "https://*/*"] });
    } catch (error) {
      log.error?.("❌ Failed to query tabs for content messaging:", error);
      return [];
    }
  };

  const trySendToTabs = async (tabs, payload) => {
    if (!tabs || tabs.length === 0) return 0;
    let ok = 0;
    for (const tab of tabs) {
      if (!tab || !tab.id) continue;
      try {
        await chrome.tabs.get(tab.id);
        await chrome.tabs.sendMessage(tab.id, payload);
        ok++;
      } catch (error) {
        if (!error?.message?.includes("Could not establish connection") &&
            !error?.message?.includes("Receiving end does not exist")) {
          log.warn?.(`⚠️ Content message failed for tab ${tab.id}:`, error.message || error);
        }
      }
    }
    return ok;
  };

  const sendCancelToContentScripts = async (downloadId) => {
    if (!downloadId) return 0;
    const tabs = await queryCandidateTabs();
    const payload = { action: "cancelHlsContentDownload", downloadId };
    const okCount = await trySendToTabs(tabs, payload);
    if (okCount === 0) {
      log.warn?.("⚠️ No tabs accepted cancel message (panel may be hidden)");
    }
    return okCount;
  };

  const sendProgressToContentScripts = async ({
    downloadId,
    filename,
    downloaded,
    total,
    progress,
    status
  }) => {
    if (!downloadId) return 0;
    const tabs = await queryCandidateTabs();
    const payload = {
      action: "showDownloadProgress",
      downloadId,
      filename,
      downloaded,
      total,
      progress,
      status
    };
    const okCount = await trySendToTabs(tabs, payload);
    if (okCount === 0) {
      log.info?.("📊 Progress update: No tabs accepted the message (panel may be hidden)");
    }
    return okCount;
  };

  return {
    sendCancelToContentScripts,
    sendProgressToContentScripts
  };
}
