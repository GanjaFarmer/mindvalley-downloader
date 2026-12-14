import { extractSkoolPagePropsData } from '../skool-detector.js';
import { logDebug } from '../../log.js';
import {
  findAuthenticatedSkoolM3u8FromPerformance,
  pickBestVisibleElement,
  getElementViewportIntersectionArea,
  getLikelyPlayingBonus,
} from './skool-utils.js';

export function findSkoolNativeVideo() {
  logDebug("🔍 FINAL FIX: Searching for Skool native videos (all patterns)...");
  logDebug("🔍 FINAL FIX: This should show if the Loom fix took effect");
  logDebug("🔍 DEBUG: Current URL is:", window.location.href);
  logDebug("🔍 DEBUG: Time loaded:", new Date().toISOString());

  // Only process if we're on a Skool domain
  if (!window.location.hostname.includes("skool.com")) {
    logDebug("🔍 Not on Skool domain, skipping Skool detection");
    return null;
  }

  // EARLY EXIT: If the page clearly contains a Wistia embed/player, defer to Wistia detector
  try {
    const hasWistiaClass = !!document.querySelector('.wistia_embed, [class*="wistia_async_"]');
    const hasWistiaIframe = !!document.querySelector('iframe[src*="wistia.com"], iframe[src*="wistia.net"]');
    const hasWistiaSource = !!document.querySelector('video source[src*="wistia.com"], video[src*="wistia.com"], source[src*="wistia.com"]');
    if (hasWistiaClass || hasWistiaIframe || hasWistiaSource) {
      logDebug('🎬 Wistia embed detected on Skool page — deferring to Wistia detector');
      return null;
    }
  } catch (_) {}

  // PRIORITY -1: Check for Loom video elements specifically (highest priority)
  logDebug("🔍 PRIORITY -1: Checking for Loom video elements...");
  const loomVideoElements = document.querySelectorAll(
    'video[id*="Loom"], video[data-loom-video-id]'
  );

  if (loomVideoElements.length > 0) {
    logDebug(`✅ Found ${loomVideoElements.length} Loom video element(s)`);

    const loomElement = pickBestVisibleElement(Array.from(loomVideoElements)) || loomVideoElements[0];
    const loomVideoId = loomElement.getAttribute("data-loom-video-id");

    if (loomVideoId) {
      // Extract the full video ID from the page or construct the Loom URL
      const pagePropsInfo = extractSkoolPagePropsData();

      // Try to get video info from page props if available
      if (
        pagePropsInfo &&
        pagePropsInfo.videoLink &&
        pagePropsInfo.videoLink.includes("loom.com")
      ) {
        logDebug(
          "🎬 Found Loom video with page props data:",
          pagePropsInfo.videoLink
        );
        return {
          id: pagePropsInfo.id,
          playbackId: pagePropsInfo.id,
          title: pagePropsInfo.title,
          url: pagePropsInfo.videoLink, // Use the Loom URL directly
          m3u8Url: pagePropsInfo.videoStream,
          thumbnail: pagePropsInfo.thumbnail,
          videoLink: pagePropsInfo.videoLink,
          element: loomElement,
          platform: "Loom", // Force Loom platform
          source: "loom_video_element",
          pageUrl: window.location.href,
          pageTitle: document.title,
          isSkoolNative: false,
          duration: pagePropsInfo.duration,
        };
      } else {
        // Fallback: construct Loom URL from the data-loom-video-id if it's a full ID
        logDebug(
          "🎬 Found Loom video element without page props, using video ID:",
          loomVideoId
        );
        // Note: The data-loom-video-id might be truncated, so we'll try to get the full ID from page props
      }
    }
  }

  // PRIORITY 0: Check for native video elements with blob sources
  logDebug("🔍 PRIORITY 0: Checking for native video elements with blob sources...");
  const videoElements = document.querySelectorAll('video[src^="blob:"]');

  if (videoElements.length > 0) {
    logDebug(`✅ Found ${videoElements.length} native video element(s) with blob source`);

    // Try to extract video info from page props data
    const pagePropsInfo = extractSkoolPagePropsData();

    if (pagePropsInfo) {
      logDebug("✅ Found video info in page props data");
      logDebug("🔍 DEBUG: pagePropsInfo.videoLink =", pagePropsInfo.videoLink);

      // If props indicate Wistia explicitly, let Wistia detector handle it
      try {
        const linkIsWistia = pagePropsInfo.videoLink && /wistia\.(com|net)/.test(pagePropsInfo.videoLink);
        const streamIsWistia = pagePropsInfo.videoStream && /wistia\.(com|net)/.test(pagePropsInfo.videoStream);
        if (linkIsWistia || streamIsWistia) {
          logDebug('🎬 Wistia URL found in Skool props — deferring to Wistia detector');
          return null;
        }
      } catch (_) {}

      // Check if this is actually a different platform's video embedded in Skool
      let platform = null;
      let isSkoolNative = false;

      // RESILIENT PLATFORM DETECTION: Check what's actually being served by the player
      // Don't trust metadata URLs blindly - prioritize actual video player sources
      
      let actualPlayerSource = null;
      let isSkoolNativePlayer = false;
      
      // Check actual video element sources (blob URLs indicate native serving)
      if (videoElements.length > 0) {
        const videoElement = videoElements[0];
        if (videoElement.src && videoElement.src.startsWith("blob:")) {
          logDebug("🔍 PLAYER CHECK: Found blob video source - indicates native serving");
          actualPlayerSource = "blob";
          isSkoolNativePlayer = true;
        }
      }
      
      // Check mux-player elements (Skool's native video infrastructure)
      const muxPlayerElements = document.querySelectorAll("mux-player");
      if (muxPlayerElements.length > 0) {
        logDebug("🔍 PLAYER CHECK: Found mux-player elements - indicates Skool native infrastructure");
        isSkoolNativePlayer = true;
        
        // Check for playback-id which indicates native Skool video
        for (const muxPlayer of muxPlayerElements) {
          const playbackId = muxPlayer.getAttribute("playback-id");
          if (playbackId) {
            logDebug("🔍 PLAYER CHECK: Found mux-player with playback-id:", playbackId);
            actualPlayerSource = "mux-native";
            break;
          }
        }
      }
      
      // Check videoStream for actual streaming URLs (these are what's actually served)
      let actualStreamingSource = null;
      if (pagePropsInfo.videoStream) {
        if (pagePropsInfo.videoStream.includes("skool.com") || 
            pagePropsInfo.videoStream.includes("stream.video.skool.com") ||
            // Also detect CDN-hosted streams (like Bunny CDN) when on Skool domain
            (window.location.hostname.includes('skool.com') && pagePropsInfo.videoStream.includes('b-cdn.net') && pagePropsInfo.videoStream.includes('.m3u8'))) {
          logDebug("🔍 STREAM CHECK: videoStream points to Skool infrastructure:", pagePropsInfo.videoStream);
          actualStreamingSource = "skool-native";
        }
      }
      
      // DECISION LOGIC: Player evidence trumps metadata URLs
      if (isSkoolNativePlayer || actualStreamingSource === "skool-native") {
        platform = "Skool";
        isSkoolNative = true;
        logDebug("🎓 CONFIRMED SKOOL NATIVE VIDEO based on player evidence:");
        logDebug("  - Native player detected:", isSkoolNativePlayer);
        logDebug("  - Native streaming source:", actualStreamingSource === "skool-native");
        logDebug("  - Metadata videoLink (may be original source):", pagePropsInfo.videoLink);
        
        // The videoLink in metadata might be the original source (e.g., Loom)
        // but the actual video is being served natively by Skool
        if (pagePropsInfo.videoLink && !pagePropsInfo.videoLink.includes("skool.com")) {
          logDebug("🔍 NOTE: Metadata shows original source was:", pagePropsInfo.videoLink);
          logDebug("🔍 NOTE: But video is being served natively by Skool infrastructure");
        }
      } else if (pagePropsInfo.videoLink) {
        // Only trust metadata URLs if we don't have native player evidence
        logDebug("🔍 FALLBACK: No native player evidence, checking metadata videoLink:", pagePropsInfo.videoLink);

        if (pagePropsInfo.videoLink.includes("loom.com")) {
          logDebug("🎬 DETECTED LOOM VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          logDebug("🔍 DEBUG: Returning null - this should be handled by Loom detection");
          return null;
        } else if (pagePropsInfo.videoLink.includes("vimeo.com")) {
          logDebug("🎬 DETECTED VIMEO VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          logDebug("🔍 DEBUG: Returning null - this should be handled by Vimeo detection");
          return null;
        } else if (
          pagePropsInfo.videoLink.includes("youtube.com") ||
          pagePropsInfo.videoLink.includes("youtu.be")
        ) {
          logDebug("🎬 DETECTED YOUTUBE VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          logDebug("🔍 DEBUG: Returning null - this should be handled by YouTube detection");
          return null;
        } else if (pagePropsInfo.videoLink.includes("wistia.com")) {
          logDebug("🎬 DETECTED WISTIA VIDEO EMBEDDED IN SKOOL:", pagePropsInfo.videoLink);
          logDebug("🔍 DEBUG: Returning null - this should be handled by Wistia detection");
          return null;
        } else if (
          pagePropsInfo.videoLink.includes("skool.com") ||
          pagePropsInfo.videoLink.includes("video.skool.com")
        ) {
          platform = "Skool";
          isSkoolNative = true;
          logDebug("🎓 DETECTED GENUINE SKOOL NATIVE VIDEO:", pagePropsInfo.videoLink);
        } else {
          logDebug("🔍 DEBUG: videoLink doesn't match any known platforms, checking for native evidence");
          // Continue to native video checks below
        }
      } else {
        logDebug("🔍 DEBUG: No videoLink found in pagePropsInfo, checking if this is truly a Skool native video");

        // Only consider it a Skool native video if we have clear evidence:
        // 1. We're on a Skool domain AND
        // 2. We have actual native video URLs (blob: or skool.com video URLs) AND
        // 3. We have a videoStream that looks like an actual streaming URL
        const hasNativeVideoElement =
          videoElements.length > 0 &&
          Array.from(videoElements).some(
            (v) =>
              v.src &&
              (v.src.startsWith("blob:") || v.src.includes("skool.com"))
          );
        const hasValidVideoStream =
          pagePropsInfo.videoStream &&
          (pagePropsInfo.videoStream.includes("skool.com") ||
            pagePropsInfo.videoStream.includes(".m3u8") ||
            pagePropsInfo.videoStream.includes(".mpd") ||
            // Also detect CDN-hosted streams (like Bunny CDN) when on Skool domain
            (window.location.hostname.includes('skool.com') && pagePropsInfo.videoStream.includes('b-cdn.net')));

        if (
          window.location.hostname.includes("skool.com") &&
          hasNativeVideoElement &&
          hasValidVideoStream
        ) {
          platform = "Skool";
          isSkoolNative = true;
          logDebug("🎓 DETECTED SKOOL NATIVE VIDEO with proper native video sources");
        } else {
          logDebug("🔍 DEBUG: No clear evidence this is a Skool native video");
          logDebug("🔍 DEBUG: hasNativeVideoElement:", hasNativeVideoElement);
          logDebug("🔍 DEBUG: hasValidVideoStream:", hasValidVideoStream);
          logDebug("🔍 DEBUG: Returning null - insufficient evidence of Skool native video");
          return null; // Let other detection methods run
        }
      }

      logDebug("🔍 DEBUG: Final platform detection result:", {
        platform: platform,
        isSkoolNative: isSkoolNative,
        videoLink: pagePropsInfo.videoLink,
      });

      // Prefer the actual streaming URL for native Skool videos to avoid
      // misrouting by URL sniffing elsewhere. For non-native (embeds), the
      // detector returns null earlier to let the specific platform handle it.
      const effectiveUrl = isSkoolNative
        ? (pagePropsInfo.videoStream || pagePropsInfo.videoLink)
        : (pagePropsInfo.videoLink || pagePropsInfo.videoStream);

      return {
        id: pagePropsInfo.id,
        playbackId: pagePropsInfo.id,
        title: pagePropsInfo.title,
        url: effectiveUrl,
        m3u8Url: pagePropsInfo.videoStream,
        thumbnail: pagePropsInfo.thumbnail,
        videoLink: pagePropsInfo.videoLink,
        element: videoElements[0],
        platform: platform,
        source: "native_video_props",
        pageUrl: window.location.href,
        pageTitle: document.title,
        isSkoolNative: isSkoolNative,
        duration: pagePropsInfo.duration,
      };
    }

    // Fallback if no props data found but we have video elements on Skool domain
    logDebug("⚠️ No page props data found, extracting from DOM as fallback");
    const title = document.title || "Skool Video";

    // Basic thumbnail extraction attempt
    let thumbnail = null;
    const possibleThumbnails = document.querySelectorAll('img[src*="thumbnail"], img[src*="preview"]');
    if (possibleThumbnails.length > 0) {
      thumbnail = possibleThumbnails[0].src;
    }

    logDebug("✅ Using fallback Skool native video detection");
    const videoElement = pickBestVisibleElement(Array.from(videoElements)) || videoElements[0];
    logDebug("🔍 VideoElement src:", videoElement?.src);

    return {
      id: "skool-native-video",
      playbackId: "skool-native-video", 
      title: title,
      url: videoElement?.src,
      m3u8Url: null,
      thumbnail: thumbnail,
      element: videoElement,
      platform: "Skool",
      source: "native_video_blob",
      pageUrl: window.location.href,
      pageTitle: document.title,
      isSkoolNative: true,
    };
  }

  // PRIORITY 2: Look for mux-player elements in the DOM (existing logic)
  logDebug("🔍 PRIORITY 2: Searching for Skool native videos (mux-player)...");
  const muxPlayerElements = document.querySelectorAll("mux-player");

  if (muxPlayerElements.length === 0) {
    logDebug("❌ No mux-player elements found");
    return null;
  }

  const sortedMuxPlayers = Array.from(muxPlayerElements)
    .filter((el) => !!el.getAttribute("playback-id"))
    .sort((a, b) => (getElementViewportIntersectionArea(b) + getLikelyPlayingBonus(b)) - (getElementViewportIntersectionArea(a) + getLikelyPlayingBonus(a)));

  for (const muxPlayer of sortedMuxPlayers) {
    try {
      // Extract playback ID from playback-id attribute (this is the key!)
      const playbackId = muxPlayer.getAttribute("playback-id");
      if (!playbackId) {
        continue;
      }

      logDebug("✅ Found Skool native video with playback ID:", playbackId);

      // PRIORITY 1: Look for authenticated URLs directly in active DOM elements FIRST
      let m3u8Url = null;
      let thumbnail = null;

      logDebug("🔍 PRIORITY 1: Scanning active DOM for authenticated URLs...");

      // Check mux-video elements inside the current muxPlayer's Shadow DOM
      let muxVideoElements = [];

      // Try to access Shadow DOM first
      if (muxPlayer.shadowRoot) {
        muxVideoElements = muxPlayer.shadowRoot.querySelectorAll("mux-video");
        logDebug(`🔍 Found ${muxVideoElements.length} mux-video elements in Shadow DOM`);
      } else {
        // Fallback to regular DOM (in case shadow DOM is not used)
        muxVideoElements = muxPlayer.querySelectorAll("mux-video");
        logDebug(`🔍 Found ${muxVideoElements.length} mux-video elements in regular DOM (no shadow root)`);
      }

      for (const muxVideo of muxVideoElements) {
        const videoSrc = muxVideo.getAttribute("src") || muxVideo.src;
        const castSrc = muxVideo.getAttribute("cast-src");

        logDebug("🔍 Checking mux-video element from Shadow DOM:");
        logDebug("🔍 All mux-video attributes:");
        Array.from(muxVideo.attributes).forEach((attr) => {
          const value = attr.value.length > 150 ? attr.value.substring(0, 150) + "..." : attr.value;
          logDebug(`   ${attr.name}: ${value}`);
        });

        // Check both src and cast-src attributes for authenticated URLs
        if (videoSrc && videoSrc.includes("token=") && videoSrc.includes(playbackId)) {
          m3u8Url = videoSrc;
          logDebug("✅ FOUND AUTHENTICATED M3U8 URL in Shadow DOM mux-video src:", m3u8Url);
          break;
        } else if (castSrc && castSrc.includes("token=") && castSrc.includes(playbackId)) {
          m3u8Url = castSrc;
          logDebug("✅ FOUND AUTHENTICATED M3U8 URL in Shadow DOM mux-video cast-src:", m3u8Url);
          break;
        }
      }

      // If the player no longer exposes the authenticated URL in DOM attributes,
      // fall back to the actual network activity captured by Resource Timing.
      if (!m3u8Url) {
        const perfUrl = findAuthenticatedSkoolM3u8FromPerformance(playbackId);
        if (perfUrl) {
          m3u8Url = perfUrl;
          logDebug("✅ FOUND AUTHENTICATED M3U8 URL via performance entries:", m3u8Url);
        } else {
          logDebug("⚠️ No authenticated M3U8 URL found in performance entries for playbackId:", playbackId);
        }
      }

      // Try to extract video info from page props data
      const pagePropsInfo = extractSkoolPagePropsData();

      // Try to extract thumbnail using comprehensive approach from working version
      logDebug("🖼️ DEBUG: pagePropsInfo for thumbnail:", pagePropsInfo?.thumbnail);
      if (pagePropsInfo?.thumbnail) {
        thumbnail = pagePropsInfo.thumbnail;
        logDebug("✅ Found thumbnail in pagePropsInfo:", thumbnail);
      } else {
        logDebug("🔍 PRIORITY 2: Searching for thumbnail in DOM media-poster-image elements...");
        
        // First check in the current muxPlayer's shadow DOM for media-poster-image
        let posterElements = [];
        if (muxPlayer.shadowRoot) {
          posterElements = muxPlayer.shadowRoot.querySelectorAll("media-poster-image[src]");
          logDebug(`🔍 Found ${posterElements.length} media-poster-image elements in Shadow DOM`);
        } else {
          posterElements = muxPlayer.querySelectorAll("media-poster-image[src]");
          logDebug(`🔍 Found ${posterElements.length} media-poster-image elements in regular DOM (no shadow root)`);
        }

        for (const posterElement of posterElements) {
          const posterSrc = posterElement.getAttribute("src") || posterElement.src;
          logDebug(`🔍 Checking media-poster-image src: ${posterSrc ? posterSrc.substring(0, 100) + "..." : "null"}`);

          if (posterSrc && posterSrc.includes("thumbnail.webp")) {
            thumbnail = posterSrc;
            logDebug("✅ FOUND THUMBNAIL URL in Shadow DOM media-poster-image:", thumbnail.substring(0, 150) + "...");
            break;
          }
        }

        // If not found in current player, check all mux-players on the page
        if (!thumbnail) {
          const allMuxPlayers = document.querySelectorAll("mux-player");
          logDebug(`🔍 Searching all ${allMuxPlayers.length} mux-player elements for media-poster-image`);

          for (const otherPlayer of allMuxPlayers) {
            let otherPosterElements = [];
            if (otherPlayer.shadowRoot) {
              otherPosterElements = otherPlayer.shadowRoot.querySelectorAll("media-poster-image[src]");
            } else {
              otherPosterElements = otherPlayer.querySelectorAll("media-poster-image[src]");
            }

            for (const posterElement of otherPosterElements) {
              const posterSrc = posterElement.getAttribute("src") || posterElement.src;
              if (posterSrc && posterSrc.includes("thumbnail.webp") && posterSrc.includes(playbackId)) {
                thumbnail = posterSrc;
                logDebug("✅ FOUND THUMBNAIL URL in other mux-player media-poster-image:", thumbnail.substring(0, 150) + "...");
                break;
              }
            }

            if (thumbnail) break;
          }
        }

        // Final fallback: Try to extract from mux-player poster attribute
        if (!thumbnail) {
          const muxPlayerPoster = muxPlayer.getAttribute("poster");
          if (muxPlayerPoster) {
            thumbnail = muxPlayerPoster;
            logDebug("✅ Found thumbnail from mux-player poster:", thumbnail);
          } else {
            logDebug("❌ No thumbnail found in any method");
          }
        }
      }

      let videoInfo = {
        id: playbackId,
        playbackId: playbackId,
        title: pagePropsInfo?.title || document.title || "Skool Video",
        url: m3u8Url || (pagePropsInfo?.videoStream),
        m3u8Url: m3u8Url || (pagePropsInfo?.videoStream),
        thumbnail: thumbnail,
        element: muxPlayer,
        platform: "Skool",
        source: "mux_player_shadow_dom",
        pageUrl: window.location.href,
        pageTitle: document.title,
        isSkoolNative: true,
        duration: pagePropsInfo?.duration,
      };

      if (videoInfo.url) {
        logDebug("✅ Successfully extracted Skool native video with authenticated URL");
        return videoInfo;
      } else {
        logDebug("❌ No authenticated URL found for this mux-player");
        logDebug("❌ This means the mux-video elements don't have the expected authenticated URLs");
        logDebug("❌ playbackId:", playbackId);
        logDebug("❌ Available mux-video elements:", document.querySelectorAll("mux-video").length);
      }
    } catch (error) {
      console.error("❌ Error processing mux-player:", error);
    }
  }

  logDebug("❌ No Skool native videos found");
  return null;
}
