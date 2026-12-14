function stableTrialIntentValue(value) {
  if (value == null) return "";
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return String(value).trim();
  }
  return "";
}

function hashTrialIntentKey(input) {
  const text = String(input || "download");
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function collectTrialIntentParts(value, parts = []) {
  if (!value || parts.length >= 8) return parts;
  if (typeof value === "string") {
    parts.push(value);
    return parts;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 4)) collectTrialIntentParts(item, parts);
    return parts;
  }
  if (typeof value !== "object") return parts;
  const keys = [
    "assetKey", "downloadIntentId", "videoId", "id", "postId", "mediaId", "itemId", "playbackId",
    "url", "downloadUrl", "videoUrl", "src", "permalink", "pageUrl", "m3u8Url", "manifestUrl",
    "title", "filename", "fileName", "quality", "qualityLabel",
  ];
  for (const key of keys) {
    const part = stableTrialIntentValue(value[key]);
    if (part) parts.push(part);
    if (parts.length >= 8) return parts;
  }
  for (const key of ["asset", "videoInfo", "embedInfo", "selectedFormat", "format", "playlistVideo"]) {
    if (value[key]) collectTrialIntentParts(value[key], parts);
    if (parts.length >= 8) return parts;
  }
  return parts;
}

// Authorization is never cached or shared between executions: every execution builds a fresh
// context (with its own downloadIntentId) and calls the auth boundary. assetKey only describes
// the asset; it must never be used as a client-side authorization grant.
function buildTrialDownloadAccessContext(...sources) {
  const parts = [];
  for (const source of sources) collectTrialIntentParts(source, parts);
  const rawKey = parts.filter(Boolean).join("|").slice(0, 1000) || ("download|" + Date.now());
  const assetKey = "asset:" + hashTrialIntentKey(rawKey);
  return {
    downloadIntentId: "intent:" + assetKey + ":" + Date.now().toString(36) + ":" + Math.random().toString(36).slice(2, 8),
    assetKey,
    operationType: "download",
    metadata: { source: "extension-background" },
    // The detector's provider name (videoInfo / embedInfo .platform) for the download funnel's source
    // field; Auth maps it to a slug and the site's own player to "native". Never sent to /trial/*.
    downloadSource:
      sources
        .map((s) => (s && typeof s === 'object' ? s.platform || s.videoInfo?.platform || s.video?.platform || s.embedInfo?.platform : null))
        .find((value) => typeof value === 'string' && value.trim()) || null,
  };
}

async function ensureTrialDownloadAccess(...sources) {
  const context = buildTrialDownloadAccessContext(...sources);
  if (globalThis.Auth?.ensureDownloadAccess) {
    return await globalThis.Auth.ensureDownloadAccess(withTrialReservation(context));
  }
  if (globalThis.Auth?.checkActivationStatus) {
    const status = await globalThis.Auth.checkActivationStatus();
    if (!status?.isActivated) throw new Error("Please sign in to continue.");
    return { ok: true, mode: status?.mode || null, remaining: status?.remaining ?? null, ...context };
  }
  throw new Error("Auth is not available.");
}

import { ACTIVE_DOWNLOAD_ERROR, MISSING_ASSET_KEY_ERROR } from "../download-manager/download-task-registry.js";
import { withTrialReservation } from "../trial-reservation.js";

export function createDownloadHandlers({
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
  trialReservationTracker = null,
}) {
  async function handleExtractVideoInfo(request, sender, sendResponse) {
    console.log("🎬 Processing extractVideoInfo request");
    if (request.url.includes("youtube.com") || request.url.includes("youtu.be")) {
      youtubeHandler.extractVideoInfo(request, sender, sendResponse);
    } else if (request.url.includes("wistia.com") || request.url.includes("wistia.net")) {
      wistiaHandler.extractVideoInfo(request, sender, sendResponse);
    } else if (request.url.includes("loom.com")) {
      loomHandler.extractVideoInfo(request, sender, sendResponse);
    } else {
      vimeoHandler.extractVideoInfo(request, sender, sendResponse);
    }
  }

  async function handleDownloadVideo(request, sender, sendResponse) {
    console.log("⬇️ Processing downloadVideo request with concurrent queue system");
    let tabIdForContext = request?.tabId ?? sender?.tab?.id ?? null;
    if (tabIdForContext == null && chrome?.tabs?.query) {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (activeTab?.id != null) {
          tabIdForContext = activeTab.id;
          console.log("🧭 Using active tabId fallback for download context:", tabIdForContext);
        }
      } catch (_) {}
    }
    const networkCandidates = tabIdForContext != null ? networkTracker.getCandidates(tabIdForContext) : [];
    const context = resolveDownloadContext({ request, sender, networkCandidates });

    const { videoInfo, embedInfo, selectedQualityIndex, resolvedUrl, selectedFormat } = context;
    let { platform, platformInfo, hintedUrl } = context;

    if (platform) {
      console.log("🎬 Detector-provided platform:", platform);
    }
    if (!platform || platform === "Generic" || platform === "Mindvalley") {
      const hintedProvider = inferProviderLabelFromUrl(hintedUrl);
      const canonicalHint = canonicalizePlatformLabel(hintedProvider);
      if (canonicalHint && canonicalHint !== "Generic" && canonicalHint !== platform) {
        platform = canonicalHint;
        console.log("🎬 URL-based platform hint:", canonicalHint);
      }
    }

    console.log("🎯 Platform detection:", {
      platformInfo: !!platformInfo,
      platform: platform,
      videoInfoPlatform: videoInfo?.platform,
      embedInfoPlatform: embedInfo?.platform,
      source: videoInfo?.platform ? "videoInfo" : embedInfo?.platform ? "embedInfo" : "url",
      url: resolvedUrl || request.url,
    });

    // Mindvalley native downloads route through the generic HLS pipeline.

    let platformName;
    let handlerMethod;
    let downloadArgs;
    if (platform) {
      switch (platform.toLowerCase()) {
        case "loom":
          console.log("🎬 Queuing Loom handler");
          platformName = "loom";
          handlerMethod = "downloadVideo";
          downloadArgs = [resolvedUrl, request.password];
          break;
        case "generic":
          console.log("🎬 Queuing Generic handler");
          platformName = "generic";
          handlerMethod = "downloadVideo";
          downloadArgs = [platformInfo];
          break;
        case "youtube":
          console.log("🎯 Queuing YouTube handler");
          platformName = "youtube";
          handlerMethod = "downloadVideo";
          downloadArgs = [resolvedUrl, platformInfo, selectedQualityIndex];
          break;
        case "wistia":
          console.log("🎯 Queuing Wistia handler");
          platformName = "wistia";
          handlerMethod = "downloadVideo";
          downloadArgs = [resolvedUrl, platformInfo, selectedQualityIndex];
          break;
        case "sprout":
          console.log("🎯 Queuing Sprout handler (generic pipeline)");
          platformName = "generic";
          handlerMethod = "downloadVideo";
          downloadArgs = [platformInfo];
          break;
        case "mindvalley":
          console.log("🎓 Queuing Mindvalley handler (generic HLS pipeline)");
          platformName = "generic";
          handlerMethod = "downloadVideo";
          downloadArgs = [platformInfo];
          break;
        case "vimeoplaylist":
          console.log("🎯 Queuing Vimeo playlist.json handler");
          platformName = "vimeoplaylist";
          handlerMethod = "downloadVideo";
          downloadArgs = [platformInfo];
          break;
        case "vimeo":
        default:
          console.log("🎯 Queuing Vimeo handler (default)");
          platformName = "vimeo";
          handlerMethod = "downloadVideo";
          downloadArgs = [resolvedUrl, platformInfo, selectedQualityIndex];
          break;
      }
    } else {
      console.log("⚠️ No platform detected, using URL-based fallback routing");
      if (platformInfo?.format_type || platformInfo?.ext) {
        console.log("🎬 Fallback routing to Generic handler");
        platformName = "generic";
        handlerMethod = "downloadVideo";
        downloadArgs = [platformInfo];
      } else if (resolvedUrl && resolvedUrl.includes("loom.com")) {
        console.log("🎬 URL-based queuing to Loom handler");
        platformName = "loom";
        handlerMethod = "downloadVideo";
        downloadArgs = [resolvedUrl, request.password];
      } else if (resolvedUrl && (resolvedUrl.includes("youtube.com") || resolvedUrl.includes("youtu.be"))) {
        console.log("🎯 URL-based queuing to YouTube handler");
        platformName = "youtube";
        handlerMethod = "downloadVideo";
        downloadArgs = [resolvedUrl, platformInfo, selectedQualityIndex];
      } else if (
        resolvedUrl &&
        (resolvedUrl.includes("wistia.com") || resolvedUrl.includes("wistia.net"))
      ) {
        console.log("🎯 URL-based queuing to Wistia handler");
        platformName = "wistia";
        handlerMethod = "downloadVideo";
        downloadArgs = [resolvedUrl, platformInfo, selectedQualityIndex];
      } else if (
        resolvedUrl &&
        (resolvedUrl.includes("sproutvideo.com") || resolvedUrl.includes("vids.io"))
      ) {
        console.log("🎯 URL-based queuing to Sprout handler (generic pipeline)");
        platformName = "generic";
        handlerMethod = "downloadVideo";
        downloadArgs = [platformInfo];
      } else if (
        resolvedUrl &&
        resolvedUrl.includes("mindvalley.com")
      ) {
        console.log("🎓 URL-based queuing to Mindvalley handler (generic HLS pipeline)");
        platformName = "generic";
        handlerMethod = "downloadVideo";
        downloadArgs = [platformInfo];
      } else {
        console.log("🎯 URL-based queuing to Vimeo handler (default)");
        platformName = "vimeo";
        handlerMethod = "downloadVideo";
        downloadArgs = [resolvedUrl, platformInfo, selectedQualityIndex];
      }
    }

    if (!platformName) {
      console.error("❌ No platform found for download request");
      if (sendResponse) {
        sendResponse({ success: false, error: "No platform found for this video type" });
      }
      return;
    }

    const downloadIdAwareUtils = {
      ...sharedUtils,
      currentDownloadId: null,
      sendProgressToPopup: (percentage, status, speed = "") => {
        const downloadId = downloadIdAwareUtils.currentDownloadId;
        return sharedUtils.sendProgressToPopup(percentage, status, speed, downloadId);
      },
    };

    const downloadFunction = async (videoInfoArg, abortSignal) => {
      const handler = createHandlerForDownload(platformName, downloadIdAwareUtils.currentDownloadId);

      try {
        if (abortSignal && typeof handler?.utils?.attachAbortSignal === "function") {
          handler.utils.attachAbortSignal(abortSignal);
        }
      } catch (_) {}

      return await handler[handlerMethod](...downloadArgs, abortSignal);
    };

    try {
      const baseUrl = resolvedUrl || request.url || "";
      const videoInfoForQueue = platformInfo || {
        title: `Video from ${baseUrl}`,
        platform,
        url: baseUrl,
      };

      if (!videoInfoForQueue.title && baseUrl) {
        videoInfoForQueue.title = `Video from ${new URL(baseUrl).hostname}`;
      }

      // Same-asset admission: reserve synchronously right before the Auth call, keyed by the same sources; a held
      // key is refused with no Auth call, no downloadId and no work. A start whose key cannot be derived is refused.
      const reservation = downloadTaskRegistry.reserveAssetKey(buildTrialDownloadAccessContext(
        request,
        videoInfoForQueue,
        platformInfo,
        videoInfo,
        embedInfo,
        selectedFormat
      ).assetKey);
      if (!reservation.ok) {
        if (sendResponse) sendResponse({ success: false, error: reservation.reason === "active" ? ACTIVE_DOWNLOAD_ERROR : MISSING_ASSET_KEY_ERROR });
        return;
      }
      // Every exit before queueDownload returns (Auth refusal, queueing failure) releases the key. Once queued, the
      // registry binds it to that execution and only its own terminal cleanup (download-queue remove) releases it.
      const admission = { queued: false, access: null };
      let queuedDownloadId;
      try {
        const accessContext = await ensureTrialDownloadAccess(
          request,
          videoInfoForQueue,
          platformInfo,
          videoInfo,
          embedInfo,
          selectedFormat
        );
        admission.access = accessContext;
        if (accessContext?.assetKey) videoInfoForQueue.assetKey = accessContext.assetKey;
        if (accessContext?.downloadIntentId) videoInfoForQueue.downloadIntentId = accessContext.downloadIntentId;

        const downloadId = generateDownloadId();
        downloadIdAwareUtils.currentDownloadId = downloadId;

        queuedDownloadId = queueDownload(videoInfoForQueue, { downloadVideo: downloadFunction }, "downloadVideo", downloadIdAwareUtils, downloadId, reservation);
        admission.queued = true;
        trialReservationTracker?.track(downloadId, accessContext);
      } finally {
        if (!admission.queued) {
          downloadTaskRegistry.releaseReservation(reservation);
          if (admission.access) void trialReservationTracker?.releaseAccess(admission.access);
        }
      }
      downloadIdAwareUtils.currentDownloadId = queuedDownloadId;

      console.log(`✅ Download queued successfully with ID: ${queuedDownloadId}`);

      const queueStatus = getQueueStatus();
      const selectedFormatForResponse = videoInfo?.selectedFormat || platformInfo?.selectedFormat;
      const isHls = Boolean(
        selectedFormatForResponse &&
          (selectedFormatForResponse.ext === "m3u8" ||
            selectedFormatForResponse.format_type === "hls" ||
            String(selectedFormatForResponse.url || "").includes(".m3u8"))
      );
      if (sendResponse) {
        sendResponse({
          success: true,
          message: `Download queued successfully. Position: ${queueStatus.queued + queueStatus.downloading}`,
          downloadId: queuedDownloadId,
          queueStatus,
          result: {
            downloadId: queuedDownloadId,
            isHLS: isHls,
          },
        });
      }
    } catch (error) {
      console.error("❌ Error queuing download:", error);
      sendDownloadError(error.message);
      if (sendResponse) {
        sendResponse({ success: false, error: error.message });
      }
    }
  }

  async function handleCancelDownload(request, sender, sendResponse) {
    console.log("❌ Processing cancelDownload request with queue system");

    const queueStatus = getQueueStatus();
    console.log(`📊 Queue state: ${queueStatus.downloading} downloading, ${queueStatus.queued} queued`);

    try {
      if (request.downloadId) {
        const success = await cancelDownload(request.downloadId);
        if (success) {
          console.log(`✅ Cancelled specific download: ${request.downloadId}`);
          if (sendResponse) {
            sendResponse({ success: true, message: `Download ${request.downloadId} cancelled` });
          }
        } else {
          console.log(`⚠️ Download not found for cancellation: ${request.downloadId}`);
          if (sendResponse) {
            sendResponse({ success: false, error: "Download not found" });
          }
        }
      } else {
        await cancelAllDownloads();
        console.log("✅ All downloads cancelled");

        if (sendResponse) {
          sendResponse({
            success: true,
            message: "All downloads cancelled",
          });
        }
      }
    } catch (error) {
      console.error("❌ Error in cancelDownload:", error);
      if (sendResponse) {
        sendResponse({
          success: false,
          error: `Cancel failed: ${error.message}`,
        });
      }
    }
  }

  function handleGetQueueStatus(request, sender, sendResponse) {
    console.log("📊 Processing getQueueStatus request");

    try {
      const queueStatus = getQueueStatus();
      const queueItems = downloadTaskRegistry.getQueuedEntries().map((item) => ({
        id: item.id,
        title: item.videoInfo?.title,
        platform: item.videoInfo?.platform,
        status: item.status,
        timestamp: item.queueTimestamp,
      }));

      const activeDownloads = downloadTaskRegistry.getProgressSnapshot();

      if (sendResponse) {
        sendResponse({
          success: true,
          queueStatus,
          queueItems,
          activeDownloads,
          maxConcurrent: downloadTaskRegistry.maxConcurrent,
        });
      }
    } catch (error) {
      console.error("❌ Error getting queue status:", error);
      if (sendResponse) {
        sendResponse({ success: false, error: error.message });
      }
    }
  }

  async function handleCancelQueuedDownload(request, sender, sendResponse) {
    console.log(`🚫 Processing cancelQueuedDownload request for ID: ${request.downloadId}`);

    try {
      const success = await cancelDownload(request.downloadId);
      if (sendResponse) {
        sendResponse({
          success,
          message: success ? "Download cancelled" : "Download not found",
        });
      }
    } catch (error) {
      console.error("❌ Error cancelling queued download:", error);
      if (sendResponse) {
        sendResponse({ success: false, error: error.message });
      }
    }
  }

  function handleRegisterSkoolDownload(request, sender, sendResponse) {
    console.log(`📝 Registering Skool download: ${request.downloadId}`);
    if (request.downloadId) {
      const parentId = request.parentDownloadId || request.downloadId;
      downloadTaskRegistry.attachChromeDownload(parentId, request.downloadId);
    }
    sendResponse?.({ success: true });
  }

  function handleUnregisterSkoolDownload(request, sender, sendResponse) {
    console.log(
      `📝 Unregistering Skool download: ${request.downloadId} (success: ${request.success})`
    );
      downloadIdAwareUtils.currentDownloadId = queuedDownloadId;    if (request.downloadId) {
      downloadTaskRegistry.detachChromeDownload(request.downloadId);
    }
    sendResponse?.({ success: true });
  }

  function handleCheckDownloadStatus(request, sender, sendResponse) {
    const activeEntries = downloadTaskRegistry.getActiveEntries();
    const chromeIds = downloadTaskRegistry.getTrackedChromeDownloadIds();
    const isDownloadActive = activeEntries.length > 0 || chromeIds.length > 0;

    if (sendResponse) {
      sendResponse({
        success: true,
        inProgress: isDownloadActive,
        activeCount: activeEntries.length,
        activeIds: activeEntries.map((entry) => entry.id),
        progress: getCurrentProgress(),
        cancelled: false,
      });
    }
  }

  async function handleGetDownloadProgress(request, sender, sendResponse) {
    const downloadId = request?.downloadId;
    if (!downloadId) {
      sendResponse?.({ success: false, error: "downloadId is required" });
      return;
    }

    let progress = null;
    const entry = downloadTaskRegistry.get(downloadId);
    if (entry?.progress) {
      progress = {
        ...entry.progress,
        id: entry.id,
        title: entry.videoInfo?.title || null,
      };
    } else {
      try {
        const state = await getPersistedDownloadState();
        const stored = state?.downloads?.[downloadId];
        if (stored) {
          progress = {
            percentage: stored.progress ?? 0,
            status: stored.status ?? "",
            speed: stored.speed ?? "",
            timestamp: stored.lastUpdate ?? Date.now(),
            title: stored.filename || null,
          };
        }
      } catch (_) {}
    }

    sendResponse?.({ success: true, progress });
  }

  async function handleClearCompletedDownloads(request, sender, sendResponse) {
    try {
      await pruneGlobalDownloadStateNow();
      sendResponse?.({ success: true });
    } catch (error) {
      console.error("❌ Error clearing completed downloads:", error);
      sendResponse?.({ success: false, error: error?.message || String(error) });
    }
  }

  async function handleTestOffscreen(request, sender, sendResponse) {
    console.log("🧪 Processing testOffscreen request");
    try {
      await offscreenManager.createOffscreenDocument();

      const testId = Math.random().toString(36).substring(7);

      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          reject(new Error("Offscreen document test timed out"));
        }, 5000);

        const listener = (message) => {
          if (message.type === "PONG" && message.testId === testId) {
            clearTimeout(timeout);
            chrome.runtime.onMessage.removeListener(listener);
            resolve(true);
          }
        };

        chrome.runtime.onMessage.addListener(listener);
        chrome.runtime.sendMessage({ type: "PING", testId: testId });
      });

      if (sendResponse) {
        sendResponse({ success: true, message: "Offscreen test passed!" });
      }
    } catch (error) {
      if (sendResponse) {
        sendResponse({ success: false, error: error.message });
      }
    }
  }

  function handleSaveDOM(request, sender, sendResponse) {
    try {
      const { domContent } = request;
      const blob = new Blob([domContent], { type: "text/plain" });
      const url = URL.createObjectURL(blob);
      chrome.downloads.download({
        url: url,
        filename: "dom.txt",
        saveAs: false,
      });
    } catch (e) {
      console.error("Error saving DOM", e);
    }
  }

  return {
    handleExtractVideoInfo,
    handleDownloadVideo,
    handleCancelDownload,
    handleGetQueueStatus,
    handleCancelQueuedDownload,
    handleRegisterSkoolDownload,
    handleUnregisterSkoolDownload,
    handleCheckDownloadStatus,
    handleGetDownloadProgress,
    handleClearCompletedDownloads,
    handleTestOffscreen,
    handleSaveDOM,
  };
}
