import { logDebug } from '../../log.js';

export async function findEmbed(request, sender, sendResponse) {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab) {
      console.error("No active tab found");
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "No active tab found",
        });
      }
      return;
    }

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        const safeLog = (...args) => {
          try { console.debug(...args); } catch (_) {}
        };
        safeLog("🔍 Searching for Wistia embeds in page...");

        const findWistiaVideoId = () => {
          const currentUrl = window.location.href;

          const wistiaUrlMatch = currentUrl.match(
            /(?:^wistia:|https?:\/\/(?:\w+\.)?wistia\.(?:net|com)\/(?:embed\/)?(?:iframe|medias|playlists|channel)\/)([a-z0-9]{10})/
          );
          if (wistiaUrlMatch) {
            return wistiaUrlMatch[1];
          }

          const urlParams = new URLSearchParams(window.location.search);
          const mediaIdFromUrl =
            urlParams.get("wmediaid") ||
            urlParams.get("wvideo") ||
            urlParams.get("wvideoid");
          if (mediaIdFromUrl && /^[a-z0-9]{10}$/.test(mediaIdFromUrl)) {
            return mediaIdFromUrl;
          }

          const asyncEmbeds = document.querySelectorAll(
            '[class*="wistia_async_"]'
          );
          for (const embed of asyncEmbeds) {
            const match = embed.className.match(
              /wistia_async_([a-z0-9]{10})/
            );
            if (match) return match[1];
          }

          const wistiaElements = document.querySelectorAll(
            "[data-wistia-id], [data-wistia-video-id]"
          );
          for (const element of wistiaElements) {
            const id =
              element.getAttribute("data-wistia-id") ||
              element.getAttribute("data-wistia-video-id");
            if (id && /^[a-z0-9]{10}$/.test(id)) return id;
          }

          const scripts = document.querySelectorAll("script");
          for (const script of scripts) {
            const content = script.textContent || script.innerHTML;
            const embedMatch = content.match(
              /Wistia\.embed\(["']([a-z0-9]{10})["']/
            );
            if (embedMatch) return embedMatch[1];

            const idMatch = content.match(
              /(?:wmediaid|wvideo(?:id)?)['\"=\s]*([a-z0-9]{10})/
            );
            if (idMatch) return idMatch[1];
          }

          const iframes = document.querySelectorAll('iframe[src*="wistia"]');
          for (const iframe of iframes) {
            const match = iframe.src.match(
              /(?:embed\/(?:iframe|medias)\/|wmediaid=)([a-z0-9]{10})/
            );
            if (match) return match[1];
          }

          return null;
        };

        const videoId = findWistiaVideoId();
        if (videoId) {
          safeLog("✅ Found Wistia video ID:", videoId);

          const getContentType = () => {
            if (window.location.href.includes("/playlists/"))
              return "playlist";
            if (window.location.href.includes("/channel/")) return "channel";
            return "video";
          };

          let title = `Wistia Video ${videoId}`;
          const titleSelectors = [
            'meta[property="og:title"]',
            'meta[name="twitter:title"]',
            "h1",
            "title",
          ];

          for (const selector of titleSelectors) {
            const element = document.querySelector(selector);
            if (element) {
              const extractedTitle = element.content || element.textContent;
              if (extractedTitle && extractedTitle.trim()) {
                title = extractedTitle.trim();
                break;
              }
            }
          }

          let thumbnail = null;
          const thumbnailSelectors = [
            'meta[property="og:image"]',
            'meta[name="twitter:image"]',
            "video[poster]",
          ];

          for (const selector of thumbnailSelectors) {
            const element = document.querySelector(selector);
            if (element) {
              thumbnail = element.content || element.poster || element.src;
              if (thumbnail) break;
            }
          }

          return {
            type: "embed",
            id: videoId,
            title: title,
            url: window.location.href,
            thumbnail: thumbnail,
            platform: "Wistia",
            contentType: getContentType(),
            source: "wistia_detection",
            pageUrl: window.location.href,
            pageTitle: document.title,
          };
        }

        safeLog("❌ No Wistia embeds found");
        return null;
      },
    });

    if (results && results[0] && results[0].result) {
      const embedInfo = results[0].result;
      logDebug("✅ Found Wistia embed:", embedInfo);

      try {
        const contentType = embedInfo.contentType || "video";
        const apiPath =
          contentType === "playlist"
            ? "playlists"
            : contentType === "channel"
            ? "channel"
            : "medias";

        const data = await this.fetchEmbedConfig(
          embedInfo.id,
          apiPath,
          embedInfo.pageUrl || tab.url || null
        );

        let videoInfo = {
          id: embedInfo.id,
          title: embedInfo.title || `Wistia Video ${embedInfo.id}`,
          thumbnail: embedInfo.thumbnail,
          url: embedInfo.url,
          platform: "wistia",
          isWistiaVideo: true,
          contentType: contentType,
          files: [],
        };

        if (data.media) {
            const media = data.media;
            videoInfo = {
              ...videoInfo,
              title: media.name || videoInfo.title,
              description: media.seoDescription,
              duration: media.duration,
            };

            if (media.assets) {
              for (const asset of media.assets) {
                if (asset.type === "still" || asset.type === "still_image") {
                  if (asset.url) {
                    let thumbUrl = asset.url.endsWith("bin")
                      ? asset.url.replace(/\.?bin$/, ".jpg")
                      : asset.url;
                    videoInfo.thumbnail = this.enforceHttps(thumbUrl);
                    break;
                  }
                }
              }
            }

            if (media.assets) {
              for (const asset of media.assets) {
                if (
                  asset.url &&
                  asset.status === 2 &&
                  !["preview", "storyboard", "still", "still_image"].includes(
                    asset.type
                  ) &&
                  asset.ext !== "bin"
                ) {
                  videoInfo.files.push({
                    quality: asset.height ? `${asset.height}p` : asset.type,
                    ext: asset.ext || "mp4",
                    url: asset.url,
                    width: asset.width,
                    height: asset.height,
                  });
                }
              }
            }
        }

        if (sendResponse) {
          sendResponse({
            success: true,
            embedInfo: embedInfo,
            videoInfo: videoInfo,
          });
        }
      } catch (error) {
        console.error("❌ Error extracting Wistia video info:", error);
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "Could not extract Wistia video information.",
          });
        }
      }
    } else {
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "No Wistia embed found on this page.",
        });
      }
    }
  } catch (error) {
    console.error("❌ Error in findWistiaEmbed:", error);
    if (sendResponse) {
      sendResponse({
        success: false,
        error: "Error finding Wistia embed.",
      });
    }
  }
}

export function extractVideoInfo(request, sender, sendResponse) {

  const match = request.url.match(
    /(?:wistia:|https?:\/\/(?:\w+\.)?wistia\.(?:net|com)\/(?:embed\/)?(?:iframe|medias|playlists|channel)\/)([a-z0-9]{10})/
  );
  const wistiaId = match ? match[1] : null;

  if (!wistiaId) {
    if (sendResponse) {
      sendResponse({
        success: false,
        error: "Could not extract Wistia video ID from URL.",
      });
    }
    return;
  }

  const contentType = request.url.includes("/playlists/")
    ? "playlist"
    : request.url.includes("/channel/")
    ? "channel"
    : "video";
  const apiPath =
    contentType === "playlist"
      ? "playlists"
      : contentType === "channel"
      ? "channel"
      : "medias";

  this.fetchEmbedConfig(wistiaId, apiPath, request.pageUrl || request.referer || null)
    .then((embedConfig) => {
      let videoInfo;
      if (contentType === "video" && embedConfig.media) {
        const media = embedConfig.media;
        let thumbnail = null;

        if (media.assets) {
          for (const asset of media.assets) {
            if (asset.type === "still" || asset.type === "still_image") {
              if (asset.url) {
                let thumbUrl = asset.url.endsWith("bin")
                  ? asset.url.replace(/\.?bin$/, ".jpg")
                  : asset.url;
                thumbnail = this.enforceHttps(thumbUrl);
                break;
              }
            }
          }
        }

        const formats = [];
        if (media.assets) {
          for (const asset of media.assets) {
            if (
              asset.url &&
              asset.status === 2 &&
              !["preview", "storyboard", "still", "still_image"].includes(
                asset.type
              ) &&
              asset.ext !== "bin"
            ) {
              formats.push({
                format_id: asset.type,
                url: asset.url,
                ext: asset.ext || "mp4",
                width: asset.width,
                height: asset.height,
                quality: asset.type === "original" ? 1 : 0,
              });
            }
          }
        }

        formats.sort(
          (a, b) =>
            (b.quality || 0) - (a.quality || 0) ||
            (b.height || 0) - (a.height || 0)
        );

        videoInfo = {
          title: media.name || `Wistia Video ${wistiaId}`,
          owner: media.account?.name,
          duration: media.duration,
          width: media.width,
          height: media.height,
          description: media.seoDescription,
          thumbnail: thumbnail,
          url: request.url,
          files: formats,
        };
      } else {
        videoInfo = {
          title: `Wistia ${contentType} ${wistiaId}`,
          url: request.url,
          contentType: contentType,
        };
      }

      if (sendResponse) {
        sendResponse({
          success: true,
          videoInfo: videoInfo,
        });
      }
    })
    .catch((error) => {
      console.error("❌ Error in extractVideoInfo:", error);
      if (sendResponse) {
        sendResponse({ success: false, error: error.message });
      }
    });
}
