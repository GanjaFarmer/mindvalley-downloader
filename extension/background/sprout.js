function buildSproutPolicyQuery(playerData, signatureKey) {
  if (!playerData?.signatures || !playerData.signatures[signatureKey]) {
    return "";
  }

  const params = new URLSearchParams();
  const signature = playerData.signatures[signatureKey];

  for (const [key, value] of Object.entries(signature)) {
    const cleanKey = key.replace(/^CloudFront-/, "");
    params.append(cleanKey, value);
  }

  if (playerData.sessionID) {
    params.append("sessionID", playerData.sessionID);
  }

  return params.toString();
}

function decodeSproutPayload(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(atob(trimmed));
  } catch (_) {}
  try {
    return JSON.parse(decodeURIComponent(escape(atob(trimmed))));
  } catch (_) {}
  return null;
}

function buildSproutVideoInfoFromPlayerData(playerData, videoId, logger) {
  if (!playerData || typeof playerData !== "object") throw new Error("Invalid Sprout player data");
  if (videoId && playerData.videoUid && playerData.videoUid !== videoId) {
    logger?.warn?.("⚠️ Sprout video ID mismatch", {
      expected: videoId,
      actual: playerData.videoUid
    });
  }

  const resolvedId = playerData.videoUid || videoId || "";
  const videoInfo = {
    id: resolvedId,
    title: playerData.title || `SproutVideo ${resolvedId}`,
    description: null,
    duration: playerData.duration || null,
    thumbnail: playerData.posterframe_url || null,
    formats: []
  };

  if (playerData.hls && playerData.signatures) {
    const manifestQuery = buildSproutPolicyQuery(playerData, "m");
    const fragmentQuery = buildSproutPolicyQuery(playerData, "t");
    const keyQuery = buildSproutPolicyQuery(playerData, "k");
    const hlsUrl = `https://${playerData.base}.videos.sproutvideo.com/${playerData.s3_user_hash}/${playerData.s3_video_hash}/video/index.m3u8`;
    const authenticatedUrl = `${hlsUrl}?${manifestQuery}`;
    videoInfo.formats.push({
      format_id: "hls",
      url: authenticatedUrl,
      ext: "mp4",
      protocol: "m3u8_native",
      format_note: "HLS (Authenticated)",
      quality: 1,
      _fragmentQuery: fragmentQuery,
      _keyQuery: keyQuery
    });
  }

  if (playerData.downloads) {
    for (const [formatId, formatUrl] of Object.entries(playerData.downloads)) {
      if (!formatUrl) continue;
      videoInfo.formats.push({
        format_id: String(formatId),
        url: formatUrl,
        ext: "mp4",
        quality: formatId === "source" ? 2 : formatId === "uhd" ? 1 : 0,
        format_note: String(formatId).toUpperCase()
      });
    }
  }

  videoInfo.formats.sort((a, b) => {
    if (a.protocol === "m3u8_native" && b.protocol !== "m3u8_native") return 1;
    if (b.protocol === "m3u8_native" && a.protocol !== "m3u8_native") return -1;
    if ((a.quality || 0) !== (b.quality || 0)) return (b.quality || 0) - (a.quality || 0);
    if (a.height && b.height) return b.height - a.height;
    if (a.tbr && b.tbr) return b.tbr - a.tbr;
    return 0;
  });

  return videoInfo;
}

async function tryExtractSproutPlayerDataFromFrames(tabId, expectedVideoId = null) {
  if (!tabId || !chrome.scripting?.executeScript) return null;
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: false },
      func: () => {
        const lazyFrames = Array.from(document.querySelectorAll(
          'iframe[data-src*="sproutvideo"], iframe[data-lazy-src*="sproutvideo"], iframe[data-src*="vids.io"], iframe[data-lazy-src*="vids.io"]'
        ));
        lazyFrames.forEach((frame) => {
          const src =
            frame.getAttribute("src") ||
            frame.getAttribute("data-src") ||
            frame.getAttribute("data-lazy-src") ||
            frame.dataset?.src ||
            frame.dataset?.lazySrc;
          if (src && !frame.src) {
            frame.src = src;
          }
        });
      }
    });
  } catch (_) {}

  try {
    await new Promise((resolve) => setTimeout(resolve, 800));
  } catch (_) {}

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: async (expectedId) => {
        const decodePayload = (raw) => {
          if (!raw) return null;
          if (typeof raw === "object") return raw;
          if (typeof raw !== "string") return null;
          const trimmed = raw.trim();
          if (!trimmed) return null;
          try {
            return JSON.parse(atob(trimmed));
          } catch (_) {}
          try {
            return JSON.parse(decodeURIComponent(escape(atob(trimmed))));
          } catch (_) {}
          return null;
        };

        const extractFromGlobals = () => {
          const globalKeys = ["dat", "playerInfo", "videoInfo"];
          for (const key of globalKeys) {
            try {
              const value = globalThis && globalThis[key];
              const parsed = decodePayload(value);
              if (parsed && (!expectedId || parsed?.videoUid === expectedId)) {
                return parsed;
              }
            } catch (_) {}
          }
          return null;
        };

        try {
          const patterns = [
            /window\\.(?:dat|playerInfo|videoInfo)\\s*=\\s*\"([A-Za-z0-9+/=]+)\"/,
            /window\\.(?:dat|playerInfo|videoInfo)\\s*=\\s*'([A-Za-z0-9+/=]+)'/,
            /(?:var|const|let)\\s+(?:dat|playerInfo|videoInfo)\\s*=\\s*\"([A-Za-z0-9+/=]+)\"/,
            /(?:var|const|let)\\s+(?:dat|playerInfo|videoInfo)\\s*=\\s*'([A-Za-z0-9+/=]+)'/,
            /\"(?:dat|playerInfo|videoInfo)\"\\s*:\\s*\"([A-Za-z0-9+/=]+)\"/,
            /'(?:dat|playerInfo|videoInfo)'\\s*:\\s*'([A-Za-z0-9+/=]+)'/
          ];
          const scripts = Array.from(document.querySelectorAll("script"));
          for (const script of scripts) {
            const content = script?.textContent || script?.innerHTML || "";
            for (const re of patterns) {
              const match = content.match(re);
              if (match) {
                try {
                  const obj = decodePayload(match[1]);
                  if (obj && (!expectedId || obj?.videoUid === expectedId)) {
                    return { ok: true, playerData: obj };
                  }
                } catch (_) {}
              }
            }
          }
        } catch (error) {
          return { ok: false, error: error?.message || String(error) };
        }

        let playerData = extractFromGlobals();
        if (!playerData) {
          try {
            const playBtn = document.querySelector(".player-big-play-button");
            playBtn?.click?.();
          } catch (_) {}
          try {
            const video = document.querySelector("video");
            if (video) {
              video.muted = true;
              const playPromise = video.play();
              if (playPromise && typeof playPromise.catch === "function") {
                playPromise.catch(() => {});
              }
            }
          } catch (_) {}
        }

        const start = Date.now();
        while (!playerData && Date.now() - start < 5000) {
          await new Promise((resolve) => setTimeout(resolve, 250));
          playerData = extractFromGlobals();
        }

        if (playerData) {
          return { ok: true, playerData };
        }

        return { ok: false };
      },
      args: [expectedVideoId]
    });
    if (Array.isArray(results)) {
      for (const result of results) {
        const value = result?.result;
        if (value?.ok && value.playerData) return value.playerData;
      }
    }
  } catch (_) {}
  return null;
}

function parseSproutVideoEmbedPage(htmlContent, videoId, logger) {
  const patterns = [
    /window\\.(?:dat|playerInfo|videoInfo)\\s*=\\s*[\"']([A-Za-z0-9+/=]+)[\"']/,
    /(?:var|const|let)\\s+(?:dat|playerInfo|videoInfo)\\s*=\\s*[\"']([A-Za-z0-9+/=]+)[\"']/,
    /\"(?:dat|playerInfo|videoInfo)\"\\s*:\\s*\"([A-Za-z0-9+/=]+)\"/,
    /'(?:dat|playerInfo|videoInfo)'\\s*:\\s*'([A-Za-z0-9+/=]+)'/
  ];

  let match = null;
  for (const re of patterns) {
    match = htmlContent.match(re);
    if (match) break;
  }

  if (!match) {
    throw new Error("Could not find Sprout player data in embed page");
  }

  let playerData = null;
  try {
    playerData = decodeSproutPayload(match[1]);
  } catch (error) {
    throw new Error(`Failed to decode Sprout player data: ${error.message}`);
  }

  return buildSproutVideoInfoFromPlayerData(playerData, videoId, logger);
}

export async function extractSproutVideoInfo({
  videoId,
  embedUrl = null,
  directVideoUrl = null,
  pageUrl = null,
  tabId = null,
  sendTabMessage = null,
  logger = null
} = {}) {
  const resolvedVideoId = (() => {
    if (videoId && /^[a-f0-9]{18}$/i.test(videoId)) return videoId;
    const match = String(embedUrl || "").match(/videos\.sproutvideo\.com\/embed\/([a-f0-9]{18})/i);
    return match ? match[1] : null;
  })();

  if (directVideoUrl) {
    if (String(directVideoUrl).startsWith("blob:")) {
      throw new Error("Cannot download blob URLs");
    }
    return {
      id: resolvedVideoId || `direct_${Date.now()}`,
      title: `SproutVideo ${resolvedVideoId || "Direct"}`,
      description: null,
      duration: null,
      thumbnail: null,
      formats: [
        {
          format_id: "direct",
          url: directVideoUrl,
          ext: "mp4",
          quality: 1,
          format_note: "Direct Download"
        }
      ]
    };
  }

  if (tabId) {
    const playerData = await tryExtractSproutPlayerDataFromFrames(tabId, resolvedVideoId || null);
    if (playerData) {
      return buildSproutVideoInfoFromPlayerData(playerData, resolvedVideoId || null, logger);
    }
  }

  const targetUrl = embedUrl || (resolvedVideoId ? `https://videos.sproutvideo.com/embed/${resolvedVideoId}` : null);
  if (!targetUrl) {
    throw new Error("Invalid Sprout video ID");
  }
  let htmlContent = null;
  if (tabId != null && typeof sendTabMessage === "function") {
    try {
      const proxy = await sendTabMessage(
        tabId,
        {
          action: "proxyAuthenticatedRequest",
          url: targetUrl,
          options: { method: "GET" }
        },
        12000
      );
      if (proxy?.success && proxy.data) {
        const decoder = new TextDecoder();
        htmlContent = decoder.decode(proxy.data);
      }
    } catch (_) {}
  }

  if (!htmlContent) {
    const response = await fetch(targetUrl, {
      method: "GET",
      credentials: "include",
      ...(pageUrl ? { referrer: pageUrl, referrerPolicy: "strict-origin-when-cross-origin" } : {}),
      mode: "cors",
      redirect: "follow",
      headers: {
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
      }
    });

    if (!response.ok) {
      throw new Error(`Sprout embed fetch failed: ${response.status}`);
    }

    htmlContent = await response.text();
  }

  return parseSproutVideoEmbedPage(htmlContent, resolvedVideoId || null, logger);
}

export async function getSproutFormats(videoInfo, tabId = null, { sendTabMessage, logger } = {}) {
  const rawUrl = videoInfo?.embedUrl || videoInfo?.url || "";
  const cleanedUrl = String(rawUrl || "").replace(/&amp;/g, "&");
  const match = cleanedUrl.match(/videos\.sproutvideo\.com\/embed\/([a-f0-9]{18})/i);
  const videoId = videoInfo?.id || (match ? match[1] : null);
  let pageUrl = videoInfo?.pageUrl || null;

  if (!pageUrl && tabId != null) {
    try {
      const tab = await chrome.tabs.get(tabId);
      pageUrl = tab?.url || null;
    } catch (_) {}
  }

  const info = await extractSproutVideoInfo({
    videoId,
    embedUrl: cleanedUrl || null,
    directVideoUrl: videoInfo?.directVideoUrl || null,
    pageUrl,
    tabId,
    sendTabMessage,
    logger
  });

  const formats = (info.formats || [])
    .map((format, index) => {
      const url = format?.url;
      if (!url) return null;
      const isHls = format.protocol === "m3u8_native" || String(url).includes(".m3u8");
      return {
        url,
        ext: isHls ? "m3u8" : format?.ext || "mp4",
        format_type: isHls ? "hls" : "mp4",
        format_id: format?.format_id || format?.format_note || `sprout_${index}`,
        height: format?.height || null,
        width: format?.width || null,
        _fragmentQuery: format?._fragmentQuery,
        _keyQuery: format?._keyQuery
      };
    })
    .filter(Boolean);

  return {
    formats,
    apiTitle: info.title,
    apiThumbnail: info.thumbnail,
    apiDuration: info.duration,
    apiMeta: info
  };
}
