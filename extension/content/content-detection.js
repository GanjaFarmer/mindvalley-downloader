export function createDetectorFacade(options = {}) {
  const { getVideoDetector, loadVideoDetectors, logger = console } = options;

  const ensureDetector = async () => {
    let detector = getVideoDetector?.();
    if (!detector && typeof loadVideoDetectors === "function") {
      await loadVideoDetectors();
      detector = getVideoDetector?.();
    }
    return detector;
  };

  const detectVideoWithEnhancements = async (platform) => {
    const detector = await ensureDetector();
    if (!detector?.detectVideoWithEnhancements) return null;
    return detector.detectVideoWithEnhancements(platform);
  };

  const findFirstAvailableVideo = async () => {
    const detector = await ensureDetector();
    if (!detector?.detectVideoWithEnhancements) return null;
    try {
      logger.log?.("🔍 Using modular video detection...");
      const detectedVideo = await detector.detectVideoWithEnhancements();
      if (detectedVideo) {
        logger.log?.("✅ Found video using modular detectors:", detectedVideo.platform);
        return detectedVideo;
      }
    } catch (error) {
      logger.error?.("❌ Error in modular video detection:", error);
    }
    logger.log?.("❌ No videos found");
    return null;
  };

  const findAllDetectedVideos = async () => {
    const detector = await ensureDetector();
    if (!detector?.detectAllVideos) return [];
    try {
      const allVideos = await detector.detectAllVideos();
      return Array.isArray(allVideos) ? allVideos : [];
    } catch (error) {
      logger.error?.("❌ Error in detectAllVideos:", error);
      return [];
    }
  };

  const findLoomEmbed = async () => detectVideoWithEnhancements("loom");

  const findAllLoomEmbeds = async () => {
    const allVideos = await findAllDetectedVideos();
    return allVideos.filter((video) => video.platform === "Loom");
  };

  const findVimeoEmbed = async () => detectVideoWithEnhancements("vimeo");

  const extractVimeoPageInfo = async () => detectVideoWithEnhancements("vimeo");

  const findYouTubeEmbed = async () => detectVideoWithEnhancements("youtube");

  const extractYouTubePageInfo = async () => detectVideoWithEnhancements("youtube");

  const findWistiaEmbed = async () => detectVideoWithEnhancements("wistia");

  const findMindvalleyNativeVideo = async () => detectVideoWithEnhancements("mindvalley");

  const findAllMindvalleyNativeVideos = async () => {
    const allVideos = await findAllDetectedVideos();
    return allVideos.filter((video) => video.platform === "Mindvalley");
  };

  return {
    findFirstAvailableVideo,
    findAllDetectedVideos,
    findLoomEmbed,
    findAllLoomEmbeds,
    findVimeoEmbed,
    extractVimeoPageInfo,
    findYouTubeEmbed,
    extractYouTubePageInfo,
    findWistiaEmbed,
    findMindvalleyNativeVideo,
    findAllMindvalleyNativeVideos,
  };
}
