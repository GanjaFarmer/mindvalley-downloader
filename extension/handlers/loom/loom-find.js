import { logDebug } from '../../log.js';
import { LOOM_UNAVAILABLE_MESSAGE, resolveLoomVideoMetadata } from './loom-api.js';

export async function findEmbed(request, sender, sendResponse) {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab || !tab.id) {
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

        const iframe = document.querySelector(
          'iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]'
        );
        if (iframe) {
          const src = iframe.src;
          const videoIdMatch = src.match(/(?:embed|share)\/([a-f0-9]{32})/);
          const videoId = videoIdMatch ? videoIdMatch[1] : null;

          let thumbnail = null;

          if (videoId) {
            safeLog(
              "🔍 Searching for Loom thumbnail in scripts for video ID:",
              videoId
            );

            const scripts = document.querySelectorAll("script");
            for (const script of scripts) {
              const content = script.textContent || script.innerHTML;
              if (content) {
                const thumbnailRegex =
                  /https?:\/\/[^"'\s]*loom[^"'\s]*thumbnail[^"'\s]*\.(gif|jpg|jpeg|png|webp)/gi;
                const thumbnailMatches = content.match(thumbnailRegex);
                if (thumbnailMatches && thumbnailMatches.length > 0) {
                  const matchWithVideoId = thumbnailMatches.find((url) =>
                    url.includes(videoId)
                  );
                  thumbnail = matchWithVideoId || thumbnailMatches[0];
                  safeLog(
                    "✅ Found Loom thumbnail in script:",
                    thumbnail
                  );
                  break;
                }

                const cdnRegex =
                  /https?:\/\/cdn\.loom\.com\/[^"'\s]+\.(gif|jpg|jpeg|png|webp)/gi;
                const cdnMatches = content.match(cdnRegex);
                if (cdnMatches && cdnMatches.length > 0) {
                  const matchWithVideoId = cdnMatches.find((url) =>
                    url.includes(videoId)
                  );
                  thumbnail = matchWithVideoId || cdnMatches[0];
                  safeLog(
                    "✅ Found Loom CDN image in script:",
                    thumbnail
                  );
                  break;
                }

                if (
                  content.includes(videoId) &&
                  content.includes("loom.com")
                ) {
                  const imageRegex =
                    /https?:\/\/[^"'\s]*\.(gif|jpg|jpeg|png|webp)/gi;
                  const imageMatches = content.match(imageRegex);
                  if (imageMatches) {
                    const loomImage = imageMatches.find((url) =>
                      url.includes("loom.com")
                    );
                    if (loomImage) {
                      thumbnail = loomImage;
                      safeLog(
                        "✅ Found Loom image URL in script with video ID:",
                        thumbnail
                      );
                      break;
                    }
                  }
                }
              }
            }

            if (!thumbnail) {
              const allImages = document.querySelectorAll("img");
              for (const img of allImages) {
                if (
                  img.src &&
                  img.src.includes("loom.com") &&
                  img.src.includes(videoId)
                ) {
                  thumbnail = img.src;
                  safeLog(
                    "✅ Found Loom thumbnail in DOM fallback:",
                    thumbnail
                  );
                  break;
                }
              }
            }
          }

          return {
            iframeSrc: src,
            videoId: videoId,
            pageUrl: window.location.href,
            pageTitle: document.title,
            thumbnail: thumbnail,
          };
        }

        // Look for video elements with poster attribute
        const videos = document.querySelectorAll("video[poster]");
        for (const video of videos) {
          const poster = video.poster;
          const src = video.src || "";

          if (poster.includes("loom.com") || src.includes("loom.com")) {
            const videoIdMatch = (poster + src).match(/([a-f0-9]{32})/);

            return {
              videoId: videoIdMatch ? videoIdMatch[1] : null,
              pageUrl: window.location.href,
              pageTitle: document.title,
              elementType: "video",
              element: video.className || video.id || "video-element",
              thumbnail: poster,
            };
          }
        }

        const videoElement = document.querySelector(
          "video[data-loom-video-id]"
        );
        if (videoElement) {
          const videoId = videoElement.getAttribute("data-loom-video-id");
          return {
            videoId: videoId,
            pageUrl: window.location.href,
            pageTitle: document.title,
            elementType: "video",
            element:
              videoElement.id || videoElement.className || "video-element",
            thumbnail: videoElement.poster || null,
          };
        }

        const loomVideos = document.querySelectorAll("video");
        for (const video of loomVideos) {
          const src = video.src || video.getAttribute("data-src") || "";
          const poster = video.poster || "";

          if (
            src.includes("loom.com") ||
            poster.includes("loom.com") ||
            video.className.includes("Loom") ||
            video.id.includes("Loom")
          ) {
            let videoId = null;

            let videoIdMatch = src.match(/([a-f0-9]{32})/);
            if (videoIdMatch) {
              videoId = videoIdMatch[1];
            } else {
              videoIdMatch = poster.match(/([a-f0-9]{32})/);
              if (videoIdMatch) {
                videoId = videoIdMatch[1];
              } else {
                videoIdMatch = window.location.href.match(/([a-f0-9]{32})/);
                if (videoIdMatch) {
                  videoId = videoIdMatch[1];
                }
              }
            }

            let thumbnail = poster;

            if (
              !thumbnail ||
              thumbnail.includes("data:image/gif;base64") ||
              thumbnail.length < 50
            ) {
              const thumbnailSelectors = [
                'meta[property="og:image"]',
                'meta[name="twitter:image"]',
                'img[src*="thumbnails"]',
                'img[src*="' + videoId + '"]',
              ];

              for (const selector of thumbnailSelectors) {
                const element = document.querySelector(selector);
                if (element && (element.content || element.src)) {
                  const foundThumbnail = element.content || element.src;
                  if (
                    foundThumbnail &&
                    !foundThumbnail.includes("data:image/gif;base64")
                  ) {
                    thumbnail = foundThumbnail;
                    safeLog(
                      "🖼️ Found better thumbnail via",
                      selector + ":",
                      thumbnail
                    );
                    break;
                  }
                }
              }
            }

            return {
              videoId: videoId,
              pageUrl: window.location.href,
              pageTitle: document.title,
              elementType: "video",
              element: video.id || video.className || "loom-video-element",
              thumbnail: thumbnail || null,
            };
          }
        }

        return null;
      },
    });

    if (results && results[0] && results[0].result) {
      const embedInfo = results[0].result;
      let videoUrl;
      if (embedInfo.iframeSrc) {
        videoUrl = `https://www.loom.com/share/${embedInfo.videoId}`;
      } else if (embedInfo.videoId) {
        videoUrl = `https://www.loom.com/share/${embedInfo.videoId}`;
      }

      logDebug("✅ Sending success response for findLoomEmbed");
      if (sendResponse) {
        sendResponse({
          success: true,
          embedInfo: embedInfo,
          videoUrl: videoUrl,
        });
      }
    } else {
      logDebug("❌ No embed found, sending failure response");
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "No Loom embed found on this page.",
        });
      }
    }
  } catch (error) {
    console.error("❌ Error in findLoomEmbed promise:", error);
    if (sendResponse) {
      sendResponse({
        success: false,
        error: error.message || "Unknown error occurred",
      });
    }
  }
}

export function extractVideoInfo(request, sender, sendResponse) {

  const videoIdMatch = request.url.match(/\/(?:share|embed)\/([a-f0-9]{32})/);
  if (!videoIdMatch) {
    console.error("❌ Could not extract video ID from URL:", request.url);
    if (sendResponse) {
      sendResponse({
        success: false,
        error: "Could not extract video ID from URL.",
      });
    }
    return;
  }

  const videoId = videoIdMatch[1];
  logDebug("✅ Extracted video ID:", videoId);

  resolveLoomVideoMetadata({ videoId, password: request.password })
    .then(({ metadata }) => {
      logDebug("📋 Processing GraphQL response for extractVideoInfo");
      logDebug(
        "📊 Raw metadata object:",
        JSON.stringify(metadata, null, 2)
      );

      if (!metadata) {
        if (sendResponse) {
          sendResponse({ success: false, error: LOOM_UNAVAILABLE_MESSAGE });
        }
      } else if (metadata.__typename === "VideoPasswordMissingOrIncorrect") {
        console.warn("🔒 Video is password protected");
        if (sendResponse) {
          sendResponse({
            success: false,
            error:
              "This video is password-protected. Please provide the correct password.",
          });
        }
      } else if (metadata.status === "error") {
        console.error("❌ Video processing error:", metadata.message);
        if (sendResponse) {
          sendResponse({
            success: false,
            error: `Video processing error: ${metadata.message}`,
          });
        }
      } else {
        const duration = metadata.video_properties?.duration || 0;
        const videoInfo = {
          title: metadata.name || `Loom Video ${videoId}`,
          owner: metadata.owner?.display_name || null,
          duration,
          width: metadata.video_properties?.width || null,
          height: metadata.video_properties?.height || null,
          description: metadata.description || null,
          url: request.url,
        };
        logDebug("✅ Video info extracted successfully:", metadata.name);
        logDebug("🕐 API Duration (seconds):", duration);
        logDebug("🕐 API Duration (formatted):", Math.floor(duration / 60) + ":" + (duration % 60).toString().padStart(2, '0'));
        logDebug(
          "📦 Final videoInfo object being returned:",
          JSON.stringify(videoInfo, null, 2)
        );
        if (sendResponse) {
          sendResponse({
            success: true,
            videoInfo: videoInfo,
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
