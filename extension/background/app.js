import { backgroundLogger } from "./bootstrap.js";
import { createAutomationConfig } from "./automation-config.js";
import { createNetworkCandidateTracker } from "./network-candidates.js";
import { createContentMessenger } from "./content-messaging.js";
import { createDownloadStateStore } from "./download-state.js";
import { createOffscreenManager } from "./offscreen-manager.js";
import { createProgressReporter } from "./progress-reporter.js";
import { createDownloadQueue } from "./download-queue.js";
import { registerSidePanelHandlers } from "./side-panel.js";
import { resolveDownloadContext } from "./download-context.js";
import { extractVimeoStreamUrls } from "./vimeo-format-utils.js";
import {
  createTelemetryBuffer,
  installServiceWorkerConsoleRelay,
  installServiceWorkerNetworkRelay,
} from "../telemetry/index.js";
import { buildAuthenticatedHlsPlaylist, parseHlsVariants } from "./hls-playlist.js";
import {
  buildPlaylistFormats,
  buildPlaylistSegments,
  extractPlaylistTracks,
  pickBestPlaylistTrack,
  safeJsonParse,
  selectPlaylistTrack,
} from "./playlist-json.js";
import { getSproutFormats } from "./sprout.js";
import { canonicalizePlatformLabel, inferProviderLabelFromUrl } from "./provider-hints.js";
import { ensureDnrRules } from "./dnr-rules.js";
import { set, get, remove } from "../indexed-db.js";
import { DownloadTaskRegistry } from "../download-manager/download-task-registry.js";
import { createTrialReservationTracker } from "../trial-reservation.js";
import { createChromeDownloadManager } from "./chrome-downloads.js";
import { createDownloadStatePruner } from "./download-state-utils.js";
import { createHandlerFactory } from "./handler-factory.js";
import { createManifestUtils } from "./manifest-utils.js";
import { createFormatHandlers } from "./format-handlers.js";
import { createCandidateHandlers, sendTabMessage, getActiveTabId } from "./candidates.js";
import { createDownloadHandlers } from "./download-handlers.js";
import { createFireAndForgetHandler } from "./fire-and-forget.js";
import { createMessageRouter } from "./message-router.js";
import { registerDownloadListeners } from "./download-listeners.js";
import { uuidv4, sanitizeFileName } from "./core-utils.js";
import { handleThumbnailProxy } from "./thumbnail-proxy.js";

const logger = backgroundLogger;

function isDebugEnabled() {
  try {
    if (logger && typeof logger.getLevel === "function") {
      return String(logger.getLevel() || "").toLowerCase() === "debug";
    }
  } catch (_) {}
  try {
    const sc = globalThis.SiteConfig || {};
    return String(sc.LOG_LEVEL || "").toLowerCase() === "debug";
  } catch (_) {}
  return false;
}

export function startBackgroundApp() {
  logger.info("🚀 Universal Video Downloader Background Script Starting...");

  const { getDownloadSaveAs } = createAutomationConfig();

  try {
    registerSidePanelHandlers({
      logger,
      panelPath: "popup.html",
    });
  } catch (_) {}

  const telemetryEnabled = (() => {
    try {
      if (globalThis.SiteConfig && "LOG_MIRROR_TO_BG" in globalThis.SiteConfig) {
        return globalThis.SiteConfig.LOG_MIRROR_TO_BG !== false;
      }
    } catch (_) {}
    return true;
  })();

  const telemetryBuffer = createTelemetryBuffer({
    enabled: telemetryEnabled,
    storageKey: "telemetry:mindvalley-downloader",
    limit: 500,
    mirrorConsole: false,
    logger,
  });

  try {
    telemetryBuffer.load?.();
  } catch (_) {}

  try {
    installServiceWorkerConsoleRelay({ source: "service-worker" });
    installServiceWorkerNetworkRelay({ source: "service-worker" });
  } catch (error) {
    logger?.warn?.("telemetry.relay.init.failed", error?.message || error);
  }

  const maxConcurrentDownloads = 3;
  const downloadTaskRegistry = new DownloadTaskRegistry({ maxConcurrent: maxConcurrentDownloads });
  // Settles serp-auth trial reservations on Chrome's own download outcome and sends the
  // download_finished / download_failed funnel events (trial-reservation.js, 2026-12-01).
  const trialReservationTracker = createTrialReservationTracker();
  trialReservationTracker.observeRegistry(downloadTaskRegistry);

  const networkTracker = createNetworkCandidateTracker({ logger, isDebugEnabled });
  const contentMessenger = createContentMessenger({ logger });
  const offscreenManager = createOffscreenManager({ logger, idleTimeoutMs: 25000 });

  const downloadStateStore = createDownloadStateStore({ downloadTaskRegistry, logger });
  const {
    getPersistedDownloadState,
    persistDownloadState,
    updateGlobalDownloadState,
    removeFromGlobalDownloadState,
    pruneDownloadEntries,
  } = downloadStateStore;

  const progressReporter = createProgressReporter({
    downloadTaskRegistry,
    contentMessenger,
    updateGlobalDownloadState,
  });
  const {
    getCurrentProgress,
    setCurrentProgress,
    sendProgressToPopup,
    sendDownloadComplete,
    sendDownloadError,
    sendDownloadCancelled,
  } = progressReporter;

  const chromeDownloadManager = createChromeDownloadManager({
    getDownloadSaveAs,
    downloadTaskRegistry,
    sendProgressToPopup,
    sendDownloadError,
  });

  const downloadQueue = createDownloadQueue({
    downloadTaskRegistry,
    contentMessenger,
    sendProgressToPopup,
    updateGlobalDownloadState,
    removeFromGlobalDownloadState,
    rejectPendingChromeDownload: (chromeId, error) =>
      chromeDownloadManager.rejectPendingChromeDownload(chromeId, error),
    maxConcurrentDownloads,
    trialReservationTracker,
  });
  const { generateDownloadId, queueDownload, cancelDownload, cancelAllDownloads, getQueueStatus } =
    downloadQueue;

  const { pruneGlobalDownloadStateNow } = createDownloadStatePruner({
    getPersistedDownloadState,
    persistDownloadState,
    pruneDownloadEntries,
    logger,
  });
  setTimeout(() => {
    pruneGlobalDownloadStateNow();
  }, 500);

  const { fetchTextWithAuth } = createManifestUtils({
    sendTabMessage,
    offscreenManager,
    uuidv4,
    sendProgressToPopup,
  });

  const handlerFactory = createHandlerFactory({
    offscreenManager,
    downloadTaskRegistry,
    updateGlobalDownloadState,
    sendProgressToPopup,
    sendDownloadComplete,
    sendDownloadError,
    sendDownloadCancelled,
    getDownloadSaveAs,
    downloadFile: chromeDownloadManager.downloadFile,
    sanitizeFileName,
    uuidv4,
    set,
    get,
    remove,
    getCurrentProgress,
    setCurrentProgress,
    buildPlaylistSegments,
    extractPlaylistTracks,
    pickBestPlaylistTrack,
    selectPlaylistTrack,
    safeJsonParse,
    fetchTextWithAuth,
  });
  const { createHandlerForDownload, sharedHandlers, sharedUtils } = handlerFactory;
  const { loomHandler, vimeoHandler, wistiaHandler, youtubeHandler } = sharedHandlers;

  const candidateHandlers = createCandidateHandlers({ networkTracker });
  const { handleDetectVideo, handleGetVideoCandidates } = candidateHandlers;

  const formatHandlers = createFormatHandlers({
    vimeoHandler,
    wistiaHandler,
    youtubeHandler,
    loomHandler,
    networkTracker,
    getActiveTabId,
    sendTabMessage,
    fetchTextWithAuth,
    extractVimeoStreamUrls,
    buildPlaylistFormats,
    extractPlaylistTracks,
    safeJsonParse,
    parseHlsVariants,
    getSproutFormats,
    canonicalizePlatformLabel,
    inferProviderLabelFromUrl,
    logger,
  });
  const { handleGetVideoFormats } = formatHandlers;

  const downloadHandlers = createDownloadHandlers({
    networkTracker,
    resolveDownloadContext,
    inferProviderLabelFromUrl,
    canonicalizePlatformLabel,
    createHandlerForDownload,
    sharedUtils,
    generateDownloadId,
    queueDownload,
    getQueueStatus,
    cancelDownload,
    cancelAllDownloads,
    downloadTaskRegistry,
    getPersistedDownloadState,
    pruneGlobalDownloadStateNow,
    sendDownloadError,
    getCurrentProgress,
    offscreenManager,
    loomHandler,
    wistiaHandler,
    youtubeHandler,
    vimeoHandler,
    trialReservationTracker,
  });
  const {
    handleExtractVideoInfo,
    handleDownloadVideo,
    handleCancelDownload,
    handleGetQueueStatus,
    handleCancelQueuedDownload,
    handleCheckDownloadStatus,
    handleGetDownloadProgress,
    handleClearCompletedDownloads,
    handleTestOffscreen,
    handleSaveDOM,
  } = downloadHandlers;

  const handleFireAndForgetMessages = createFireAndForgetHandler({
    telemetryBuffer,
    isDebugEnabled,
    offscreenManager,
    getDownloadSaveAs,
    sendDownloadComplete,
    sendDownloadError,
  });

  const actionHandlers = {
    detectVideoOnCurrentTab: handleDetectVideo,
    getVideoCandidates: handleGetVideoCandidates,
    getNetworkCandidates: async (request, sender, sendResponse) => {
      try {
        const tabId = request?.tabId ?? sender?.tab?.id ?? (await getActiveTabId());
        const candidates = tabId != null ? networkTracker.getCandidates(tabId) : [];
        sendResponse?.({ success: true, candidates });
      } catch (error) {
        sendResponse?.({ success: false, error: error?.message || String(error) });
      }
    },
    extractVideoInfo: handleExtractVideoInfo,
    downloadVideo: handleDownloadVideo,
    getVideoInfo: (request, sender, sendResponse) =>
      vimeoHandler.getVideoInfo(request, sender, sendResponse),
    getVideoFormats: handleGetVideoFormats,
    getDownloadProgress: handleGetDownloadProgress,
    clearCompletedDownloads: handleClearCompletedDownloads,
    findLoomEmbed: (request, sender, sendResponse) =>
      loomHandler.findEmbed(request, sender, sendResponse),
    findVimeoEmbed: (request, sender, sendResponse) =>
      vimeoHandler.findEmbed(request, sender, sendResponse),
    findYouTubeEmbed: (request, sender, sendResponse) =>
      youtubeHandler.findEmbed(request, sender, sendResponse),
    findWistiaEmbed: (request, sender, sendResponse) =>
      wistiaHandler.findEmbed(request, sender, sendResponse),
    findMindvalleyNativeVideo: async (request, sender, sendResponse) => {
      const tabId = request?.tabId ?? sender?.tab?.id ?? (await getActiveTabId());
      const resp = await sendTabMessage(tabId, { action: "findMindvalleyNativeVideo" }, 4000);
      sendResponse?.(resp);
    },
    getAllMindvalleyNativeVideos: async (request, sender, sendResponse) => {
      const tabId = request?.tabId ?? sender?.tab?.id ?? (await getActiveTabId());
      const resp = await sendTabMessage(tabId, { action: "getAllMindvalleyNativeVideos" }, 4000);
      if (Array.isArray(resp)) {
        sendResponse?.({ success: true, data: resp });
      } else {
        sendResponse?.(resp);
      }
    },
    cancelDownload: handleCancelDownload,
    cancelAllDownloads: async (request, sender, sendResponse) => {
      await cancelAllDownloads();
      sendResponse?.({ success: true, message: "All downloads cancelled" });
    },
    getQueueStatus: handleGetQueueStatus,
    cancelQueuedDownload: handleCancelQueuedDownload,
    checkDownloadStatus: handleCheckDownloadStatus,
    getAuthStatus: (request, sender, sendResponse) =>
      vimeoHandler.getAuthStatus(request, sender, sendResponse),
    testOffscreen: handleTestOffscreen,
    loadThumbnailProxy: handleThumbnailProxy,
    saveDOM: handleSaveDOM,
  };

  const messageRouter = createMessageRouter({
    telemetryBuffer,
    actionHandlers,
    handleFireAndForgetMessages,
  });
  messageRouter.registerMessageRouter();

  registerDownloadListeners({
    downloadTaskRegistry,
    sendProgressToPopup,
    resolvePendingChromeDownload: chromeDownloadManager.resolvePendingChromeDownload,
    rejectPendingChromeDownload: chromeDownloadManager.rejectPendingChromeDownload,
    offscreenManager,
  });

  console.log("✅ Universal background script loaded and listening for events.");
  ensureDnrRules();
}
