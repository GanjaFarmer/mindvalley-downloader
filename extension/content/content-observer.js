export function startVideoDetectionObserver(options = {}) {
  const {
    findFirstAvailableVideo,
    onDetected,
    logger = console,
    initialDelayMs = 1000,
    mutationDelayMs = 500,
  } = options;

  if (typeof findFirstAvailableVideo !== "function") return null;

  const notifyDetected = (videoInfo) => {
    try {
      onDetected?.(videoInfo);
    } catch (error) {
      logger.error?.("❌ Failed to send video detection message:", error);
    }
  };

  const checkForNewVideos = () => {
    findFirstAvailableVideo()
      .then((videoInfo) => {
        if (!videoInfo) return;
        logger.log?.(`🎬 Detected ${videoInfo.platform} video:`, videoInfo.title);
        notifyDetected(videoInfo);
      })
      .catch((error) => {
        logger.error?.("❌ Error in video detection:", error);
      });
  };

  const scheduleCheck = () => setTimeout(checkForNewVideos, mutationDelayMs);

  setTimeout(() => {
    logger.log?.("🔍 Performing initial video detection...");
    checkForNewVideos();
  }, initialDelayMs);

  const observer = new MutationObserver((mutations) => {
    let shouldCheck = false;
    for (const mutation of mutations) {
      if (mutation.type !== "childList" || mutation.addedNodes.length === 0) continue;
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;
        if (
          node.tagName === "VIDEO" ||
          node.tagName === "IFRAME" ||
          (node.querySelector && (node.querySelector("video") || node.querySelector("iframe")))
        ) {
          shouldCheck = true;
          break;
        }
      }
      if (shouldCheck) break;
    }

    if (shouldCheck) {
      logger.log?.("🔄 DOM change detected, rechecking for videos...");
      scheduleCheck();
    }
  });

  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  } else {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        if (document.body) {
          observer.observe(document.body, { childList: true, subtree: true });
        }
      },
      { once: true }
    );
  }

  return {
    stop() {
      observer.disconnect();
    },
  };
}
