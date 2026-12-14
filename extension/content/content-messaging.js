export function setupContentMessaging(options = {}) {
  const {
    findFirstAvailableVideo,
    findAllDetectedVideos,
    findLoomEmbed,
    findAllLoomEmbeds,
    findVimeoEmbed,
    findYouTubeEmbed,
    findWistiaEmbed,
    findMindvalleyNativeVideo,
    findAllMindvalleyNativeVideos,
    fetchThumbnailFromContentScript,
    ensureAuthenticatedFetch,
    ensureHlsContentDownloader,
    ensureVimeoFrameBridge,
    ensureDownloadManagerReady,
  } = options;

  const isMindvalleyHost = (() => {
    try {
      const host = String(window.location.hostname || "").toLowerCase();
      return host === "mindvalley.com" || host.endsWith(".mindvalley.com");
    } catch (_) {
      return false;
    }
  })();

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  const sendRuntimeMessage = (payload, timeoutMs = 3000) =>
    new Promise((resolve) => {
      let timeout = null;
      if (timeoutMs) {
        timeout = setTimeout(() => resolve({ success: false, error: "timeout" }), timeoutMs);
      }
      try {
        chrome.runtime.sendMessage(payload, (resp) => {
          if (timeout) clearTimeout(timeout);
          const err = chrome.runtime.lastError;
          if (err) {
            resolve({ success: false, error: err.message });
            return;
          }
          resolve(resp || { success: false, error: "No response" });
        });
      } catch (error) {
        if (timeout) clearTimeout(timeout);
        resolve({ success: false, error: error?.message || String(error) });
      }
    });

  const isSubtitleM3u8 = (url) =>
    /(\.webvtt\.m3u8|\.vtt\.m3u8|webvtt|subtitle|captions)/i.test(String(url || ""));

  const pickMindvalleyNetworkCandidate = (candidates = []) => {
    const origin = String(window.location.origin || "");
    const host = String(window.location.hostname || "");
    const isMindvalleyAssetsVariant = (url) =>
      /assets\.mindvalley\.com\/api\/v1\/assets\/[0-9a-f-]{36}\/h264_\d+p_\d+-(video|audio)\.m3u8(\?|$)/i.test(
        String(url || "")
      );
    const normalizeMindvalleyVariant = (url) => {
      try {
        const parsed = new URL(String(url || ""));
        const match = parsed.pathname.match(/^(.*)\/h264_\d+p_\d+-(video|audio)\.m3u8$/i);
        if (match) {
          parsed.pathname = `${match[1]}/main.m3u8`;
        }
        return parsed.toString();
      } catch (_) {
        return String(url || "");
      }
    };
    const hlsCandidates = candidates.filter((candidate) => {
      const url = String(candidate?.url || "");
      if (isSubtitleM3u8(url)) return false;
      const pageUrl = String(candidate?.pageUrl || "");
      const isHls =
        candidate?.format_type === "hls" ||
        candidate?.ext === "m3u8" ||
        /\.m3u8(\?|$)/i.test(url);
      if (!isHls) return false;
      if (!pageUrl) return true;
      return pageUrl.includes(origin) || pageUrl.includes(host) || pageUrl.includes("mindvalley.com");
    });
    if (!hlsCandidates.length) return null;

    // Newest first: the list is in arrival order and may still hold an earlier lesson's playlist.
    const pickByRegex = (list, regex) =>
      list
        .slice()
        .reverse()
        .find((candidate) => regex.test(String(candidate?.url || ""))) || null;
    const isOtfp = (url) => /otfp\.mindvalley\.com/i.test(String(url || ""));

    const filtered = hlsCandidates.filter((candidate) => !isMindvalleyAssetsVariant(candidate?.url));
    const variantFallbacks = hlsCandidates.filter((candidate) => isMindvalleyAssetsVariant(candidate?.url));
    const pickable = filtered.length ? filtered : variantFallbacks;
    if (!pickable.length) return null;

    const otfpCandidates = pickable.filter((candidate) => isOtfp(candidate?.url));
    const pickFrom = (list) =>
      pickByRegex(list, /\bmain\.m3u8(\?|$)/i) ||
      pickByRegex(list, /\bmaster\.m3u8(\?|$)/i) ||
      pickByRegex(list, /\bindex\.m3u8(\?|$)/i) ||
      list[list.length - 1];

    const picked = pickFrom(otfpCandidates) || pickFrom(pickable) || null;
    if (!picked) return null;
    return {
      ...picked,
      url: normalizeMindvalleyVariant(picked.url),
    };
  };

  const fetchMindvalleyM3u8FromNetwork = async () => {
    const resp = await sendRuntimeMessage({ action: "getNetworkCandidates" }, 2500);
    if (!resp?.success) return null;
    const candidates = resp?.candidates || resp?.data || [];
    const picked = pickMindvalleyNetworkCandidate(candidates);
    return picked?.url || null;
  };

  // Mindvalley only exposes the real HLS URL after playback starts (main.m3u8 in network).
  // Give it a bit longer so the popup doesn't have to be reopened.
  const safeFindFirstAvailableVideo = async () => {
    try {
      return await findFirstAvailableVideo?.();
    } catch (error) {
      console.warn("⚠️ Generic video detection failed:", error?.message || String(error));
      return null;
    }
  };

  const waitForMindvalleyVideo = async (maxAttempts = 30, delayMs = 400) => {
    if (!isMindvalleyHost || typeof findMindvalleyNativeVideo !== "function") return null;
    let lastNetworkSeed = 0;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let info = null;
      try {
        info = await findMindvalleyNativeVideo();
      } catch (error) {
        console.warn("⚠️ Mindvalley native detection failed:", error?.message || String(error));
      }
      if (info) return info;
      const now = Date.now();
      if (now - lastNetworkSeed > 1000) {
        lastNetworkSeed = now;
        const networkUrl = await fetchMindvalleyM3u8FromNetwork();
        if (networkUrl) {
          try {
            globalThis.__mindvalleyMainM3u8 = networkUrl;
            console.log("🎓 Mindvalley: seeded HLS from network candidates");
          } catch (_) {}
          try {
            info = await findMindvalleyNativeVideo();
          } catch (error) {
            console.warn("⚠️ Mindvalley native detection failed after network seed:", error?.message || String(error));
          }
          if (info) return info;
        }
      }
      await sleep(delayMs);
    }
    return null;
  };

  // =================================================================================
  // DOWNLOAD MANAGER INTEGRATION
  // =================================================================================
  let showDownloadProgress;
  let hideDownloadProgress;

  const ensureDownloadManagerCompatibility = async () => {
    const bridge = await ensureDownloadManagerReady?.();
    if (!bridge) return null;
    showDownloadProgress = bridge.showDownloadProgress;
    hideDownloadProgress = bridge.hideDownloadProgress;
    return bridge;
  };

  // =================================================================================
  // MESSAGE HANDLING
  // =================================================================================

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    // Support both request.action (legacy) and request.type (new)
    const messageType = request.action || request.type;
    console.log("📨 Content Script: Received message:", messageType);

    if (typeof messageType === "string" && messageType.startsWith("auth/")) {
      // Auth messages are handled in the service worker.
      return false;
    }

    if (messageType === "downloadVideo") {
      // Let the background script handle downloads without keeping this message channel open.
      return false;
    }

    (async () => {
      try {
        switch (messageType) {
          case "SERP_VIDEO_DEBUG_MESSAGE":
            try {
              const msg = String(request.message || "");
              if (msg) console.log(msg);
            } catch (_) {}
            sendResponse({ success: true });
            break;

          case "detectVideo": {
            let videoInfo = await safeFindFirstAvailableVideo();
            if (!videoInfo && isMindvalleyHost) {
              videoInfo = await waitForMindvalleyVideo();
            }
            if (videoInfo) {
              console.log("✅ Video detected:", videoInfo.platform);
              sendResponse({ success: true, videoInfo: videoInfo });
            } else {
              console.log("❌ No video detected");
              sendResponse({ success: false, error: "No video found" });
            }
            break;
          }

          case "showDownloadProgress":
            console.log("📥 Content Script: Received showDownloadProgress request:", request);
            
            // Ensure download manager is initialized before using it
            try {
              await ensureDownloadManagerCompatibility();
              // Do NOT force expansion on every progress tick; expansion is handled
              // once on download start via the manager's 'downloadAdded' event.
              
              // Show download progress in side panel
              if (showDownloadProgress) {
                await showDownloadProgress(
                  request.downloadId,
                  request.filename,
                  request.downloaded,
                  request.total,
                  request.progress,
                  request.status
                );
              } else {
                console.warn("⚠️ showDownloadProgress function not available after initialization");
              }
              
              sendResponse({ success: true });
            } catch (error) {
              console.error("❌ Failed to initialize download manager for showDownloadProgress:", error);
              sendResponse({ success: false, error: "Failed to initialize download manager" });
            }
            return true;

          case "findLoomEmbed":
            const loomEmbed = await findLoomEmbed?.();
            sendResponse(loomEmbed);
            break;

          case "findVimeoEmbed":
            const vimeoEmbed = await findVimeoEmbed?.();
            sendResponse(vimeoEmbed);
            break;

          case "ensurePlayerIframe": {
            try {
              const bridge = await ensureVimeoFrameBridge?.();
              const result = await bridge.ensureVimeoPlayerIframe(request.url);
              sendResponse(result);
            } catch (error) {
              sendResponse({ ok: false, error: error.message || String(error) });
            }
            return true;
          }

          case "fetchJSON": {
            try {
              const bridge = await ensureVimeoFrameBridge?.();
              const result = await bridge.fetchJson(request.url);
              sendResponse(result);
            } catch (error) {
              sendResponse({ success: false, error: error.message || String(error) });
            }
            return true;
          }

          case "fetchBinary": {
            try {
              const bridge = await ensureVimeoFrameBridge?.();
              const timeoutMs = request.timeoutMs || undefined;
              const result = await bridge.fetchBinary(request.url, timeoutMs);
              sendResponse(result);
            } catch (error) {
              sendResponse({ success: false, error: error.message || String(error) });
            }
            return true;
          }

          case "fetchSegmentBatch": {
            try {
              const bridge = await ensureVimeoFrameBridge?.();
              const timeoutMs = request.timeoutMs || undefined;
              const result = await bridge.fetchSegmentBatch(request.urls, timeoutMs);
              sendResponse(result);
            } catch (error) {
              sendResponse({ success: false, error: error.message || String(error) });
            }
            return true;
          }

          case "getPlayerConfig": {
            try {
              const bridge = await ensureVimeoFrameBridge?.();
              const result = bridge.getPlayerConfig();
              sendResponse(result);
            } catch (error) {
              sendResponse({ success: false, error: error.message || String(error) });
            }
            return true;
          }

          case "findMindvalleyNativeVideo":
            const mindvalleyNativeVideo = await findMindvalleyNativeVideo?.();
            if (mindvalleyNativeVideo) {
              sendResponse({ success: true, embedInfo: mindvalleyNativeVideo });
            } else {
              sendResponse({ success: false, embedInfo: null });
            }
            break;

          case "cancelHlsContentDownload":
            console.log("🚫 Content Script: Received HLS cancel request:", request.downloadId);
            try {
              const hlsDownloader = await ensureHlsContentDownloader?.();
              hlsDownloader?.cancelDownload(request.downloadId);
            } catch (error) {
              console.warn("⚠️ Failed to cancel HLS content download:", error);
            }
            sendResponse({ success: true });
            break;

          case "startHlsContentDownload":
            try {
              const hlsDownloader = await ensureHlsContentDownloader?.();
              await hlsDownloader.startDownload(request.m3u8Url, request.fileName);
              sendResponse({ success: true });
            } catch (error) {
              console.error("❌ Error in HLS content download:", error);
              sendResponse({ success: false, error: error.message });
            }
            break;

          case "extractMindvalleyVideoInfo":
            console.log("🔍 Content Script: Extracting Mindvalley video info");
            try {
              const skoolVideo = await findMindvalleyNativeVideo?.();
              if (skoolVideo) {
                console.log("✅ Found Mindvalley video info:", skoolVideo);
                sendResponse({ success: true, videoInfo: skoolVideo });
              } else {
                console.log("❌ No Mindvalley video found");
                sendResponse({ success: false, error: "No Mindvalley video found" });
              }
            } catch (error) {
              console.error("❌ Error Extracting Mindvalley video info:", error);
              sendResponse({ success: false, error: error.message });
            }
            break;

          case "getVideoInfo": {
            let videoInfoResult = await safeFindFirstAvailableVideo();
            if (!videoInfoResult && isMindvalleyHost) {
              videoInfoResult = await waitForMindvalleyVideo();
            }
            sendResponse({
              success: !!videoInfoResult,
              videoInfo: videoInfoResult,
              data: videoInfoResult,
            });
            break;
          }

          case "getVideoCandidates":
            const allCandidates = await findAllDetectedVideos?.();
            sendResponse({
              success: true,
              data: allCandidates,
            });
            break;

          case "getAllLoomEmbeds":
            const allLoomEmbeds = await findAllLoomEmbeds?.();
            sendResponse({
              success: true,
              data: allLoomEmbeds,
            });
            break;

          case "findYouTubeEmbed":
            const youtubeEmbed = await findYouTubeEmbed?.();
            sendResponse(youtubeEmbed);
            break;

          case "findWistiaEmbed":
            const wistiaEmbed = await findWistiaEmbed?.();
            sendResponse(wistiaEmbed);
            break;

          case "getAllMindvalleyNativeVideos":
            const allMindvalleyNativeVideos = await findAllMindvalleyNativeVideos?.();
            sendResponse(allMindvalleyNativeVideos);
            break;

          case "fetchThumbnail":
            console.log("🖼️ Content Script: Received fetchThumbnail request for:", request.url);
            fetchThumbnailFromContentScript?.(request.url)
              .then((result) => {
                console.log("🖼️ Content Script: Sending thumbnail response:", result.success ? "SUCCESS" : "FAILED");
                sendResponse(result);
              })
              .catch((error) => {
                console.error("❌ Content Script: Thumbnail fetch failed:", error);
                sendResponse({
                  success: false,
                  error: error.message || error,
                });
              });
            return true; // Keep message channel open for async response

          case "proxyAuthenticatedRequest":
            console.log("🔗 Content Script: Received proxyAuthenticatedRequest for:", request.url?.substring(0, 100) + "...");
            (async () => {
              const authFetch = await ensureAuthenticatedFetch?.();
              return authFetch(request.url, request.options);
            })()
              .then(async (response) => {
                const status = response.status;
                const statusText = response.statusText;
                let arrayBuffer = new ArrayBuffer(0);
                try { arrayBuffer = await response.arrayBuffer(); } catch (_) {}
                const size = arrayBuffer.byteLength || 0;
                if (!response.ok) {
                  console.warn("⚠️ Content Script: Proxied request non-OK:", status, statusText, "size:", size);
                  sendResponse({
                    success: false,
                    status,
                    statusText,
                    dataType: 'arrayBuffer',
                    data: arrayBuffer,
                    error: `HTTP ${status} ${statusText}`
                  });
                  return;
                }
                console.log("✅ Content Script: Proxied request OK:", status, statusText, "size:", size);
                // Include a type hint so the background can branch efficiently
                sendResponse({
                  success: true,
                  dataType: 'arrayBuffer',
                  data: arrayBuffer,
                  status,
                  statusText
                });
              })
              .catch((error) => {
                console.error("❌ Content Script: Proxied request failed:", error);
                sendResponse({
                  success: false,
                  error: error.message || error,
                });
              });
            return true; // Keep message channel open for async response

          default:
            console.log("❓ Unknown message type:", messageType);
            sendResponse({ success: false, error: "Unknown message type" });
        }
      } catch (error) {
        console.error("❌ Error handling message:", error);
        sendResponse({ success: false, error: error.message });
      }
    })();

    return true; // Keep message channel open for async response
  });

  // =================================================================================
  // DOWNLOAD STATUS SYNC (cross-tab)
  // =================================================================================

  console.log("📥 [SERP Video] Requesting current download status to sync across tabs");

  // Add a small delay to ensure background script is ready
  setTimeout(() => {
    chrome.runtime.sendMessage({
      action: "getQueueStatus"
    }, (response) => {
      if (response && response.activeDownloads && response.activeDownloads.length > 0) {
        console.log(`📊 [SERP Video] Found ${response.activeDownloads.length} active downloads to sync`);

        ensureDownloadManagerCompatibility().then(() => {
          response.activeDownloads.forEach(async (download) => {
            if (showDownloadProgress) {
              await showDownloadProgress(
                download.id,
                download.title || "Active Download",
                0, // downloaded bytes (not applicable)
                0, // total bytes (not applicable)
                download.percentage,
                download.status
              );
            }
          });
        }).catch(error => {
          console.error("❌ Failed to initialize download manager for cross-tab sync:", error);
        });
      } else {
        console.log("📊 [SERP Video] No active downloads found or response structure issue");
      }
    });
  }, 2000);

  // Keep panel in sync when tab becomes visible again (e.g., after tab switch)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    try {
      chrome.runtime.sendMessage({ action: 'getQueueStatus' }, (response) => {
        if (!response || !response.success) return;
        ensureDownloadManagerCompatibility().then(async () => {
          // Diff-based sync to remove stale items and update/add current ones
          try {
            const mgr = window.globalDownloadManager;
            if (mgr) {
              const current = mgr.getAllDownloads();
              const currentIds = new Set(Array.from(current.keys()));
              const live = Array.isArray(response.activeDownloads) ? response.activeDownloads : [];
              const liveIds = new Set(live.map(d => d.id));

              // Remove stale items not present anymore
              for (const id of currentIds) {
                if (!liveIds.has(id)) {
                  mgr.removeDownloadItem(id);
                }
              }

              // Upsert all live items
              if (showDownloadProgress) {
                for (const d of live) {
                  await showDownloadProgress(
                    d.id,
                    d.title || 'Active Download',
                    0,
                    0,
                    d.percentage,
                    d.status
                  );
                }
              }
            }
          } catch (e) {}
        }).catch(() => {});
      });
    } catch (_) {}
  });

  // Optional: react to background state changes via storage to keep cross-tab UI fresh
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      // Avoid duplicating updates: the download manager state already listens to storage changes
      // Enable this push bridge only if explicitly requested
      if (typeof window !== 'undefined' && window.__dm_enable_storage_push === true) {
        if (area !== 'local' || !changes.downloadManagerGlobalState) return;
        const newState = changes.downloadManagerGlobalState.newValue;
        if (!newState || !newState.downloads) return;
        ensureDownloadManagerCompatibility().then(async () => {
          if (!showDownloadProgress) return;
          for (const id of Object.keys(newState.downloads)) {
            const d = newState.downloads[id];
            await showDownloadProgress(
              d.id || id,
              d.filename || 'Download',
              d.downloaded || 0,
              d.total || 0,
              d.progress || 0,
              d.status || ''
            );
          }
        }).catch(() => {});
      }
    });
  } catch (_) {}

  return { ensureDownloadManagerCompatibility };
}
