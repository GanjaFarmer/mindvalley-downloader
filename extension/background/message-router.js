export function createMessageRouter({ telemetryBuffer, actionHandlers, handleFireAndForgetMessages }) {
  const fireAndForgetTypes = [
    "MERGE_AUDIO_VIDEO",
    "MERGE_SEGMENTS",
    "MERGE_SEGMENTS_RESPONSE",
    "SAVE_RAW_SEGMENTS_FASTSTREAM",
    "MERGE_SEPARATE_AV",
    "MERGE_SEPARATE_AV_RESPONSE",
    "MERGE_RESPONSE",
    "MERGE_COMPLETE",
    "OFFSCREEN_DOCUMENT_READY",
    "OFFSCREEN_ERROR",
    "FASTSTREAM_OFFSCREEN_READY",
    "TELEMETRY_LOG",
    "DEBUG_MESSAGE",
    "DOWNLOAD_PROCESSED_FILE",
    "DOWNLOAD_COMPLETE_NOTIFICATION",
    "LOG_MIRROR",
    "PONG",
  ];

  const fireAndForgetActions = ["loomEmbedDetected", "videoDetected", "wistiaVideoDetected"];

  const actionsToProtect = [
    "getNetworkCandidates",
    "getVideoCandidates",
    "extractVideoInfo",
    "findLoomEmbed",
    "getVideoInfo",
    "getVideoFormats",
    "getDownloadProgress",
    "findVimeoEmbed",
    "findYouTubeEmbed",
    "findWistiaEmbed",
    "findMindvalleyNativeVideo",
    "getAllMindvalleyNativeVideos",
  ];

  async function invokeActionHandler(handler, request, sender, sendResponse) {
    if (typeof handler !== "function") {
      handleFireAndForgetMessages(request, sender, sendResponse);
      return;
    }

    try {
      const result = handler(request, sender, sendResponse);
      if (result && typeof result.then === "function") {
        await result;
      }
    } catch (error) {
      console.error(`Error while handling action "${request.action}":`, error);
      if (sendResponse) {
        try {
          sendResponse({ success: false, error: error?.message || String(error) });
        } catch (_) {}
      }
    }
  }

  async function checkProtectedActionAccess() {
    if (globalThis.Auth?.checkActivationStatus) {
      const status = await globalThis.Auth.checkActivationStatus();
      return Boolean(status?.isActivated);
    }

    const data = await chrome.storage.local.get("isActivated");
    return Boolean(data?.isActivated);
  }

  function registerMessageRouter() {
    chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
      if (request?.type === "DOWNLOAD_BLOB_URL") {
        handleFireAndForgetMessages(request, sender, sendResponse);
        return true;
      }
      if (telemetryBuffer?.handleMessage?.(request, sendResponse)) {
        return true;
      }
      if (request?.type && String(request.type).startsWith("auth/")) {
        return false;
      }

      if (fireAndForgetTypes.includes(request.type) || fireAndForgetActions.includes(request.action)) {
        handleFireAndForgetMessages(request, sender, sendResponse);
        return false;
      }

      const handler = request.action ? actionHandlers[request.action] : null;

      if (actionsToProtect.includes(request.action)) {
        void (async () => {
          try {
            if (await checkProtectedActionAccess()) {
              await invokeActionHandler(handler, request, sender, sendResponse);
            } else {
              console.log("Extension not activated, sending error response");
              sendResponse?.({
                success: false,
                error: "Please sign in to continue.",
              });
            }
          } catch (error) {
            console.error("Error in activation check:", error);
            sendResponse?.({
              success: false,
              error: "Error checking activation status.",
            });
          }
        })();
        return true;
      }

      if (handler) {
        invokeActionHandler(handler, request, sender, sendResponse);
        return true;
      }

      if (request.action) {
        handleFireAndForgetMessages(request, sender, sendResponse);
        return false;
      }

      console.log("Handling message without action:", request.type || "unknown");
      handleFireAndForgetMessages(request, sender, sendResponse);
      return false;
    });
  }

  return {
    invokeActionHandler,
    registerMessageRouter,
  };
}
