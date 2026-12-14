import { logDebug, logMemory } from './skool-logger.js';

export async function findVideo(request, sender, sendResponse) {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    // Use content script messaging instead of executeScript to get updated platform detection
    const response = await chrome.tabs.sendMessage(tab.id, {
      action: "findSkoolNativeVideo",
    });

    const skoolVideo = response?.success ? response.embedInfo : null;
    logDebug("🎓 Skool native video result:", skoolVideo);

    if (skoolVideo) {
      // Ensure thumbnail information is properly preserved in response
      const videoResponse = {
        ...skoolVideo,
        thumbnail: skoolVideo.thumbnail || null,
      };

      logDebug(
        `🎓 Skool video found with thumbnail: ${
          videoResponse.thumbnail ? "Available" : "Not available"
        }`
      );

      if (sendResponse) {
        sendResponse({
          success: true,
          embedInfo: videoResponse,
          videoInfo: videoResponse,
        });
      }
    } else {
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "No Skool native video found on this page.",
        });
      }
    }
  } catch (error) {
    console.error("❌ Error in findSkoolNativeVideo:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export async function getAllVideos(request, sender, sendResponse) {
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => {
        if (typeof findAllSkoolNativeVideos === "function") {
          return findAllSkoolNativeVideos();
        } else {
          console.error("findAllSkoolNativeVideos function not available");
          return [];
        }
      },
    });

    const allSkoolVideos = results?.[0]?.result || [];

    // Ensure thumbnail information is properly preserved for all videos
    const videosWithThumbnails = allSkoolVideos.map((video) => ({
      ...video,
      thumbnail: video.thumbnail || null,
    }));

    logDebug("🎓 All Skool native videos result:", videosWithThumbnails);
    logDebug(
      `🎓 Found ${videosWithThumbnails.length} videos, ${
        videosWithThumbnails.filter((v) => v.thumbnail).length
      } with thumbnails`
    );

    if (sendResponse) {
      sendResponse({
        success: true,
        embeds: videosWithThumbnails,
        videoInfo:
          videosWithThumbnails.length > 0 ? videosWithThumbnails[0] : null,
      });
    }
  } catch (error) {
    console.error("❌ Error in getAllSkoolNativeVideos:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message, embeds: [] });
    }
  }
}
