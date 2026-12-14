const AUTOMATION_STORAGE_KEY = "serpAutomation";
const defaultAutomationConfig = {
  disableSaveAs: false,
};

function createAutomationConfig() {
  let automationConfig = { ...defaultAutomationConfig };
  let automationConfigLoaded = false;

  async function loadAutomationConfig() {
    if (automationConfigLoaded) return automationConfig;
    try {
      const stored = await chrome.storage.local.get(AUTOMATION_STORAGE_KEY);
      if (stored && stored[AUTOMATION_STORAGE_KEY] && typeof stored[AUTOMATION_STORAGE_KEY] === "object") {
        automationConfig = { ...automationConfig, ...stored[AUTOMATION_STORAGE_KEY] };
      }
    } catch (_) {}
    automationConfigLoaded = true;
    return automationConfig;
  }

  function watchAutomationConfigChanges() {
    try {
      chrome.storage?.onChanged?.addListener((changes, area) => {
        if (area !== "local") return;
        const change = changes[AUTOMATION_STORAGE_KEY];
        if (change) {
          automationConfig = { ...automationConfig, ...(change.newValue || {}) };
          automationConfigLoaded = true;
        }
      });
    } catch (_) {}
  }

  async function getDownloadSaveAs() {
    const config = await loadAutomationConfig();
    return !config?.disableSaveAs;
  }

  watchAutomationConfigChanges();

  return {
    getDownloadSaveAs,
    loadAutomationConfig,
  };
}

export { createAutomationConfig };
