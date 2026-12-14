import { logDebug } from '../../log.js';

export async function extractInfo(url) {
  logDebug("🔍 extractVimeoInfo called with URL:", url);

  if (url.includes("/review/")) {
    const videoInfo = await this.extractVideoInfoFromReviewPage(url);
    if (videoInfo) {
      logDebug(
        "✅ Video info extracted successfully from review page:",
        videoInfo
      );
      return {
        platform: "Vimeo",
        url: url,
        ...videoInfo,
      };
    }
  }

  if (url.includes("/ondemand/")) {
    const videoInfo = await this.extractVideoInfoFromOnDemandPage(url);
    if (videoInfo) {
      logDebug(
        "✅ Video info extracted successfully from on-demand page:",
        videoInfo
      );
      return {
        platform: "Vimeo",
        url: url,
        ...videoInfo,
      };
    }
  }

  if (url.includes("/event/")) {
    const videoInfo = await this.extractVideoInfoFromEventPage(url);
    if (videoInfo) {
      logDebug(
        "✅ Video info extracted successfully from event page:",
        videoInfo
      );
      return {
        platform: "Vimeo",
        url: url,
        ...videoInfo,
      };
    }
  }

  const vimeoPattern =
    /https?:\/\/(?:(?:www|player)\.)?vimeo\.com\/(?:(?:(?!(?:channels|album|showcase)\/[^/?#]+\/?(?:$|[?#])|[^/]+\/review\/|ondemand\/)(?:(?!event\/).*?\/)??(?:(?:play_redirect_hls|moogaloop\.swf)\?clip_id=)?(?:videos?\/)?)(\d+)(?:\/?([\da-f]{10}))?|(?:channels|groups)\/[^/?#]+\/videos\/(\d+)|album\/\d+\/video\/(\d+)|event\/(\d+)(?:\/videos\/(\d+))?)/;

  const match = url.match(vimeoPattern);
  let videoId = null;
  let unlistedHash = null;

  if (match) {
    videoId = match[1] || match[3] || match[4] || match[5] || match[6];
    unlistedHash = match[2];
    logDebug("🔍 URL parsing results:", {
      videoId,
      unlistedHash,
      fullMatch: match[0],
    });
  }

  if (!videoId) {
    console.error("❌ Could not extract video ID from URL:", url);
    return null;
  }

  logDebug("✅ Extracted video ID:", videoId);

  logDebug("🔄 Trying HTML player config extraction...");
  try {
    const htmlInfo = await this.extractVideoInfoFromPageHtml(url, videoId, unlistedHash);
    if (htmlInfo) {
      logDebug("✅ Video info extracted successfully from HTML:", htmlInfo);
      return {
        platform: "Vimeo",
        url: url,
        ...htmlInfo,
      };
    }
  } catch (error) {
    logDebug("⚠️ HTML extraction failed:", error?.message || error);
  }

  logDebug("🔄 Trying web client API...");
  try {
    const videoInfo = await this.extractVideoInfoFromAPI(
      videoId,
      unlistedHash
    );
    if (videoInfo) {
      logDebug(
        "✅ Video info extracted successfully with web client:",
        videoInfo
      );
      return {
        platform: "Vimeo",
        url: url,
        ...videoInfo,
      };
    } else {
      console.warn("⚠️ Web client returned null");
    }
  } catch (error) {
    console.warn("⚠️ Web client failed with error:", error);
  }

  console.error("❌ All extraction approaches failed");
  return null;
}

