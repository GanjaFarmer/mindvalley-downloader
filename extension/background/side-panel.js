const DEFAULT_PANEL_PATH = "popup.html";

function isHttpUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

async function getActiveTab() {
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return activeTab || null;
  } catch {
    return null;
  }
}

async function readActivationFlag() {
  try {
    const data = await chrome.storage.local.get("isActivated");
    return !!data?.isActivated;
  } catch {
    return false;
  }
}

function buildPanelPath(panelPath, tab) {
  const basePath = typeof panelPath === "function" ? panelPath(tab) : panelPath;
  if (!basePath) return null;
  if (!tab || typeof tab.id !== "number") return basePath;
  const url = tab.url ? encodeURIComponent(tab.url) : "";
  const separator = basePath.includes("?") ? "&" : "?";
  const urlPart = url ? `&url=${url}` : "";
  return `${basePath}${separator}tab=${tab.id}${urlPart}`;
}

export function registerSidePanelHandlers({ logger, panelPath = DEFAULT_PANEL_PATH, shouldEnablePanel } = {}) {
  if (!chrome?.sidePanel) return;

  const logWarn = (message, data) => {
    try {
      if (logger?.warn) logger.warn(message, data);
      else console.warn(message, data);
    } catch {}
  };

  const logInfo = (message, data) => {
    try {
      if (logger?.info) logger.info(message, data);
      else console.log(message, data);
    } catch {}
  };

  async function resolveShouldEnable(tab) {
    if (typeof shouldEnablePanel === "function") {
      try {
        return !!(await shouldEnablePanel(tab));
      } catch {
        return false;
      }
    }
    if (!isHttpUrl(tab?.url || "")) return false;
    return await readActivationFlag();
  }

  async function refreshPanelBehavior(tab) {
    try {
      const enabled = await resolveShouldEnable(tab);
      await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: enabled });
    } catch (error) {
      logWarn("sidepanel.setPanelBehavior.failed", { error: error?.message || String(error) });
    }
  }

  async function updatePanelOptions(tabId, tab) {
    if (!tab || !isHttpUrl(tab.url)) return;
    const path = buildPanelPath(panelPath, tab);
    if (!path) return;
    try {
      await chrome.sidePanel.setOptions({
        tabId,
        path,
        enabled: true
      });
    } catch (error) {
      logWarn("sidepanel.setOptions.failed", { tabId, error: error?.message || String(error) });
    }
  }

  chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
    const candidateTab = tab || {};
    if (candidateTab?.url) {
      updatePanelOptions(tabId, candidateTab);
    }
    if (info?.status === "loading" || info?.status === "unloaded") {
      refreshPanelBehavior(candidateTab?.active ? candidateTab : null);
    } else if (info?.url) {
      refreshPanelBehavior(candidateTab?.active ? candidateTab : null);
    }
  });

  chrome.tabs.onActivated.addListener(async (activeInfo) => {
    try {
      const tab = await chrome.tabs.get(activeInfo.tabId).catch(() => null);
      if (tab?.url) {
        await updatePanelOptions(activeInfo.tabId, tab);
      }
      await refreshPanelBehavior(tab);
    } catch (error) {
      logWarn("sidepanel.refresh.active.failed", { error: error?.message || String(error) });
    }
  });

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== "local" || !changes || !Object.prototype.hasOwnProperty.call(changes, "isActivated")) {
        return;
      }
      refreshPanelBehavior().catch(() => {});
    });
  } catch (error) {
    logWarn("sidepanel.storage.listener.failed", { error: error?.message || String(error) });
  }

  refreshPanelBehavior().catch(() => {});
  getActiveTab().then((tab) => {
    if (tab?.url) {
      updatePanelOptions(tab.id, tab);
    }
  });

  logInfo("sidepanel.handlers.ready", { panelPath: String(panelPath) });
}
