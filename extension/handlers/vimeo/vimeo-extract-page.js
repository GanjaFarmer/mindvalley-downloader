import { logDebug } from '../../log.js';
import {
  buildVideoInfoFromPlayerConfig,
  extractConfigUrlFromHtml,
  fetchVimeoPageHtml,
  parsePlayerConfigFromHtml
} from './vimeo-page-parser.js';

export async function extractVideoInfoFromPage(url) {
  logDebug("🔍 Extracting video info from page:", url);

  return new Promise((resolve) => {
    chrome.tabs.query({}, (tabs) => {
      let targetTab = tabs.find((tab) => tab.url === url);

      if (!targetTab) {
        const baseUrl = url.split("?")[0];
        targetTab = tabs.find(
          (tab) => tab.url && tab.url.startsWith(baseUrl)
        );
      }

      if (!targetTab) {
        targetTab = tabs.find((tab) => tab.active && tab.currentWindow);
      }

      if (targetTab) {
        logDebug(
          `📋 Sending message to tab: ${targetTab.id} (${targetTab.url})`
        );
        chrome.tabs.sendMessage(
          targetTab.id,
          { action: "getVideoInfo" },
          (response) => {
            if (chrome.runtime.lastError || !response) {
              const error = chrome.runtime.lastError;
              const errorMessage = error
                ? error.message || JSON.stringify(error)
                : "No response from content script";
              console.error(
                "Failed to get video info from content script:",
                errorMessage
              );
              resolve(null);
              return;
            }

            if (!response.success) {
              const errorDetails = response.error
                ? `${response.error.name}: ${response.error.message}`
                : "Content script returned error without details";
              console.error("Content script returned error:", errorDetails);
              if (response.error && response.error.stack) {
                console.error("Error stack:", response.error.stack);
              }
              resolve(null);
              return;
            }

            resolve(response.data);
          }
        );
      } else {
        console.error("No suitable tab found for URL:", url);
        resolve(null);
      }
    });
  });
}

export async function extractVideoInfoFromPageHtml(url, videoId = null, unlistedHash = null) {
  try {
    const host = (() => {
      try {
        return new URL(url).hostname || "";
      } catch {
        return "";
      }
    })();
    if (/^player\.vimeo\.com$/i.test(host)) {
      return null;
    }

    logDebug("🔍 Fetching page HTML to extract player config:", url);
    const html = await fetchVimeoPageHtml(url);
    if (!html) return null;

    const playerConfig = parsePlayerConfigFromHtml(html);
    if (playerConfig) {
      const info = buildVideoInfoFromPlayerConfig(playerConfig, url);
      if (info) {
        return { ...info, method: "html_player_config" };
      }
    }

    const configUrl = extractConfigUrlFromHtml(html);
    if (configUrl) {
      const configInfo = await this.extractVideoInfoFromConfig(configUrl, {
        videoId: videoId || String(configUrl || '').match(/\/video\/(\d+)/)?.[1] || null
      });
      if (configInfo) {
        return { ...configInfo, method: "html_config_url" };
      }
    }

    if (videoId) {
      const embedUrl = `https://player.vimeo.com/video/${videoId}${unlistedHash ? `?h=${unlistedHash}` : ''}`;
      const embedHtml = await fetchVimeoPageHtml(embedUrl);
      const embedConfig = parsePlayerConfigFromHtml(embedHtml);
      if (embedConfig) {
        const info = buildVideoInfoFromPlayerConfig(embedConfig, url);
        if (info) {
          return { ...info, embedUrl, method: "html_embed_player_config" };
        }
      }
    }
  } catch (error) {
    logDebug("⚠️ HTML extraction failed:", error?.message || error);
  }
  return null;
}

export async function extractVideoInfoFromOnDemandPage(url) {
  try {
    logDebug("🔍 Fetching on-demand page:", url);
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`On-demand page request failed: ${response.status}`);
    }

    const webpage = await response.text();

    const configUrlMatch = webpage.match(/data-config-url="([^"]+)"/);
    if (configUrlMatch && configUrlMatch[1]) {
      const configUrl = configUrlMatch[1].replace(/&amp;/g, "&");
      logDebug("✅ Found config URL in on-demand page:", configUrl);

      const configInfo = await this.extractVideoInfoFromConfig(configUrl);
      if (configInfo) {
        return { ...configInfo, method: "ondemand" };
      }
    }

    const vimeoConfigMatch = webpage.match(/vimeo\.config\s*=\s*({.+?});/);
    if (vimeoConfigMatch && vimeoConfigMatch[1]) {
      const config = JSON.parse(vimeoConfigMatch[1]);
      if (config && config.video) {
        const videoId = config.video.id;
        return await this.extractVideoInfoFromAPI(videoId);
      }
    }

    const playerUrlMatch = webpage.match(
      /"(https:\/\/player\.vimeo\.com\/video\/\d+[^"]*)"/
    );
    if (playerUrlMatch && playerUrlMatch[1]) {
      return this.extractInfo(playerUrlMatch[1]);
    }

    throw new Error("Could not find video information on on-demand page");
  } catch (error) {
    console.error(
      "❌ Failed to extract video info from on-demand page:",
      error
    );
    return null;
  }
}

export async function extractVideoInfoFromReviewPage(url) {
  const match = url.match(/vimeo\.com\/([^/]+)\/review\/(\d+)\/([\da-f]+)/);
  if (!match) {
    return null;
  }

  const [, user, videoId, hash] = match;
  const dataUrl = `https://vimeo.com/${user}/review/data/${videoId}/${hash}`;

  try {
    logDebug("🔍 Fetching review data from:", dataUrl);
    const dataResponse = await fetch(dataUrl);
    if (!dataResponse.ok) {
      throw new Error(`Review data request failed: ${dataResponse.status}`);
    }

    const data = await dataResponse.json();

    if (data.clipData && data.clipData.configUrl) {
      logDebug(
        "✅ Found config URL in review data:",
        data.clipData.configUrl
      );

      const configInfo = await this.extractVideoInfoFromConfig(
        data.clipData.configUrl,
        { videoId }
      );
      if (configInfo) {
        return { ...configInfo, method: "review" };
      }
      return null;
    } else {
      throw new Error("Could not find config URL in review data");
    }
  } catch (error) {
    console.error("❌ Failed to extract video info from review page:", error);
    return null;
  }
}

export async function extractVideoInfoFromEventPage(url) {
  const match = url.match(/vimeo\.com\/event\/(\d+)(?:\/videos\/(\d+))?/);
  if (!match) {
    return null;
  }

  const [, eventId, videoId] = match;

  try {
    logDebug("🔍 Extracting video info from event page:", url);

    const viewerResponse = await fetch("https://vimeo.com/_next/viewer");
    if (!viewerResponse.ok) {
      throw new Error(`Failed to get viewer info: ${viewerResponse.status}`);
    }

    const viewerInfo = await viewerResponse.json();

    const eventsApiUrl = `https://api.vimeo.com/live_events/${eventId}`;
    const query = new URLSearchParams({
      fields:
        "title,uri,clip_to_play.name,clip_to_play.uri,clip_to_play.config_url,clip_to_play.live.status,streamable_clip.name,streamable_clip.uri,streamable_clip.config_url,streamable_clip.live.status",
      clip_to_play_id: videoId || "0",
    });

    const eventResponse = await fetch(`${eventsApiUrl}?${query}`, {
      headers: {
        Authorization: `jwt ${viewerInfo.jwt}`,
        Accept: "application/json",
      },
    });

    if (!eventResponse.ok) {
      throw new Error(`Events API request failed: ${eventResponse.status}`);
    }

    const eventData = await eventResponse.json();
    logDebug("✅ Event API response:", eventData);

    const clipData = eventData.clip_to_play || eventData.streamable_clip;
    if (!clipData || !clipData.config_url) {
      throw new Error("Could not find config URL in event data");
    }

    const configInfo = await this.extractVideoInfoFromConfig(
      clipData.config_url,
      { videoId }
    );
    if (configInfo) {
      let pageThumbnail = null;
      try {
        const pageInfo = await this.extractVideoInfoFromPage(url);
        if (pageInfo && pageInfo.thumbnail) {
          pageThumbnail = pageInfo.thumbnail;
          logDebug(
            "✅ Extracted thumbnail from event page DOM via content script:",
            pageThumbnail
          );
        } else {
          logDebug("🔄 Trying direct HTML parsing as fallback...");
          const response = await fetch(url);
          if (response.ok) {
            const html = await response.text();

            const thumbnailSelectors = [
              /class="ContentAreaBackground_module_img__[^"]*"[^>]*src="([^"]+)"/,
              /<meta property="og:image"[^>]*content="([^"]+)"/,
              /<meta name="twitter:image"[^>]*content="([^"]+)"/,
            ];

            for (const selector of thumbnailSelectors) {
              const match = html.match(selector);
              if (match && match[1]) {
                pageThumbnail = match[1];
                logDebug(
                  "✅ Extracted thumbnail from event page HTML:",
                  pageThumbnail
                );
                break;
              }
            }
          }
        }
      } catch (error) {
        logDebug("⚠️ Could not extract thumbnail from event page:", error);
      }

      return {
        ...configInfo,
        title: clipData.name || eventData.title || configInfo.title,
        thumbnail: pageThumbnail || configInfo.thumbnail,
        method: "event",
        live_status:
          clipData.live?.status === "done" ? "was_live" : "is_live",
      };
    }

    return null;
  } catch (error) {
    console.error("❌ Failed to extract video info from event page:", error);
    return null;
  }
}

