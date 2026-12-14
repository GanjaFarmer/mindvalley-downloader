import { logDebug } from '../../log.js';
import { ensureVimeoPlayerFrame, fetchJsonFromVimeoFrames } from './vimeo-frame-utils.js';

export async function extractVideoInfoFromAPI(videoId, unlistedHash = null) {
  logDebug(
    `🔍 Extracting video info from API for videoId: ${videoId} using web client`,
    unlistedHash ? `with unlisted hash: ${unlistedHash}` : ""
  );

  const videoPath = unlistedHash ? `${videoId}:${unlistedHash}` : videoId;
  const apiUrl = `https://api.vimeo.com/videos/${videoPath}`;

  const authToken = await this.getOAuthToken();
  const headers = {
    "User-Agent": this.CLIENT_CONFIG.USER_AGENT,
    ...this.CLIENT_HEADERS,
  };

  if (authToken) {
    headers.Authorization = authToken;
  }

  const queryParams = new URLSearchParams({
    fields: this.CLIENT_CONFIG.VIDEOS_FIELDS.join(","),
  });

  try {
    const response = await fetch(`${apiUrl}?${queryParams}`, { headers });
    if (!response.ok) {
      const errorText = await response.text();

      const isRateLimited =
        response.status === 429 ||
        errorText.includes("rate limit") ||
        errorText.includes("quota exceeded") ||
        errorText.includes("Too Many Requests") ||
        errorText.includes("try again");

      if (isRateLimited) {
        console.warn(
          `⚠️ Rate limit detected with web client - will rely on fallback approaches`
        );
      }

      let errorDetails = errorText;
      try {
        const errorJson = JSON.parse(errorText);
        if (errorJson.error) {
          errorDetails = errorJson.error;
        }

        if (errorJson.error_code === 5460) {
          throw new Error(
            "Authentication may be needed due to your location or video restrictions. If your IP address is located in Europe, you might need to use a VPN/proxy, or the video may require login."
          );
        }

        if (response.status === 404 && errorJson.error_code) {
          throw new Error(
            `Video not found or not accessible: ${errorDetails}`
          );
        }

        if (
          response.status === 400 &&
          errorJson.invalid_parameters?.some((p) => p.field === "password")
        ) {
          throw new Error(
            "This video is password protected. Password-protected video download is not currently supported by this extension."
          );
        }
      } catch (parseError) {
        // Use original text if JSON parsing fails
      }

      console.error(
        `❌ API request failed: ${response.status} ${response.statusText}`,
        errorText
      );
      throw new Error(
        `API request failed: ${response.status} ${response.statusText} - ${errorDetails}`
      );
    }

    const data = await response.json();
    logDebug("✅ API response:", data);

    if (data.config_url) {
      const configInfo = await this.extractVideoInfoFromConfig(
        data.config_url,
        { videoId }
      );
      if (configInfo) {
        const progressive = configInfo.config?.request?.files?.progressive;
        if (progressive) {
          data.files = (data.files || []).concat(progressive);
        }

        const apiThumbnail = data.thumbnail_url;
        const configThumbnail = configInfo.thumbnail;
        const picturesThumbnail = this.getBestThumbnail(data.pictures);
        const finalThumbnail =
          apiThumbnail || configThumbnail || picturesThumbnail;

        return {
          ...configInfo,
          ...data,
          thumbnail: finalThumbnail,
          method: "config_from_api",
        };
      }
    }

    const bestThumbnail = this.getBestThumbnail(data.pictures);

    return {
      title: data.name || "Untitled Video",
      id: videoId,
      duration: data.duration,
      thumbnail: bestThumbnail,
      description: data.description,
      owner: data.user?.name,
      width: data.width,
      height: data.height,
      config_url: data.config_url,
      embed_player_config_url: data.embed_player_config_url,
      files: data.files,
      download: data.download,
      method: "api",
    };
  } catch (error) {
    console.error("❌ API request failed:", error);
    return null;
  }
}

export async function extractVideoInfoFromConfig(configUrl, options = {}) {
  logDebug("🔍 Extracting video info from config:", configUrl);

  try {
    let config = null;
    try {
      const response = await fetch(configUrl);
      if (!response.ok) {
        throw new Error(
          `Config request failed: ${response.status} ${response.statusText}`
        );
      }
      config = await response.json();
    } catch (error) {
      console.warn('⚠️ Config fetch failed, attempting frame fetch:', error?.message || error);
    }

    if (!config) {
      try {
        const fallbackVideoId =
          options?.videoId ||
          String(configUrl || '').match(/\/video\/(\d+)/)?.[1] ||
          null;
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tab?.id) {
          let frameUrl = options?.frameUrl || options?.embedUrl || null;
          if (!frameUrl && fallbackVideoId) {
            frameUrl = `https://player.vimeo.com/video/${fallbackVideoId}`;
          }
          if (frameUrl) {
            await ensureVimeoPlayerFrame(tab.id, frameUrl);
          }
          config = await fetchJsonFromVimeoFrames({
            tabId: tab.id,
            url: configUrl,
            frameUrl,
            videoId: fallbackVideoId,
            strictFrameMatch: false,
          });
        }
      } catch (error) {
        console.warn('⚠️ Frame-based config fetch failed:', error?.message || error);
      }
    }

    if (!config) {
      throw new Error('Config request failed: no config data');
    }
    logDebug("✅ Config response:", config);

    const video = config.video || {};

    let files = [];
    const progressive = config.request?.files?.progressive;
    if (progressive && Array.isArray(progressive)) {
      files = progressive;
      logDebug("✅ Found progressive files in config:", files.length);
    }

    let thumbnail =
      video.thumbnail_url ||
      video.thumbs?.base ||
      config.request?.thumb_preview?.url ||
      null;

    return {
      title: video.title || "Untitled Video",
      id: video.id,
      duration: video.duration,
      thumbnail: thumbnail,
      description: video.description,
      owner: video.owner?.name,
      width: video.width,
      height: video.height,
      files: files,
      config: config,
      method: "config",
    };
  } catch (error) {
    console.error("❌ Config request failed:", error);
    return null;
  }
}

export async function extractVideoInfoFromThirdPartyEmbed(embedInfo) {
  logDebug("🔍 Extracting video info from third-party embed:", embedInfo);

  if (!embedInfo || !embedInfo.videoId) {
    return null;
  }

  try {
    logDebug("🚀 Attempting to get full DOM from content script.");
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: () => document.documentElement.outerHTML,
    });

    if (results && results.length > 0) {
      for (const result of results) {
        if (result.result && result.result.includes("window.playerConfig")) {
          const html = result.result;
          logDebug(
            `✅ Got DOM HTML from a frame, length: ${html.length}. Now parsing for config.`
          );

          try {
            chrome.runtime
              .sendMessage({ action: "saveDOM", domContent: html })
              .catch(() => {});
          } catch (error) {}

          const playerConfigMatch = html.match(
            /window\.playerConfig\s*=\s*({.*})/s
          );
          if (playerConfigMatch && playerConfigMatch[1]) {
            let configString = playerConfigMatch[1];
            let openBraces = 0;
            let endIndex = -1;

            for (let i = 0; i < configString.length; i++) {
              if (configString[i] === "{") {
                openBraces++;
              } else if (configString[i] === "}") {
                openBraces--;
              }

              if (openBraces === 0) {
                endIndex = i;
                break;
              }
            }

            if (endIndex !== -1) {
              configString = configString.substring(0, endIndex + 1);
            }

            try {
              const config = JSON.parse(configString);
              logDebug(
                "✅ Successfully extracted playerConfig from DOM:",
                config
              );

              const video = config.video || {};

              let thumbnail =
                video.thumbnail_url ||
                video.thumbs?.base ||
                config.request?.thumb_preview?.url ||
                null;

              let thumbPreview = null;
              if (config.request?.thumb_preview) {
                thumbPreview = {
                  url: config.request.thumb_preview.url,
                  height: config.request.thumb_preview.height,
                  width: config.request.thumb_preview.width,
                  frameHeight: config.request.thumb_preview.frame_height,
                  frameWidth: config.request.thumb_preview.frame_width,
                  columns: config.request.thumb_preview.columns,
                  frames: config.request.thumb_preview.frames,
                };
              }

              return {
                title: video.title || embedInfo.pageTitle || "Untitled Video",
                id: String(video.id || embedInfo.videoId),
                duration: video.duration,
                thumbnail: thumbnail,
                thumbPreview: thumbPreview,
                description: video.description,
                owner: video.owner?.name,
                width: video.width,
                height: video.height,
                config: config,
                method: "third_party_embed_dom_parse",
                embedUrl: embedInfo.iframeSrc,
                pageUrl: embedInfo.pageUrl,
                referer: embedInfo.pageUrl,
              };
            } catch (e) {
              console.error("Error parsing playerConfig JSON", e);
            }
          }
        }
      }
      console.warn("⚠️ Could not find playerConfig in any of the frames.");
    } else {
      console.warn("⚠️ Could not get DOM from any frame.");
    }
  } catch (error) {
    console.error(
      "❌ Failed to execute script in frames or parse config:",
      error
    );
  }

  logDebug(
    "🔍 Falling back to original extraction methods for third-party embed."
  );

  try {
    const pageUrl = new URL(embedInfo.pageUrl);
    let pageCookies = [];
    let vimeoCookies = [];

    try {
      pageCookies = await chrome.cookies.getAll({ domain: pageUrl.hostname });
    } catch (cookieError) {
      console.warn("⚠️ Could not get page cookies:", cookieError);
    }

    try {
      vimeoCookies = await chrome.cookies.getAll({ domain: ".vimeo.com" });
    } catch (cookieError) {
      console.warn("⚠️ Could not get Vimeo cookies:", cookieError);
    }

    const allCookies = [...vimeoCookies, ...pageCookies];
    const cookieHeader = allCookies
      .map((cookie) => `${cookie.name}=${encodeURIComponent(cookie.value)}`)
      .join("; ");

    const headers = {
      Referer: embedInfo.pageUrl,
      Origin: pageUrl.origin,
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    };

    if (cookieHeader) {
      headers.Cookie = cookieHeader;
    }

    try {
      const configUrl = `https://player.vimeo.com/video/${embedInfo.videoId}/config`;
      const configResponse = await fetch(configUrl, {
        headers: {
          ...headers,
          "X-Requested-With": "XMLHttpRequest",
          Accept: "application/json",
        },
        credentials: "include",
      });

      if (configResponse.ok) {
        const config = await configResponse.json();
        const video = config.video || {};

        return {
          title: video.title || embedInfo.pageTitle || "Untitled Video",
          id: embedInfo.videoId,
          duration: video.duration,
          thumbnail: video.thumbs?.base,
          config: config,
          method: "third_party_embed",
          pageUrl: embedInfo.pageUrl,
          referer: embedInfo.pageUrl,
        };
      }
    } catch (configError) {
      console.warn("⚠️ Direct config URL failed:", configError);
    }

    const apiInfo = await this.extractVideoInfoFromAPI(embedInfo.videoId);
    if (apiInfo) {
      return {
        ...apiInfo,
        method: "third_party_embed_api_fallback",
        pageUrl: embedInfo.pageUrl,
        referer: embedInfo.pageUrl,
      };
    }

    throw new Error("All extraction methods failed for third-party embed.");
  } catch (error) {
    console.error("❌ Failed to extract video info from embed:", error);
    return null;
  }
}

