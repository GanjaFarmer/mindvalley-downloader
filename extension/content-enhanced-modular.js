// =================================================================================================
//
//        UNIFIED CONTENT SCRIPT - MULTI-PLATFORM VIDEO DETECTOR (MODULAR)
//
// =================================================================================================

(function () {
  if (window.embeddedVideoDetectorLoaded) return;
  window.embeddedVideoDetectorLoaded = true;

  const isTopFrame = (() => {
    try {
      return window.top === window;
    } catch (_) {
      return true;
    }
  })();

  const telemetryEnabled = (() => {
    try {
      if (globalThis.SiteConfig && "LOG_MIRROR_TO_BG" in globalThis.SiteConfig) {
        return globalThis.SiteConfig.LOG_MIRROR_TO_BG !== false;
      }
    } catch (_) {}
    return true;
  })();

  const loadModule = (path) => import(chrome.runtime.getURL(path));

  const sendDetectionMessage = (videoInfo) => {
    try {
      chrome.runtime.sendMessage({
        type: "videoDetected",
        videoInfo,
        url: window.location.href,
        title: document.title,
        timestamp: Date.now(),
      });
    } catch (error) {
      console.error("❌ Failed to send video detection message:", error);
    }
  };

  const boot = async () => {
    const [
      loaderModule,
      detectionModule,
      thumbnailModule,
      observerModule,
      messagingModule,
    ] = await Promise.all([
      loadModule("content/content-loaders.js"),
      loadModule("content/content-detection.js"),
      loadModule("content/content-thumbnail.js"),
      loadModule("content/content-observer.js"),
      loadModule("content/content-messaging.js"),
    ]);

    const loaders = loaderModule.createContentLoaders({
      telemetryEnabled,
      isTopFrame,
      logger: console,
    });

    loaders.loadTelemetryRelays().catch(() => {});

    const detectors = detectionModule.createDetectorFacade({
      getVideoDetector: loaders.getVideoDetector,
      loadVideoDetectors: loaders.loadVideoDetectors,
      logger: console,
    });

    messagingModule.setupContentMessaging({
      findFirstAvailableVideo: detectors.findFirstAvailableVideo,
      findAllDetectedVideos: detectors.findAllDetectedVideos,
      findLoomEmbed: detectors.findLoomEmbed,
      findAllLoomEmbeds: detectors.findAllLoomEmbeds,
      findVimeoEmbed: detectors.findVimeoEmbed,
      findYouTubeEmbed: detectors.findYouTubeEmbed,
      findWistiaEmbed: detectors.findWistiaEmbed,
      findMindvalleyNativeVideo: detectors.findMindvalleyNativeVideo,
      findAllMindvalleyNativeVideos: detectors.findAllMindvalleyNativeVideos,
      fetchThumbnailFromContentScript: thumbnailModule.fetchThumbnailFromContentScript,
      ensureAuthenticatedFetch: loaders.ensureAuthenticatedFetch,
      ensureHlsContentDownloader: loaders.ensureHlsContentDownloader,
      ensureVimeoFrameBridge: loaders.ensureVimeoFrameBridge,
      ensureDownloadManagerReady: loaders.ensureDownloadManagerReady,
    });

    observerModule.startVideoDetectionObserver({
      findFirstAvailableVideo: detectors.findFirstAvailableVideo,
      onDetected: sendDetectionMessage,
      logger: console,
    });

    console.log("✅ Content script loaded successfully with modular detectors");
  };

  boot().catch((error) => {
    console.error("❌ Content script bootstrap failed:", error);
  });
})();
