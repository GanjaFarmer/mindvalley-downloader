export function createContentLoaders(options = {}) {
  const {
    telemetryEnabled = true,
    isTopFrame = true,
    logger = console
  } = options;

  let videoDetector = null;
  let downloadManagerBridgeLoaded = false;
  let telemetryLoaded = false;
  let ensureDownloadManagerBridge = null;

  let authenticatedFetchFn = null;
  let hlsContentDownloader = null;
  let vimeoFrameBridge = null;
  let authFetchLoaded = false;
  let hlsDownloaderLoaded = false;
  let vimeoFrameBridgeLoaded = false;

  const loadModule = (path) => {
    const moduleUrl = chrome.runtime.getURL(path);
    return import(moduleUrl);
  };

  const loadTelemetryRelays = async () => {
    if (!telemetryEnabled || telemetryLoaded) return;
    try {
      const telemetry = await loadModule("telemetry/index.js");
      telemetry.installBrowserConsoleRelay({ source: "content" });
      telemetry.installBrowserNetworkRelay({ source: "content" });
      telemetryLoaded = true;
    } catch (error) {
      logger.warn?.("⚠️ Telemetry relay init failed:", error);
    }
  };

  const loadVideoDetectors = async () => {
    try {
      const module = await loadModule("detectors/video-detector.js");
      videoDetector = module;
      logger.log?.("📹 Video detector modules loaded successfully");
    } catch (error) {
      logger.error?.("❌ Failed to load video detector modules:", error);
      throw error;
    }
  };

  const getVideoDetector = () => videoDetector;

  const ensureDownloadManagerReady = async () => {
    if (typeof ensureDownloadManagerBridge !== "function") return null;
    try {
      return ensureDownloadManagerBridge();
    } catch (error) {
      logger.error?.("❌ Download manager bridge failed:", error);
      return null;
    }
  };

  const loadDownloadManagerBridge = async () => {
    if (downloadManagerBridgeLoaded) return;
    try {
      const module = await loadModule("download-manager/integration-helper.js");
      ensureDownloadManagerBridge = module.ensureDownloadManagerBridge;
      downloadManagerBridgeLoaded = true;
      await ensureDownloadManagerReady();
      logger.log?.("📥 SERP Video download manager bridge ready");
    } catch (error) {
      logger.error?.("❌ Failed to load download manager bridge:", error);
      throw error;
    }
  };

  const loadAuthenticatedFetch = async () => {
    if (authFetchLoaded) return;
    try {
      const module = await loadModule("utils/content/authenticated-fetch.js");
      authenticatedFetchFn = module.authenticatedFetch;
      authFetchLoaded = true;
    } catch (error) {
      logger.error?.("❌ Failed to load authenticated fetch helper:", error);
      throw error;
    }
  };

  const ensureAuthenticatedFetch = async () => {
    if (!authenticatedFetchFn) {
      await loadAuthenticatedFetch();
    }
    return authenticatedFetchFn;
  };

  const loadHlsContentDownloader = async () => {
    if (hlsDownloaderLoaded) return;
    try {
      const module = await loadModule("utils/content/hls-content-download.js");
      hlsContentDownloader = module.createHlsContentDownloader();
      hlsDownloaderLoaded = true;
    } catch (error) {
      logger.error?.("❌ Failed to load HLS content downloader:", error);
      throw error;
    }
  };

  const ensureHlsContentDownloader = async () => {
    if (!hlsContentDownloader) {
      await loadHlsContentDownloader();
    }
    return hlsContentDownloader;
  };

  const loadVimeoFrameBridge = async () => {
    if (vimeoFrameBridgeLoaded) return;
    try {
      const module = await loadModule("utils/content/vimeo-frame-bridge.js");
      vimeoFrameBridge = module;
      vimeoFrameBridgeLoaded = true;
    } catch (error) {
      logger.error?.("❌ Failed to load Vimeo frame bridge:", error);
      throw error;
    }
  };

  const ensureVimeoFrameBridge = async () => {
    if (!vimeoFrameBridge) {
      await loadVimeoFrameBridge();
    }
    return vimeoFrameBridge;
  };

  if (isTopFrame) {
    loadVideoDetectors().catch((error) => {
      logger.error?.("❌ Failed to initialize video detectors:", error);
    });

    loadDownloadManagerBridge().catch((error) => {
      logger.error?.("❌ Failed to initialize download manager bridge:", error);
    });
  }

  return {
    loadTelemetryRelays,
    loadVideoDetectors,
    getVideoDetector,
    ensureDownloadManagerReady,
    ensureAuthenticatedFetch,
    ensureHlsContentDownloader,
    ensureVimeoFrameBridge,
  };
}
