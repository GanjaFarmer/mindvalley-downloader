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
        safeLog("🔍 Searching for YouTube embeds in page...");

        const extractYouTubeId = (url) => {
          const patterns = [
            /(?:youtube\.com\/watch\?v=|youtu\.be\/)([a-zA-Z0-9_-]{11})/,
            /youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
            /youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
            /m\.youtube\.com\/watch\?v=([a-zA-Z0-9_-]{11})/,
            /youtube-nocookie\.com\/embed\/([a-zA-Z0-9_-]{11})/,
          ];

          for (const pattern of patterns) {
            const match = url.match(pattern);
            if (match) {
              return match[1];
            }
          }
          return null;
        };

        // Look for YouTube iframes
        const iframe = document.querySelector(
          'iframe[src*="youtube.com/embed"], iframe[src*="youtube-nocookie.com/embed"], iframe[src*="youtu.be"]'
        );
        if (iframe && iframe.src) {
          const videoId = extractYouTubeId(iframe.src);
          if (videoId) {
            safeLog("✅ Found YouTube iframe embed:", videoId);
            return {
              type: "iframe",
              src: iframe.src,
              videoId: videoId,
              id: videoId,
              title:
                iframe.title ||
                iframe.getAttribute("aria-label") ||
                `YouTube Video ${videoId}`,
              url: `https://www.youtube.com/watch?v=${videoId}`,
              iframeSrc: iframe.src,
              element: iframe,
              platform: "YouTube",
              source: "iframe_embed",
              pageUrl: window.location.href,
              pageTitle: document.title,
            };
          }
        }

        // Look for YouTube links
        const youtubeLink = document.querySelector(
          'a[href*="youtube.com/watch"], a[href*="youtu.be/"]'
        );
        if (youtubeLink && youtubeLink.href) {
          const videoId = extractYouTubeId(youtubeLink.href);
          if (videoId) {
            safeLog("✅ Found YouTube link:", videoId);
            return {
              type: "link",
              src: youtubeLink.href,
              videoId: videoId,
              id: videoId,
              title:
                youtubeLink.textContent.trim() ||
                youtubeLink.getAttribute("aria-label") ||
                `YouTube Video ${videoId}`,
              url: youtubeLink.href,
              element: youtubeLink,
              platform: "YouTube",
              source: "link",
              pageUrl: window.location.href,
              pageTitle: document.title,
            };
          }
        }

        // Check if we're on a YouTube page directly
        if (window.location.href.includes("youtube.com/watch")) {
          const videoId = extractYouTubeId(window.location.href);
          if (videoId) {
            safeLog("✅ Found YouTube page:", videoId);
            return {
              type: "page",
              src: window.location.href,
              videoId: videoId,
              id: videoId,
              title:
                document.title.replace(" - YouTube", "") ||
                `YouTube Video ${videoId}`,
              url: window.location.href,
              platform: "YouTube",
              source: "direct_page",
              pageUrl: window.location.href,
              pageTitle: document.title,
            };
          }
        }

        safeLog("❌ No YouTube embeds found");
        return null;
      },
    });

    if (results && results[0] && results[0].result) {
      const embedInfo = results[0].result;
      logDebug("✅ Found YouTube embed:", embedInfo);

      try {
        const videoId = embedInfo.videoId || embedInfo.id;
        const oembedUrl = `https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`;
        const response = await fetch(oembedUrl);

        let videoInfo = {
          id: videoId,
          title: embedInfo.title || `YouTube Video ${videoId}`,
          thumbnail: `https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`,
          url: `https://www.youtube.com/watch?v=${videoId}`,
          platform: "youtube",
          isYouTubeVideo: true,
          files: [],
          message:
            "YouTube videos are displayed for reference only. Use the original YouTube URL to access the video.",
        };

        if (response.ok) {
          const data = await response.json();
          videoInfo = {
            ...videoInfo,
            title: data.title || videoInfo.title,
            author: data.author_name || "Unknown Channel",
            width: data.width,
            height: data.height,
          };
        }

        if (sendResponse) {
          sendResponse({
            success: true,
            embedInfo: embedInfo,
            videoInfo: videoInfo,
          });
        }
      } catch (error) {
        console.error("❌ Error extracting YouTube video info:", error);
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "Could not extract YouTube video information.",
          });
        }
      }
    } else {
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "No YouTube embed found on this page.",
        });
      }
    }
  } catch (error) {
    console.error("❌ Error in findYouTubeEmbed:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export async function extractVideoInfo(request, sender, sendResponse) {
  try {
    const info = await this.client.extract(request.url);
    if (sendResponse) sendResponse({ success: true, videoInfo: { ...info, platform: 'YouTube', isYouTubeVideo: true } });
  } catch (e) {
    if (sendResponse) sendResponse({ success: false, error: e.message });
  }
}
