import { LoomHandler } from "../handlers/loom-handler.js";
import { SkoolHandler } from "../handlers/skool-handler.js";
import { VimeoHandler } from "../handlers/vimeo-handler.js";
import { WistiaHandler } from "../handlers/wistia-handler.js";
import { YouTubeHandler } from "../handlers/youtube-handler.js";

export function createHandlerFactory({
  offscreenManager,
  downloadTaskRegistry,
  updateGlobalDownloadState,
  sendProgressToPopup,
  sendDownloadComplete,
  sendDownloadError,
  sendDownloadCancelled,
  getDownloadSaveAs,
  downloadFile,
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
}) {
  async function safeCreateOffscreenDocument() {
    if (offscreenManager.getState().offscreenBusy) {
      return await offscreenManager.createOffscreenDocument();
    }

    return await offscreenManager.queueOffscreenProcessing(async () => {
      await offscreenManager.createOffscreenDocument();
      return;
    });
  }

  const baseUtils = {
    createOffscreenDocument: safeCreateOffscreenDocument,
    safeCreateOffscreenDocument: safeCreateOffscreenDocument,
    closeOffscreenDocument: offscreenManager.closeOffscreenDocument,
    queueOffscreenProcessing: offscreenManager.queueOffscreenProcessing,
    sendProgressToPopup,
    sendDownloadComplete,
    sendDownloadError,
    sendDownloadCancelled,
    getDownloadSaveAs,
    downloadFile,
    sanitizeFileName,
    uuidv4,
    set,
    get,
    remove,
    addActiveDownloadId: (chromeDownloadId, downloadId = null) => {
      if (!chromeDownloadId) return;
      const targetId = downloadId || null;
      if (!targetId) {
        return;
      }
      downloadTaskRegistry.attachChromeDownload(targetId, chromeDownloadId);
    },
    deleteActiveDownloadId: (chromeDownloadId) => {
      if (!chromeDownloadId) return;
      downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
    },
    clearActiveDownloadIds: () => {
      for (const chromeId of downloadTaskRegistry.getTrackedChromeDownloadIds()) {
        downloadTaskRegistry.detachChromeDownload(chromeId);
      }
    },
    updateDownloadTitle: async (downloadId, newTitle) => {
      try {
        if (!downloadId || !newTitle) return;
        const entry = downloadTaskRegistry.get(downloadId);
        if (entry && entry.videoInfo) {
          entry.videoInfo = { ...entry.videoInfo, title: newTitle };
          entry.filename = newTitle;
          if (entry.progress) {
            entry.progress.title = newTitle;
          }
        }
        await updateGlobalDownloadState(downloadId, { filename: newTitle });
      } catch (_) {}
    },
    fetchTextWithAuth,
  };

  function createIsolatedUtils(downloadId) {
    let downloadSpecificState = {
      offscreenCreated: false,
      activeDownloads: 1,
      downloadCancelled: false,
      currentDownloadProgress: { percentage: 0, status: "", speed: "" },
    };

    return {
      ...baseUtils,
      currentDownloadId: downloadId,
      addActiveDownloadId: (chromeDownloadId) =>
        baseUtils.addActiveDownloadId(chromeDownloadId, downloadId),
      deleteActiveDownloadId: (chromeDownloadId) => baseUtils.deleteActiveDownloadId(chromeDownloadId),
      clearActiveDownloadIds: () => baseUtils.clearActiveDownloadIds(),
      sendProgressToPopup: (percentage, status, speed = "", id = undefined) => {
        const effectiveId = id !== undefined && id !== null ? id : downloadId;
        return sendProgressToPopup(percentage, status, speed, effectiveId);
      },
      getGlobalState: () => ({
        ...downloadSpecificState,
        downloadCancelled: downloadSpecificState.downloadCancelled,
        activeDownloadIds: downloadTaskRegistry.getTrackedChromeDownloadIds(),
        activeDownloadCount: downloadTaskRegistry.getActiveCount(),
        offscreenBusy: offscreenManager.getState().offscreenBusy,
        offscreenQueueLength: offscreenManager.getState().offscreenQueueLength,
      }),
      setGlobalState: (updates) => {
        if ("offscreenCreated" in updates) {
          downloadSpecificState.offscreenCreated = updates.offscreenCreated;
        }
        if ("activeDownloads" in updates) {
          downloadSpecificState.activeDownloads = updates.activeDownloads;
        }
        if ("downloadCancelled" in updates) {
          downloadSpecificState.downloadCancelled = updates.downloadCancelled;
        }
        if ("currentDownloadProgress" in updates) {
          downloadSpecificState.currentDownloadProgress = updates.currentDownloadProgress;
        }
      },
      attachAbortSignal: (signal) => {
        try {
          if (signal) {
            downloadSpecificState.downloadCancelled = signal.aborted || false;
            signal.addEventListener("abort", () => {
              downloadSpecificState.downloadCancelled = true;
            });
          }
        } catch (_) {}
      },
    };
  }

  class GenericHandler {
    constructor(utils) {
      this.utils = utils;
      this.loomHandler = new LoomHandler(utils);
    }

    async downloadVideo(videoInfo = {}, abortSignal = null) {
      const selected = videoInfo.selectedFormat || {};
      const url = selected.url || videoInfo.url;
      if (!url) {
        throw new Error("No video URL provided");
      }

      const extHint = String(selected.ext || selected.format_type || "").toLowerCase();
      const isHls = extHint === "m3u8" || extHint === "hls" || String(url).includes(".m3u8");
      const isDash = extHint === "mpd" || extHint === "dash" || String(url).includes(".mpd");
      const titleBase = this.utils
        .sanitizeFileName(videoInfo.title || "video")
        // Avoid `something.m3u8.mp4` when the title already includes a playlist extension.
        .replace(/\.(m3u8|mpd)$/i, "");
      const urlExtMatch = String(url).match(/\.(mp4|webm|mov|mkv|mp3)(\?|$)/i);
      const resolvedExt = (selected.ext || (urlExtMatch ? urlExtMatch[1] : null) || "mp4").toLowerCase();
      const outputExt = isHls || isDash ? "mp4" : resolvedExt;
      const fileName = `${titleBase}.${outputExt}`;
      const downloadId = this.utils.currentDownloadId;
      const segmentQuery = selected._fragmentQuery || selected.segmentQuery || null;
      const keyQuery = selected._keyQuery || selected.keyQuery || null;
      const fetchHint = selected.fetchHint || selected.fetch || null;
      const preferredHeight = Number(selected.preferredHeight || selected.height || 0) || null;
      const tabId = videoInfo?._tabId ?? null;
      const hlsOptions =
        segmentQuery || tabId != null || preferredHeight != null || fetchHint
          ? {
              ...(segmentQuery ? { segmentQuery } : {}),
              ...(tabId != null ? { tabId } : {}),
              ...(preferredHeight != null ? { preferredHeight } : {}),
              ...(fetchHint ? { fetchHint } : {}),
            }
          : null;

      if (isHls) {
        if (keyQuery) {
          console.warn("⚠️ Encrypted HLS detected, but ffmpeg processing is disabled. Falling back to HLS segments.");
        }
        return this.loomHandler.downloadHLS(url, fileName, false, videoInfo, downloadId, hlsOptions);
      }
      if (isDash) {
        return this.loomHandler.downloadDASH(url, fileName, false, videoInfo, downloadId);
      }

      return this.utils.downloadFile(url, fileName, downloadId, abortSignal);
    }
  }

  class VimeoPlaylistHandler {
    constructor(utils) {
      this.utils = utils;
      this.loomHandler = new LoomHandler(utils);
    }

    async downloadVideo(videoInfo = {}) {
      const selected = videoInfo?.selectedFormat || {};
      const playlistUrl = selected.url || videoInfo.url;
      if (!playlistUrl) {
        throw new Error("No playlist JSON URL provided");
      }

      const downloadId = this.utils.currentDownloadId;
      this.utils.sendProgressToPopup(5, "Preparing Vimeo download...", "", downloadId);

      let text = null;
      const tabId = videoInfo?._tabId ?? null;
      if (tabId != null) {
        try {
          text = await fetchTextWithAuth(tabId, playlistUrl);
        } catch (_) {}
      }
      if (!text) {
        const resp = await fetch(playlistUrl, { credentials: "omit" });
        if (!resp.ok) {
          throw new Error(`Failed to fetch playlist JSON: ${resp.status}`);
        }
        text = await resp.text();
      }

      const data = safeJsonParse(text);
      if (!data) {
        throw new Error("Unable to parse playlist JSON");
      }

      const { videoTracks, audioTracks, playlistBase } = extractPlaylistTracks(data, playlistUrl);
      if (!Array.isArray(videoTracks) || videoTracks.length === 0) {
        throw new Error("Playlist JSON did not include video tracks");
      }

      const videoTrack = selectPlaylistTrack(videoTracks, selected);
      const audioTrack = pickBestPlaylistTrack(audioTracks);

      const videoSegments = buildPlaylistSegments(videoTrack, "video", playlistBase);
      const audioSegments = audioTrack ? buildPlaylistSegments(audioTrack, "audio", playlistBase) : [];

      if (videoTrack?.duration && !videoInfo.duration) {
        videoInfo.duration = Number(videoTrack.duration) || videoInfo.duration;
      }

      const fileName = `${this.utils.sanitizeFileName(videoInfo.title || "video")}.mp4`;

      if (audioSegments.length > 0) {
        await this.loomHandler.downloadDASHSegments(
          audioSegments,
          videoSegments,
          fileName,
          false,
          videoInfo,
          null,
          playlistUrl,
          downloadId
        );
        return;
      }

      await this.loomHandler.downloadHLSSegments(videoSegments, fileName, videoInfo, downloadId);
    }
  }

  function createHandlerForDownload(platform, downloadId) {
    const isolatedUtils = createIsolatedUtils(downloadId);

    switch (platform.toLowerCase()) {
      case "generic":
        return new GenericHandler(isolatedUtils);
      case "vimeoplaylist":
        return new VimeoPlaylistHandler(isolatedUtils);
      case "loom":
        return new LoomHandler(isolatedUtils);
      case "skool":
        return new SkoolHandler(isolatedUtils);
      case "vimeo":
        return new VimeoHandler(isolatedUtils);
      case "wistia":
        return new WistiaHandler(isolatedUtils);
      case "youtube":
        return new YouTubeHandler(isolatedUtils);
      default:
        throw new Error(`Unknown platform: ${platform}`);
    }
  }

  const sharedUtils = {
    ...baseUtils,
    getGlobalState: () => ({
      offscreenCreated: offscreenManager.getState().offscreenCreated,
      activeDownloads: downloadTaskRegistry.getActiveCount(),
      downloadCancelled: false,
      activeDownloadIds: downloadTaskRegistry.getTrackedChromeDownloadIds(),
      currentDownloadProgress: getCurrentProgress(),
      offscreenBusy: offscreenManager.getState().offscreenBusy,
      offscreenQueueLength: offscreenManager.getState().offscreenQueueLength,
    }),
    setGlobalState: (updates) => {
      if ("offscreenCreated" in updates) {
        offscreenManager.setCreated(updates.offscreenCreated);
      }
      if ("currentDownloadProgress" in updates) {
        setCurrentProgress(updates.currentDownloadProgress);
      }
    },
  };

  const loomHandler = new LoomHandler(sharedUtils);
  const skoolHandler = new SkoolHandler(sharedUtils);
  const vimeoHandler = new VimeoHandler(sharedUtils);
  const wistiaHandler = new WistiaHandler(sharedUtils);
  const youtubeHandler = new YouTubeHandler(sharedUtils);

  return {
    createHandlerForDownload,
    sharedHandlers: {
      loomHandler,
      skoolHandler,
      vimeoHandler,
      wistiaHandler,
      youtubeHandler,
    },
    sharedUtils,
    baseUtils,
  };
}
