/**
 * Video Detector Coordinator
 * 
 * Coordinates all platform-specific detectors and provides a unified interface
 * for detecting videos across all supported platforms.
 */

import { findLoomEmbed, findAllLoomEmbeds, isLoomDomain } from './loom-detector.js';
import { findVimeoEmbed, extractVimeoPageInfo, isVimeoDomain, extractVimeoEmbedInfo } from './vimeo-detector.js';
import { findYouTubeEmbed, extractYouTubePageInfo, isYouTubeDomain } from './youtube-detector.js';
import { findWistiaEmbed, isWistiaDomain } from './wistia-detector.js';
import { findSproutEmbed, findAllSproutEmbeds, isSproutDomain } from './sprout-detector.js';
import { findMindvalleyNativeVideo, findAllMindvalleyNativeVideos, isMindvalleyDomain } from './mindvalley-detector-working.js';
import { detectGenericVideoSources } from './video/generic-media.js';
import { logDebug } from '../log.js';

export { detectGenericVideoSources };

/**
 * Detect videos using all available platform detectors
 * @returns {Object|null} Video information with platform details or null
 */
export function detectVideo() {
  logDebug("🔍 Starting unified video detection...");
  
  const currentUrl = window.location.href;
  logDebug("🔍 Current URL:", currentUrl);

  // Third-party sites - look for embeds only (not native content)
  if (!isLoomDomain() && !isVimeoDomain() && !isYouTubeDomain() && 
      !isWistiaDomain() && !isSproutDomain() && !isMindvalleyDomain()) {
    logDebug("🔍 Third-party site - checking for embeds only");
    
    // Check for embeds in priority order
    const loomEmbed = findLoomEmbed();
    if (loomEmbed) {
      logDebug("✅ Found Loom embed on third-party site");
      return { ...loomEmbed, platform: "Loom" };
    }

    const vimeoEmbed = findVimeoEmbed();
    if (vimeoEmbed) {
      logDebug("✅ Found Vimeo embed on third-party site");
      return { ...vimeoEmbed, platform: "Vimeo" };
    }

    const youtubeEmbed = findYouTubeEmbed();
    if (youtubeEmbed) {
      logDebug("✅ Found YouTube embed on third-party site");
      return { ...youtubeEmbed, platform: "YouTube" };
    }

    const wistiaEmbed = findWistiaEmbed();
    if (wistiaEmbed) {
      logDebug("✅ Found Wistia embed on third-party site");
      return { ...wistiaEmbed, platform: "Wistia" };
    }

    const sproutEmbed = findSproutEmbed();
    if (sproutEmbed) {
      logDebug("✅ Found SproutVideo embed on third-party site");
      return { ...sproutEmbed, platform: "SproutVideo" };
    }

    logDebug("❌ No video embeds found on third-party site");
    return null;
  }

  // Platform-specific sites - check embeds first, then native content
  
  // Loom domain
  if (isLoomDomain()) {
    logDebug("🔍 On Loom domain - checking for content");
    const loomEmbed = findLoomEmbed();
    if (loomEmbed) return { ...loomEmbed, platform: "Loom" };
  }

  // Vimeo domain
  if (isVimeoDomain()) {
    logDebug("🔍 On Vimeo domain - checking for content");
    const vimeoInfo = extractVimeoPageInfo();
    if (vimeoInfo) return { ...vimeoInfo, platform: "Vimeo" };
    
    const vimeoEmbed = findVimeoEmbed();
    if (vimeoEmbed) return { ...vimeoEmbed, platform: "Vimeo" };
  }

  // YouTube domain
  if (isYouTubeDomain()) {
    logDebug("🔍 On YouTube domain - checking for content");
    const youtubeInfo = extractYouTubePageInfo();
    if (youtubeInfo) return { ...youtubeInfo, platform: "YouTube" };
  }

  // Wistia domain
  if (isWistiaDomain()) {
    logDebug("🔍 On Wistia domain - checking for content");
    const wistiaEmbed = findWistiaEmbed();
    if (wistiaEmbed) return { ...wistiaEmbed, platform: "Wistia" };
  }

  // SproutVideo domain
  if (isSproutDomain()) {
    logDebug("🔍 On SproutVideo domain - checking for content");
    const sproutEmbed = findSproutEmbed();
    if (sproutEmbed) return { ...sproutEmbed, platform: "SproutVideo" };
  }

  // Mindvalley domain - comprehensive check
  if (isMindvalleyDomain()) {
    logDebug("🔍 On Mindvalley domain - checking for native and embedded content");
    
    // First check for Mindvalley native videos
    const mindvalleyInfo = findMindvalleyNativeVideo();
    if (mindvalleyInfo) {
      logDebug("✅ Found video on Mindvalley page, detected platform:", mindvalleyInfo.platform);
      return mindvalleyInfo;
    }

    // Then check for embeds of other platforms
    const loomEmbed = findLoomEmbed();
    if (loomEmbed) {
      logDebug("✅ Found Loom embed on Mindvalley page");
      return { ...loomEmbed, platform: "Loom", embeddedIn: "Mindvalley" };
    }

    const vimeoEmbed = findVimeoEmbed();
    if (vimeoEmbed) {
      logDebug("✅ Found Vimeo embed on Mindvalley page");
      return { ...vimeoEmbed, platform: "Vimeo", embeddedIn: "Mindvalley" };
    }

    const youtubeEmbed = findYouTubeEmbed();
    if (youtubeEmbed) {
      logDebug("✅ Found YouTube embed on Mindvalley page");
      return { ...youtubeEmbed, platform: "YouTube", embeddedIn: "Mindvalley" };
    }

    const wistiaEmbed = findWistiaEmbed();
    if (wistiaEmbed) {
      logDebug("✅ Found Wistia embed on Mindvalley page");
      return { ...wistiaEmbed, platform: "Wistia", embeddedIn: "Mindvalley" };
    }

    const sproutEmbed = findSproutEmbed();
    if (sproutEmbed) {
      logDebug("✅ Found SproutVideo embed on Mindvalley page");
      return { ...sproutEmbed, platform: "SproutVideo", embeddedIn: "Mindvalley" };
    }

    // Important: Mindvalley pages often include short-lived or hotlink-protected
    // HLS URLs in <video>/<source> tags (ex: assets.mindvalley.com) that fail when
    // fetched from the extension. Prefer waiting for the native "main.m3u8" capture
    // via PerformanceObserver (press play) instead of falling back to generic sources.
    logDebug("⏳ Mindvalley page: no native stream detected yet. Press play to load main.m3u8.");
    return null;
  }

  const genericSources = detectGenericVideoSources();
  if (genericSources.length) {
    logDebug("✅ Found generic media sources");
    return genericSources[0];
  }

  logDebug("❌ No videos detected on any platform");
  return null;
}

/**
 * Detect all videos on the page across all platforms
 * @returns {Array} Array of all videos found
 */
export function detectAllVideos() {
  logDebug("🔍 Starting detection of all videos on page...");
  
  const allVideos = [];
  const onWistiaDomain = isWistiaDomain();
  const onMindvalleyDomain = isMindvalleyDomain();

  // Loom videos
  try {
    const loomVideos = findAllLoomEmbeds();
    allVideos.push(...loomVideos.map(video => ({ ...video, platform: "Loom" })));
  } catch (error) {
    console.warn("Error detecting Loom videos:", error);
  }

  // Wistia domain gets priority over generic Vimeo extraction
  if (onWistiaDomain) {
    try {
      const wistiaEmbed = findWistiaEmbed();
      if (wistiaEmbed) {
        allVideos.push({ ...wistiaEmbed, platform: "Wistia" });
      }
    } catch (error) {
      console.warn("Error detecting Wistia videos:", error);
    }
  }

  // Vimeo videos (single embed detection for now)
  if (!onWistiaDomain) {
    try {
      const vimeoEmbed = findVimeoEmbed();
      if (vimeoEmbed) {
        allVideos.push({ ...vimeoEmbed, platform: "Vimeo" });
      }
      if (isVimeoDomain()) {
        const vimeoPageInfo = extractVimeoPageInfo();
        if (vimeoPageInfo) {
          allVideos.push({ ...vimeoPageInfo, platform: "Vimeo" });
        }
      }
    } catch (error) {
      console.warn("Error detecting Vimeo videos:", error);
    }
  }

  // YouTube videos (single embed detection for now)  
  try {
    const youtubeEmbed = findYouTubeEmbed();
    if (youtubeEmbed) {
      allVideos.push({ ...youtubeEmbed, platform: "YouTube" });
    }
    if (isYouTubeDomain()) {
      const youtubePageInfo = extractYouTubePageInfo();
      if (youtubePageInfo) {
        allVideos.push({ ...youtubePageInfo, platform: "YouTube" });
      }
    }
  } catch (error) {
    console.warn("Error detecting YouTube videos:", error);
  }

  // Wistia videos (single embed detection for now)
  if (!onWistiaDomain) {
    try {
      const wistiaEmbed = findWistiaEmbed();
      if (wistiaEmbed) {
        allVideos.push({ ...wistiaEmbed, platform: "Wistia" });
      }
    } catch (error) {
      console.warn("Error detecting Wistia videos:", error);
    }
  }

  // SproutVideo videos (single embed detection for now)
  try {
    const sproutVideos = findAllSproutEmbeds();
    allVideos.push(...sproutVideos.map((video) => ({ ...video, platform: "SproutVideo" })));
  } catch (error) {
    console.warn("Error detecting SproutVideo videos:", error);
  }

  // Mindvalley videos
  try {
    const mindvalleyVideos = findAllMindvalleyNativeVideos();
    allVideos.push(...mindvalleyVideos);
  } catch (error) {
    console.warn("Error detecting Mindvalley videos:", error);
  }

  if (!onMindvalleyDomain) {
    try {
      const genericSources = detectGenericVideoSources();
      allVideos.push(...genericSources);
    } catch (error) {
      console.warn("Error detecting generic media sources:", error);
    }
  }

  if (allVideos.length === 0) {
    try {
      const fallback = detectVideo();
      if (fallback) {
        allVideos.push(fallback);
      }
    } catch (error) {
      console.warn("Error running fallback detection:", error);
    }
  }

  logDebug(`✅ Found ${allVideos.length} total videos across all platforms`);
  return allVideos;
}

/**
 * Enhanced detection for specific platforms with additional processing
 * @param {string} platform - Platform to detect ('loom', 'vimeo', etc.)
 * @returns {Promise<Object|null>} Enhanced video information
 */
export async function detectVideoWithEnhancements(platform) {
  let videoInfo = null;

  // Handle undefined or null platform parameter
  if (!platform || typeof platform !== 'string') {
    platform = '';
  }

  switch (platform.toLowerCase()) {
    case 'loom':
      videoInfo = findLoomEmbed();
      break;
    case 'vimeo':
      videoInfo = findVimeoEmbed();
      if (videoInfo) {
        // Enhance with oEmbed data
        videoInfo = await extractVimeoEmbedInfo(videoInfo);
      }
      break;
    case 'youtube':
      videoInfo = findYouTubeEmbed();
      break;
    case 'wistia':
      videoInfo = findWistiaEmbed();
      break;
    case 'sprout':
      videoInfo = findSproutEmbed();
      break;
    case 'mindvalley':
      videoInfo = findMindvalleyNativeVideo();
      break;
    default:
      // Auto-detect
      videoInfo = detectVideo();
      if (videoInfo && videoInfo.platform === 'Vimeo') {
        videoInfo = await extractVimeoEmbedInfo(videoInfo);
      }
  }

  return videoInfo;
}

/**
 * Check what platforms are available on current page
 * @returns {Object} Object with boolean flags for each platform
 */
export function getPlatformAvailability() {
  return {
    loom: isLoomDomain() || !!findLoomEmbed(),
    vimeo: isVimeoDomain() || !!findVimeoEmbed(),
    youtube: isYouTubeDomain() || !!findYouTubeEmbed(),
    wistia: isWistiaDomain() || !!findWistiaEmbed(),
    mindvalley: isMindvalleyDomain() || !!findMindvalleyNativeVideo(),
    sprout: isSproutDomain() || !!findSproutEmbed(),
  };
}

/**
 * Get current domain type
 * @returns {string} Domain type ('loom', 'vimeo', 'youtube', 'wistia', 'mindvalley', 'third-party')
 */
export function getCurrentDomainType() {
  if (isLoomDomain()) return 'loom';
  if (isVimeoDomain()) return 'vimeo';
  if (isYouTubeDomain()) return 'youtube';
  if (isWistiaDomain()) return 'wistia';
  if (isSproutDomain()) return 'sprout';
  if (isMindvalleyDomain()) return 'mindvalley';
  return 'third-party';
}
