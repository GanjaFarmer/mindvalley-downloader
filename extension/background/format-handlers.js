import { classifyCandidate } from "./network-candidates.js";

export function createFormatHandlers({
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
}) {
  function inferPlatform(videoInfo = {}) {
    const platform = canonicalizePlatformLabel(videoInfo.platform);
    if (platform) return platform;

    const url = String(videoInfo.url || "");
    const inferred = inferProviderLabelFromUrl(url);
    if (inferred) return canonicalizePlatformLabel(inferred);

    if (String(videoInfo.format_type || "").toLowerCase() === "playlist_json") return "Vimeo";
    if (videoInfo.format_type || videoInfo.ext) return "Generic";
    return "";
  }

  const isMindvalleyUrl = (value) => /mindvalley/i.test(String(value || ""));
  const isMindvalleySubtitle = (value) =>
    /(\.webvtt\.m3u8|\.vtt\.m3u8|webvtt|subtitle|captions)/i.test(String(value || ""));
  const isMindvalleyCandidate = (candidate) =>
    (isMindvalleyUrl(candidate?.url) || isMindvalleyUrl(candidate?.pageUrl)) &&
    !isMindvalleySubtitle(candidate?.url);
  const isMindvalleyMain = (value) => /\/main\.m3u8(\?|$)/i.test(String(value || ""));

  const normalizePageUrl = (value) => {
    try {
      const u = new URL(String(value || ""));
      u.hash = "";
      return u.toString();
    } catch (_) {
      return String(value || "");
    }
  };

  const parseMindvalleyVariantFromUrl = (url) => {
    const value = String(url || "");
    // Common Mindvalley naming:
    //  - .../h264_1080p_2900-video.m3u8
    //  - .../h264_1080p_2900-audio.m3u8
    const m = value.match(/(?:^|\/)(?:h264|avc|hevc)_(\d{3,4})p_(\d+)-(video|audio)\.m3u8(\?|$)/i);
    if (!m) return null;
    return {
      height: Number(m[1]) || null,
      bitrate: Number(m[2]) || null,
      kind: String(m[3] || "").toLowerCase(),
    };
  };

  const normalizeMindvalleyManifestUrl = (rawUrl) => {
    try {
      const u = new URL(String(rawUrl || ""));
      const m = u.pathname.match(/^(.*)\/h264_\d+p_\d+-(video|audio)\.m3u8$/i);
      if (m) {
        u.pathname = `${m[1]}/main.m3u8`;
        return u.toString();
      }
      return u.toString();
    } catch (_) {
      return String(rawUrl || "");
    }
  };

  const dedupeFormats = (formats = []) => {
    const byUrl = new Map();
    for (const f of formats) {
      if (!f?.url) continue;
      const key = String(f.url);
      const existing = byUrl.get(key);
      if (!existing) {
        byUrl.set(key, f);
        continue;
      }
      // Keep the "best" one if duplicates show up (e.g. same URL with different inferred fields)
      const score = (x) => (Number(x.height || 0) * 1_000_000) + Number(x.bandwidth || x.bitrate || 0);
      if (score(f) > score(existing)) byUrl.set(key, f);
    }
    return Array.from(byUrl.values());
  };

  const buildMindvalleyQualityOptions = (items = []) => {
    // items: [{height, bandwidth, width, url?}]
    const byHeight = new Map();
    for (const item of items) {
      const height = Number(item?.height || 0) || 0;
      if (!height) continue;
      const bandwidth = Number(item?.bandwidth || item?.bitrate || 0) || 0;
      const existing = byHeight.get(height);
      if (!existing || bandwidth > (Number(existing.bandwidth || 0) || 0)) {
        byHeight.set(height, { height, bandwidth });
      }
    }
    return Array.from(byHeight.values()).sort((a, b) => {
      const dh = b.height - a.height;
      if (dh) return dh;
      return (b.bandwidth || 0) - (a.bandwidth || 0);
    });
  };

  function buildMindvalleyFormatsFromNetwork(videoInfo = {}, tabId) {
    if (tabId == null) return [];
    const pageUrl = normalizePageUrl(videoInfo.pageUrl || videoInfo.url || "");
    const pageHost = (() => {
      try {
        return new URL(pageUrl).hostname;
      } catch (_) {
        return "";
      }
    })();
    const isMindvalleyPage = /mindvalley\.com$/i.test(pageHost) || /mindvalley\.com/i.test(pageUrl);
    const candidates = networkTracker
      .getCandidates(tabId)
      .filter((candidate) => candidate?.format_type === "hls" && isMindvalleyCandidate(candidate))
      .filter((candidate) => {
        const candPage = normalizePageUrl(candidate?.pageUrl || "");
        if (!pageUrl || !candPage) return true;
        // Mindvalley can initiate HLS fetches from a different subdomain (otfp/assets).
        if (isMindvalleyPage && /mindvalley\.com/i.test(candPage)) return true;
        // Otherwise, only keep candidates that were initiated by the current page to avoid stale qualities.
        return candPage.startsWith(pageUrl);
      });

    const variants = [];
    for (const candidate of candidates) {
      const parsed = parseMindvalleyVariantFromUrl(candidate.url);
      if (!parsed) continue;
      if (parsed.kind !== "video") continue;
      variants.push({
        height: parsed.height,
        bandwidth: parsed.bitrate,
      });
    }

    const unique = buildMindvalleyQualityOptions(variants);

    // IMPORTANT: For Mindvalley, do not use the variant URL directly. Some variants are not fetchable
    // (404/cors) without extra headers/tokens. Instead, keep the base/master URL and pass a preference
    // to the HLS handler, which will pick the right variant from the master playlist.
    const baseUrl = String(videoInfo.url || "");
    return unique.map((v) => ({
      url: baseUrl,
      ext: "m3u8",
      format_type: "hls",
      format_id: v.height ? `${v.height}p` : "hls",
      height: v.height,
      bandwidth: v.bandwidth,
      preferredHeight: v.height,
      preferredBandwidth: v.bandwidth,
      fetchHint: "network",
      source: "network_candidates",
    }));
  }

  function pickMindvalleyHlsCandidate(videoInfo, tabId) {
    const url = String(videoInfo?.url || "");
    if (isMindvalleyMain(url) && isMindvalleyUrl(url)) {
      // If the detector already captured the fully-qualified manifest URL (with query params),
      // don't override it (unless it's the assets host). But when the URL is missing its query,
      // prefer the network-observed one.
      try {
        const hasQuery = new URL(url).search;
        const isAssetsHost = /assets\.mindvalley\.com/i.test(url);
        if (hasQuery && !isAssetsHost) return null;
      } catch (_) {}
    }
    if (tabId == null) return null;
    const pageUrl = normalizePageUrl(videoInfo?.pageUrl || "");
    const pageHost = (() => {
      try {
        return new URL(pageUrl).hostname;
      } catch (_) {
        return "";
      }
    })();
    const isMindvalleyPage = /mindvalley\.com$/i.test(pageHost) || /mindvalley\.com/i.test(pageUrl);
    const candidates = networkTracker
      .getCandidates(tabId)
      .filter((candidate) => candidate?.format_type === "hls" && isMindvalleyCandidate(candidate))
      .filter((candidate) => {
        const candPage = normalizePageUrl(candidate?.pageUrl || "");
        if (!pageUrl || !candPage) return true;
        if (isMindvalleyPage && /mindvalley\.com/i.test(candPage)) return true;
        return candPage.startsWith(pageUrl);
      });
    if (!candidates.length) return null;
    const scoreCandidate = (candidate) => {
      const value = String(candidate?.url || "");
      let score = 0;
      if (/otfp\.mindvalley\.com/i.test(value)) score += 50;
      if (/assets\.mindvalley\.com/i.test(value)) score += 20;
      if (isMindvalleyMain(value)) score += 10;
      try {
        if (new URL(value).search) score += 5;
      } catch (_) {}
      return score;
    };
    // Equal scores: the newest request wins (an earlier lesson in the same tab must not, conv_99af6d44).
    const candidateTime = (candidate) => (typeof candidate?.ts === "number" ? candidate.ts : 0);
    const sorted = candidates
      .slice()
      .reverse()
      .sort((a, b) => scoreCandidate(b) - scoreCandidate(a) || candidateTime(b) - candidateTime(a));
    return sorted[0] || null;
  }

  function mapVimeoFiles(files = []) {
    return files
      .map((file, index) => {
        const url = file?.link || file?.url;
        if (!url) return null;
        const height = Number(file?.height) || null;
        const width = Number(file?.width) || null;
        const ext = file?.extension || "mp4";
        const formatId =
          file?.quality ||
          file?.public_name ||
          file?.rendition ||
          (height ? `${height}p` : `quality_${index}`);

        return {
          url,
          ext,
          format_type: "mp4",
          format_id: formatId,
          height,
          width,
        };
      })
      .filter(Boolean);
  }

  async function getVimeoFormatsFromPlaylistJson(candidate, videoInfo = {}, tabId = null) {
    const url = candidate?.url || videoInfo?.url;
    if (!url) throw new Error("No playlist JSON URL provided");

    let text = null;
    if (tabId != null) {
      try {
        text = await fetchTextWithAuth(tabId, url);
      } catch (_) {}
    }
    if (!text) {
      const resp = await fetch(url, { credentials: "omit" });
      if (!resp.ok) throw new Error(`Failed to fetch playlist JSON: ${resp.status}`);
      text = await resp.text();
    }

    const data = safeJsonParse(text);
    let formats = [];
    if (data) {
      const { videoTracks } = extractPlaylistTracks(data, url);
      if (Array.isArray(videoTracks) && videoTracks.length) {
        formats = buildPlaylistFormats(videoTracks, url);
      }
    }

    if (!formats.length) {
      formats = [
        {
          url,
          ext: "json",
          format_type: "playlist_json",
          format_id: "playlist",
        },
      ];
    }

    return {
      formats,
      apiTitle: videoInfo.title,
      apiThumbnail: videoInfo.thumbnail,
      apiDuration: videoInfo.duration,
      apiMeta: { ...videoInfo, playlistUrl: url },
    };
  }

  async function getVimeoFormats(videoInfo, tabId = null) {
    const info = await vimeoHandler.extractInfo(videoInfo.url);
    if (!info) {
      return {
        formats: [],
        apiTitle: videoInfo?.title,
        apiThumbnail: videoInfo?.thumbnail,
        apiDuration: videoInfo?.duration,
        apiMeta: null,
      };
    }
    let formats = mapVimeoFiles(info.files || []);
    if (!formats.length && Array.isArray(info.download)) {
      formats = info.download
        .map((file, index) => ({
          url: file?.link || file?.url,
          ext: file?.extension || "mp4",
          format_type: "mp4",
          format_id: file?.quality || `download_${index}`,
          height: file?.height || null,
          width: file?.width || null,
        }))
        .filter((format) => format.url);
    }
    if (!formats.length) {
      const streamUrls = extractVimeoStreamUrls(info.config);
      const rawHlsUrl = info.hlsUrl || streamUrls.hlsUrl;
      const playlistUrl =
        info.playlistJsonUrl ||
        streamUrls.playlistJsonUrl ||
        (rawHlsUrl && /(playlist|master)\.json/i.test(rawHlsUrl) ? rawHlsUrl : null);
      const hlsUrl = playlistUrl ? null : rawHlsUrl;
      const dashUrl = info.dashUrl || streamUrls.dashUrl;
      const streamFormats = [];
      if (playlistUrl) {
        streamFormats.push({
          url: playlistUrl,
          ext: "json",
          format_type: "playlist_json",
          format_id: "playlist",
        });
      }
      if (hlsUrl) {
        streamFormats.push({
          url: hlsUrl,
          ext: "m3u8",
          format_type: "hls",
          format_id: "hls",
        });
      }
      if (dashUrl) {
        streamFormats.push({
          url: dashUrl,
          ext: "mpd",
          format_type: "dash",
          format_id: "dash",
        });
      }
      if (streamFormats.length) {
        formats = streamFormats;
      }
    }

    return {
      formats,
      apiTitle: info.title,
      apiThumbnail: info.thumbnail,
      apiDuration: info.duration,
      apiMeta: info,
    };
  }

  async function getWistiaFormats(videoInfo) {
    let info = videoInfo;
    if (!Array.isArray(info.formats) || info.formats.length === 0) {
      info = await new Promise((resolve, reject) => {
        wistiaHandler.extractVideoInfo({ url: videoInfo.url }, null, (resp) => {
          if (resp?.success && resp.videoInfo) {
            resolve(resp.videoInfo);
          } else {
            reject(new Error(resp?.error || "Unable to load Wistia formats"));
          }
        });
      });
    }

    const formats = (info.formats || info.files || [])
      .map((format, index) => ({
        url: format?.url,
        ext: format?.ext || "mp4",
        format_type: format?.format_type || "mp4",
        format_id: format?.format_id || format?.quality || `wistia_${index}`,
        height: format?.height || null,
        width: format?.width || null,
      }))
      .filter((format) => format.url);

    return {
      formats,
      apiTitle: info.title,
      apiThumbnail: info.thumbnail,
      apiDuration: info.duration,
      apiMeta: info,
    };
  }

  async function getYouTubeFormats(videoInfo) {
    const info = Array.isArray(videoInfo.formats)
      ? videoInfo
      : await youtubeHandler.client.extract(videoInfo.url);

    const formats = (info.formats || [])
      .filter((format) => format?.url && format?.hasVideo)
      .map((format) => ({
        url: format.url,
        ext: format.container || "mp4",
        format_type: format.hasVideo && format.hasAudio ? "mp4" : "video",
        format_id: format.qualityLabel || String(format.itag || ""),
        height: format.height || null,
        width: format.width || null,
        hasAudio: !!format.hasAudio,
        hasVideo: !!format.hasVideo,
        itag: format.itag,
      }))
      .sort((a, b) => {
        const aCombined = a.hasAudio && a.hasVideo;
        const bCombined = b.hasAudio && b.hasVideo;
        if (aCombined !== bCombined) return aCombined ? -1 : 1;
        return Number(b.height || 0) - Number(a.height || 0);
      });

    return {
      formats,
      apiTitle: info.title,
      apiThumbnail: info.thumbnail || info.thumbnails?.[0]?.url,
      apiDuration: info.duration,
      apiMeta: info,
    };
  }

  async function getLoomFormats(videoInfo) {
    let info = videoInfo;
    if (!info.title) {
      try {
        info = await loomHandler.extractInfo(videoInfo.url);
      } catch (_) {}
    }
    return {
      formats: [
        {
          url: videoInfo.url,
          ext: "mp4",
          format_type: "auto",
          format_id: "auto",
        },
      ],
      apiTitle: info?.title,
      apiDuration: info?.duration,
      apiThumbnail: info?.thumbnail,
      apiMeta: info,
    };
  }

  async function getSkoolFormats(videoInfo) {
    return {
      formats: [
        {
          url: videoInfo.url,
          ext: "m3u8",
          format_type: "auto",
          format_id: "auto",
        },
      ],
      apiTitle: videoInfo?.title,
      apiDuration: videoInfo?.duration,
      apiThumbnail: videoInfo?.thumbnail,
      apiMeta: videoInfo,
    };
  }

  async function getGenericFormats(videoInfo, tabId) {
    const url = videoInfo.url;
    if (!url) {
      throw new Error("No URL provided");
    }
    const classification = videoInfo.format_type
      ? { format_type: videoInfo.format_type, ext: videoInfo.ext || videoInfo.format_type }
      : classifyCandidate(url, videoInfo.contentType);

    if (!classification) {
      throw new Error("Unknown media type");
    }

    if (classification.format_type === "playlist_json") {
      return {
        formats: [
          {
            url,
            ext: "json",
            format_type: "playlist_json",
            format_id: "playlist",
          },
        ],
      };
    }

    if (classification.format_type === "hls") {
      let formats = [];
      if (!tabId) {
        formats = [
          {
            url,
            ext: "m3u8",
            format_type: "hls",
            format_id: "auto",
          },
        ];
        return { formats };
      }
      try {
        const manifestText = await fetchTextWithAuth(tabId, url);
        const variants = parseHlsVariants(manifestText, url);
        formats = variants.map((variant, index) => ({
          url: variant.url,
          ext: "m3u8",
          format_type: "hls",
          format_id: variant.height ? `${variant.height}p` : `hls_${index}`,
          height: variant.height || null,
          width: variant.width || null,
          bandwidth: variant.bandwidth || null,
          fetchHint: "manifest",
        }));
        formats = dedupeFormats(formats);
      } catch (_) {}

      if (!formats.length) {
        formats = [
          {
            url,
            ext: "m3u8",
            format_type: "hls",
            format_id: "auto",
          },
        ];
      }

      return { formats };
    }

    if (classification.format_type === "dash") {
      return {
        formats: [
          {
            url,
            ext: "mpd",
            format_type: "dash",
            format_id: "auto",
          },
        ],
      };
    }

    return {
      formats: [
        {
          url,
          ext: classification.ext || "mp4",
          format_type: classification.format_type || "mp4",
          format_id: classification.ext || classification.format_type || "mp4",
        },
      ],
    };
  }

  async function handleGetVideoFormats(request, sender, sendResponse) {
    const tabId = request?.tabId ?? sender?.tab?.id ?? (await getActiveTabId());
    const videoInfo = request?.videoInfo || {};
    try {
      const platform = inferPlatform(videoInfo).toLowerCase();
      let result = null;
      if (platform === "vimeo") {
        result = await getVimeoFormats(videoInfo, tabId);
        if ((!result || !Array.isArray(result.formats) || result.formats.length === 0) && tabId != null) {
          const networkCandidates = networkTracker.getCandidates(tabId);
          const playlistCandidate = networkCandidates.find(
            (candidate) => candidate.format_type === "playlist_json"
          );
          if (playlistCandidate) {
            result = await getVimeoFormatsFromPlaylistJson(playlistCandidate, videoInfo, tabId);
          } else {
            const fallbackCandidate = networkCandidates.find(
              (candidate) =>
                candidate.format_type === "hls" ||
                candidate.format_type === "mp4" ||
                candidate.format_type === "dash"
            );
            if (fallbackCandidate) {
              result = await getGenericFormats(fallbackCandidate, tabId);
              result.apiTitle = videoInfo.title || result.apiTitle;
              result.apiThumbnail = videoInfo.thumbnail || result.apiThumbnail;
              result.apiDuration = videoInfo.duration || result.apiDuration;
              result.apiMeta = { ...videoInfo, fallback: "network" };
            }
          }
        }
      } else if (platform === "youtube") {
        let youtubeError = null;
        try {
          result = await getYouTubeFormats(videoInfo);
        } catch (error) {
          youtubeError = error;
          result = null;
        }
        if ((!result || !Array.isArray(result.formats) || result.formats.length === 0) && tabId != null) {
          const networkCandidates = networkTracker.getCandidates(tabId);
          const fallbackCandidate = networkCandidates.find(
            (candidate) =>
              candidate.format_type === "hls" ||
              candidate.format_type === "mp4" ||
              candidate.format_type === "dash"
          );
          if (fallbackCandidate) {
            result = await getGenericFormats(fallbackCandidate, tabId);
            result.apiTitle = videoInfo.title || result.apiTitle;
            result.apiThumbnail = videoInfo.thumbnail || result.apiThumbnail;
            result.apiDuration = videoInfo.duration || result.apiDuration;
            result.apiMeta = { ...videoInfo, fallback: "network", error: youtubeError?.message || null };
          }
        }
      } else if (platform === "wistia") {
        result = await getWistiaFormats(videoInfo);
      } else if (platform === "sprout") {
        let sproutError = null;
        try {
          result = await getSproutFormats(videoInfo, tabId, { sendTabMessage, logger });
        } catch (error) {
          sproutError = error;
          result = null;
        }
        if ((!result || !Array.isArray(result.formats) || result.formats.length === 0) && tabId != null) {
          const networkCandidates = networkTracker.getCandidates(tabId);
          const fallbackCandidate = networkCandidates.find(
            (candidate) =>
              candidate.format_type === "hls" ||
              candidate.format_type === "mp4" ||
              candidate.format_type === "dash"
          );
          if (fallbackCandidate) {
            result = await getGenericFormats(fallbackCandidate, tabId);
            result.apiTitle = videoInfo.title || result.apiTitle;
            result.apiThumbnail = videoInfo.thumbnail || result.apiThumbnail;
            result.apiDuration = videoInfo.duration || result.apiDuration;
            result.apiMeta = { ...videoInfo, fallback: "network", error: sproutError?.message || null };
          }
        }
      } else if (platform === "loom") {
        result = await getLoomFormats(videoInfo);
      } else if (platform === "mindvalley") {
        const directFormatType = String(videoInfo.format_type || "").toLowerCase();
        const directExt = String(videoInfo.ext || "").toLowerCase();
        // Direct progressive files (MP3 audio, or an MP4/WebM/MOV video file) are not HLS playlists.
        const isDirectFile =
          directFormatType === "audio" || directExt === "mp3" ||
          (directFormatType === "mp4" && /^(mp4|m4v|webm|mov)$/.test(directExt));
        if (isDirectFile) {
          result = await getGenericFormats(videoInfo, tabId);
          result.apiTitle = videoInfo.title || result.apiTitle;
          result.apiThumbnail = videoInfo.thumbnail || result.apiThumbnail;
          result.apiDuration = videoInfo.duration || result.apiDuration;
          sendResponse?.({ success: true, ...result });
          return;
        }
        const preferred = pickMindvalleyHlsCandidate(videoInfo, tabId);
        const baseUrl = normalizeMindvalleyManifestUrl(String(preferred?.url || videoInfo.url || ""));
        const networkFormats = buildMindvalleyFormatsFromNetwork({ ...videoInfo, url: baseUrl }, tabId);
        if (logger?.debug) {
          logger.debug("🎯 Mindvalley preferred candidate", {
            pageUrl: videoInfo.pageUrl,
            originalUrl: videoInfo.url,
            preferredUrl: preferred?.url,
            baseUrl,
          });
        }
        if (networkFormats.length) {
          // Always include an "auto" fallback pointing at the detector URL.
          const autoUrl = baseUrl;
          const formats = [
            ...(autoUrl
              ? [
                  {
                    url: autoUrl,
                    ext: "m3u8",
                    format_type: "hls",
                    format_id: "auto",
                    fetchHint: "detector",
                    source: "detector",
                  },
                ]
              : []),
            ...networkFormats,
          ];
          result = { formats: dedupeFormats(formats) };
          if (logger?.debug) {
            logger.debug("🎚️ Mindvalley formats (network-derived)", {
              pageUrl: videoInfo.pageUrl,
              formats: result.formats.map((f) => ({
                id: f.format_id,
                height: f.height,
                bandwidth: f.bandwidth,
                url: String(f.url).slice(0, 160),
                fetchHint: f.fetchHint,
              })),
            });
          }
        } else {
          const baseInfo = preferred
            ? {
                ...videoInfo,
                url: preferred.url,
                format_type: preferred.format_type || videoInfo.format_type,
                ext: preferred.ext || videoInfo.ext,
              }
            : videoInfo;
          result = await getGenericFormats(baseInfo, tabId);
          // Mindvalley: collapse duplicates by height to avoid a dropdown full of repeated "1080p - HLS".
          const base = normalizeMindvalleyManifestUrl(
            String(preferred?.url || videoInfo.url || baseInfo.url || "")
          );
          const quality = buildMindvalleyQualityOptions(
            (result.formats || []).map((f) => ({
              height: f.height,
              bandwidth: f.bandwidth,
            }))
          );
          const qualityFormats = quality.map((v) => ({
            url: base,
            ext: "m3u8",
            format_type: "hls",
            format_id: v.height ? `${v.height}p` : "hls",
            height: v.height,
            bandwidth: v.bandwidth,
            preferredHeight: v.height,
            preferredBandwidth: v.bandwidth,
            fetchHint: "manifest",
            source: "manifest_variants",
          }));
          result.formats = dedupeFormats([
            ...(base
              ? [
                  {
                    url: base,
                    ext: "m3u8",
                    format_type: "hls",
                    format_id: "auto",
                    fetchHint: "detector",
                    source: "detector",
                  },
                ]
              : []),
            ...qualityFormats,
          ]);
          if (logger?.debug) {
            logger.debug("🎚️ Mindvalley formats (manifest-derived)", {
              pageUrl: videoInfo.pageUrl,
              preferredUrl: preferred?.url,
              count: result.formats?.length || 0,
            });
          }
        }
        result.apiTitle = videoInfo.title || result.apiTitle;
        result.apiThumbnail = videoInfo.thumbnail || result.apiThumbnail;
        result.apiDuration = videoInfo.duration || result.apiDuration;
        if (preferred) {
          result.apiMeta = {
            ...videoInfo,
            fallback: "network",
            originalUrl: videoInfo.url,
            preferredUrl: preferred.url,
          };
        }
      } else {
        result = await getGenericFormats(videoInfo, tabId);
      }

      if (!result || !Array.isArray(result.formats) || result.formats.length === 0) {
        sendResponse?.({ success: false, error: "No formats available" });
        return;
      }

      // Final sanity: drop exact URL duplicates and surface why we returned what we returned.
      result.formats = dedupeFormats(result.formats || []);
      if (logger?.debug) {
        const platformLabel = inferPlatform(videoInfo);
        logger.debug("🎛️ Formats resolved", {
          platform: platformLabel,
          tabId,
          pageUrl: videoInfo?.pageUrl,
          inputUrl: videoInfo?.url,
          count: result.formats.length,
          sample: result.formats.slice(0, 8).map((f) => ({
            id: f.format_id,
            type: f.format_type,
            ext: f.ext,
            height: f.height,
            bandwidth: f.bandwidth,
            fetchHint: f.fetchHint,
            url: String(f.url || "").slice(0, 140),
          })),
        });
      }

      sendResponse?.({ success: true, ...result });
    } catch (error) {
      sendResponse?.({ success: false, error: error?.message || String(error) });
    }
  }

  return {
    inferPlatform,
    getVimeoFormatsFromPlaylistJson,
    getVimeoFormats,
    getWistiaFormats,
    getYouTubeFormats,
    getLoomFormats,
    getSkoolFormats,
    getGenericFormats,
    handleGetVideoFormats,
  };
}
