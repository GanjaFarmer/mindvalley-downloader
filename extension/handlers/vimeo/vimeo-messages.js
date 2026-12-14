import { logDebug } from '../../log.js';

export function getVideoInfo(request, sender, sendResponse) {
  this.extractInfo(request.url)
    .then((videoInfo) => {
      if (videoInfo) {
        if (sendResponse) {
          sendResponse({
            success: true,
            videoInfo: videoInfo,
          });
        }
      } else {
        if (sendResponse) {
          sendResponse({
            success: false,
            error:
              "Could not extract video information. Please make sure this is a valid Vimeo video URL. If you recently made multiple requests, you may have hit the rate limit - wait 15 minutes and try again. Try login out and downloading if the video doesn't require you to be logged in.",
          });
        }
      }
    })
    .catch((error) => {
      console.error("❌ Error in getVideoInfo:", error);
      if (
        error.message.includes("429") ||
        error.message.includes("Too Many Requests")
      ) {
        if (sendResponse) {
          sendResponse({
            success: false,
            error:
              "⏱️ Vimeo API rate limit exceeded. The extension automatically tried fallback methods, but all failed. Please try again later or consider using a proxy/VPN.",
          });
        }
      } else {
        if (sendResponse) {
          sendResponse({ success: false, error: error.message });
        }
      }
    });
}

export function getAuthStatus(request, sender, sendResponse) {
  this.isAuthenticated().then((isAuthenticated) => {
    if (sendResponse) {
      sendResponse({ success: true, isAuthenticated: isAuthenticated });
    }
  });
}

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
        logDebug("🔍 Searching for Vimeo embeds in page...");

        const findVimeoEmbed = () => {
          let iframe = document.querySelector(
            'iframe[src*="player.vimeo.com"]'
          );
          if (iframe) {
            logDebug("✅ Found standard Vimeo iframe:", iframe.src);
            return {
              type: "iframe",
              src: iframe.src,
              element: iframe,
            };
          }

          iframe = document.querySelector('iframe[src*="vimeo.com"]');
          if (iframe) {
            logDebug("✅ Found Vimeo iframe:", iframe.src);
            return {
              type: "iframe",
              src: iframe.src,
              element: iframe,
            };
          }

          if (
            window.playerConfig &&
            window.playerConfig.video &&
            window.playerConfig.video.id
          ) {
            logDebug(
              "✅ Found window.playerConfig:",
              window.playerConfig.video.id
            );
            return {
              type: "playerConfig",
              src: window.location.href,
              element: null,
              playerConfig: window.playerConfig,
            };
          }

          const vimeoElements = document.querySelectorAll(
            '[data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player'
          );
          for (const element of vimeoElements) {
            const vimeoId =
              element.dataset.vimeoId || element.dataset.videoId;
            if (vimeoId) {
              logDebug("✅ Found Vimeo data attribute:", vimeoId);
              return {
                type: "data-attribute",
                src: window.location.href,
                element: element,
                vimeoId: vimeoId,
              };
            }
          }

          logDebug("❌ No Vimeo embeds found");
          return null;
        };

        const embedInfo = findVimeoEmbed();

        if (embedInfo) {
          let videoId = null;
          let iframeSrc = embedInfo.src;

          if (embedInfo.type === "iframe" && embedInfo.src) {
            const videoIdMatch = embedInfo.src.match(/video\/(\d+)/);
            videoId = videoIdMatch ? videoIdMatch[1] : null;
          } else if (
            embedInfo.type === "playerConfig" &&
            embedInfo.playerConfig
          ) {
            videoId = String(embedInfo.playerConfig.video.id);
          } else if (
            embedInfo.type === "data-attribute" &&
            embedInfo.vimeoId
          ) {
            videoId = embedInfo.vimeoId.replace(/\D/g, "");
          }

          return {
            iframeSrc: iframeSrc,
            videoId: videoId,
            pageUrl: window.location.href,
            pageTitle: document.title,
            embedType: embedInfo.type,
          };
        }

        return null;
      },
    });

    if (results && results[0] && results[0].result) {
      logDebug("✅ Found Vimeo embed:", results[0].result);
      const embedInfo = results[0].result;
      const videoInfo = await this.extractVideoInfoFromThirdPartyEmbed(
        embedInfo
      );
      if (sendResponse) {
        sendResponse({
          success: true,
          embedInfo: embedInfo,
          videoInfo: videoInfo,
        });
      }
    } else {
      logDebug("❌ No Vimeo embed found on page after retry");
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "No Vimeo embed found on this page.",
        });
      }
    }
  } catch (error) {
    console.error("❌ Error in findVimeoEmbed:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export function extractVideoInfo(request, sender, sendResponse) {
  // For non-Vimeo URLs, return error
  if (!request.url.includes("vimeo.com")) {
    if (sendResponse) {
      sendResponse({
        success: false,
        error: "Not a Vimeo URL",
      });
    }
    return;
  }

  this.extractInfo(request.url)
    .then((videoInfo) => {
      if (videoInfo) {
        if (sendResponse) {
          sendResponse({
            success: true,
            videoInfo: videoInfo,
          });
        }
      } else {
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "Could not extract Vimeo video information.",
          });
        }
      }
    })
    .catch((error) => {
      console.error("❌ Error in extractVideoInfo:", error);
      if (sendResponse) {
        sendResponse({ success: false, error: error.message });
      }
    });
}
