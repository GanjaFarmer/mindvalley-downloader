import { logDebug } from '../../log.js';
import { downloadHlsSeparateAvSegments } from './vimeo-hls.js';

export async function downloadHLSVideoWithSeparateAudio(
  hlsUrl,
  fileName,
  hlsConfig,
  videoInfo = null
) {
  logDebug(`🔽 Downloading HLS video with separate audio: ${hlsUrl}`);

  try {
    const response = await fetch(hlsUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch HLS manifest: ${response.status}`);
    }

    const manifestContent = await response.text();
    const manifest = this.parseM3U8(manifestContent);

    if (manifest.isMasterPlaylist && manifest.variants.length > 0) {
      // Find the best video quality variant
      const videoVariant = manifest.variants[0]; // Usually the best quality
      const videoVariantUrl = new URL(videoVariant.uri, hlsUrl).toString();

      // Get video segments
      const videoResponse = await fetch(videoVariantUrl);
      const videoContent = await videoResponse.text();
      const videoManifest = this.parseM3U8(videoContent);

      const videoSegments = videoManifest.segments.map((segment) => ({
        uri: new URL(segment.uri, videoVariantUrl).toString(),
        type: "video",
      }));

      // Add initialization segment for video if present
      if (videoManifest.initializationSegment) {
        const initSegmentUrl = new URL(
          videoManifest.initializationSegment,
          videoVariantUrl
        ).toString();
        logDebug(
          "🔧 Adding video initialization segment:",
          initSegmentUrl
        );
        videoSegments.unshift({
          uri: initSegmentUrl,
          type: "video",
          isInitializationSegment: true,
        });
      }

      // Find audio stream - look for audio-only variant or separate audio URL
      let audioSegments = [];

      // Extract audio URL from EXT-X-MEDIA line with TYPE=AUDIO
      const masterLines = manifestContent.split("\n");
      let audioVariantUrl = null;

      logDebug("🔍 DEBUG: Looking for TYPE=AUDIO in master manifest...");
      for (let i = 0; i < masterLines.length; i++) {
        const line = masterLines[i];
        if (line.includes("EXT-X-MEDIA") && line.includes("TYPE=AUDIO")) {
          logDebug("🎵 DEBUG: Found EXT-X-MEDIA TYPE=AUDIO line:", line);
          // Extract URI from within the EXT-X-MEDIA line
          const uriMatch = line.match(/URI="([^"]+)"/);
          if (uriMatch && uriMatch[1]) {
            audioVariantUrl = new URL(uriMatch[1], hlsUrl).toString();
            logDebug("🎵 DEBUG: Extracted audio URL:", audioVariantUrl);
            break;
          }
        }
      }

      // If no separate audio URL found, try using patterns
      if (!audioVariantUrl) {
        logDebug(
          "🔍 Looking for audio segments in video manifest or trying audio-specific URL patterns"
        );

        // Try to construct audio URL from video URL pattern
        const audioPatterns = [
          // Replace av/primary with audio/primary in the base URL
          hlsUrl.replace("/av/primary/", "/audio/primary/"),
          // Replace av/ with audio/ in the path
          hlsUrl.replace("/av/", "/audio/"),
          // Try video variant URL with av replaced by audio
          videoVariantUrl.replace("/av/", "/audio/"),
          videoVariantUrl.replace("av/primary", "audio/primary"),
          // Also try replacing st=video with st=audio in query params
          videoVariantUrl.replace("st=video", "st=audio"),
          videoVariantUrl
            .replace("/video/", "/audio/")
            .replace("st=video", "st=audio"),
        ];

        for (const audioPattern of audioPatterns) {
          try {
            logDebug(`🔍 Trying audio URL pattern: ${audioPattern}`);
            const audioTestResponse = await fetch(audioPattern);
            if (audioTestResponse.ok) {
              const testContent = await audioTestResponse.text();
              // Verify this is actually an audio manifest by checking it's different from video
              if (
                testContent.includes("#EXTM3U") &&
                testContent !== videoContent
              ) {
                audioVariantUrl = audioPattern;
                logDebug(`✅ Found audio stream at: ${audioVariantUrl}`);
                break;
              }
            }
          } catch (e) {
            // Continue to next pattern
          }
        }
      }

      if (audioVariantUrl) {
        logDebug(`🎵 Found separate audio stream: ${audioVariantUrl}`);
        const audioResponse = await fetch(audioVariantUrl);
        const audioContent = await audioResponse.text();
        const audioManifest = this.parseM3U8(audioContent);

        audioSegments = audioManifest.segments.map((segment) => ({
          uri: new URL(segment.uri, audioVariantUrl).toString(),
          type: "audio",
        }));

        // Add initialization segment for audio if present
        if (audioManifest.initializationSegment) {
          const initSegmentUrl = new URL(
            audioManifest.initializationSegment,
            audioVariantUrl
          ).toString();
          logDebug(
            "🔧 Adding audio initialization segment:",
            initSegmentUrl
          );
          audioSegments.unshift({
            uri: initSegmentUrl,
            type: "audio",
            isInitializationSegment: true,
          });
        }

        logDebug(`🎵 Audio segments found: ${audioSegments.length}`);
      } else {
        console.warn(
          "⚠️ Could not find separate audio stream, downloading video-only"
        );
        audioSegments = [];
      }

      // Combine video and audio segments for download
      const allSegments = [...videoSegments, ...audioSegments];
      logDebug(
        `📦 Total segments to download: ${allSegments.length} (${videoSegments.length} video, ${audioSegments.length} audio)`
      );

      if (audioSegments.length > 0) {
        // Download both audio and video segments, then merge via offscreen processor
        logDebug(
          "🎵 Found audio segments, downloading both streams for offscreen merge"
        );
        await downloadHlsSeparateAvSegments({
          segments: allSegments,
          fileName,
          videoCount: videoSegments.length,
          audioCount: audioSegments.length,
          utils: this.utils,
          mainDownloadId: this.mainDownloadId,
          logDebug,
          videoInfo,
          hlsUrl,
        });
      } else {
        // Fallback to video-only
        logDebug("⚠️ No audio segments found, downloading video-only");
        await this.downloadHLSSegments(videoSegments, fileName);
      }

      return;
    }

    // Fallback to regular HLS download if not a master playlist
    await this.downloadHLSVideo(hlsUrl, fileName);
  } catch (error) {
    console.error("❌ HLS separate AV download failed:", error);
    logDebug("❌ Download failed. Not attempting any fallback or retry.");
    throw error;
  }
}

// Parse M3U8 manifest
export function parseM3U8(content) {
  logDebug("🔍 Parsing M3U8 content:", content.substring(0, 200) + "...");

  const lines = content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line);

  const result = {
    isMasterPlaylist: false,
    variants: [],
    segments: [],
    audioTracks: [],
    initializationSegment: null,
  };

  if (content.includes("#EXT-X-STREAM-INF")) {
    result.isMasterPlaylist = true;
    logDebug("📋 Detected master playlist");

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("#EXT-X-MEDIA:TYPE=AUDIO")) {
        const line = lines[i];
        const uriMatch = line.match(/URI="([^"]+)"/);
        if (uriMatch) {
          result.audioTracks.push({ uri: uriMatch[1] });
          logDebug("🎵 Found audio track:", uriMatch[1]);
        }
      }
    }

    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("#EXT-X-STREAM-INF")) {
        const codecsMatch = lines[i].match(/CODECS="([^"]+)"/);
        const nextLine = lines[i + 1];
        if (nextLine && !nextLine.startsWith("#")) {
          result.variants.push({
            uri: nextLine,
            codecs: codecsMatch?.[1] || null,
          });
        }
      }
    }
  } else {
    logDebug("📋 Detected media playlist");
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith("#EXT-X-MAP:URI=")) {
        const mapMatch = lines[i].match(/URI="([^"]+)"/);
        if (mapMatch) {
          result.initializationSegment = mapMatch[1];
          logDebug(
            "🔧 Found initialization segment:",
            result.initializationSegment
          );
        }
      } else if (lines[i].startsWith("#EXTINF")) {
        const nextLine = lines[i + 1];
        if (nextLine && !nextLine.startsWith("#")) {
          result.segments.push({ uri: nextLine });
        }
      }
    }
  }

  logDebug("✅ Parsed M3U8:", {
    isMasterPlaylist: result.isMasterPlaylist,
    variantCount: result.variants.length,
    segmentCount: result.segments.length,
    audioTrackCount: result.audioTracks.length,
    hasInitializationSegment: !!result.initializationSegment,
  });

  return result;
}

// Download HLS video
export async function downloadHLSVideo(hlsUrl, fileName) {
  logDebug(`🔽 Downloading HLS video: ${hlsUrl}`);

  try {
    const response = await fetch(hlsUrl);
    if (!response.ok) {
      throw new Error(`Failed to fetch HLS manifest: ${response.status}`);
    }

    const manifestContent = await response.text();
    const manifest = this.parseM3U8(manifestContent);

    if (manifest.isMasterPlaylist && manifest.variants.length > 0) {
      // Get the first variant (usually best quality)
      const variantUrl = new URL(manifest.variants[0].uri, hlsUrl).toString();
      const variantResponse = await fetch(variantUrl);
      const variantContent = await variantResponse.text();
      const variantManifest = this.parseM3U8(variantContent);

      if (variantManifest.segments.length > 0) {
        const absoluteSegments = variantManifest.segments.map((segment) => ({
          uri: new URL(segment.uri, variantUrl).toString(),
        }));

        // Add initialization segment if present
        if (variantManifest.initializationSegment) {
          const initSegmentUrl = new URL(
            variantManifest.initializationSegment,
            variantUrl
          ).toString();
          logDebug("🔧 Adding initialization segment:", initSegmentUrl);
          absoluteSegments.unshift({
            uri: initSegmentUrl,
            isInitializationSegment: true,
          });
        }

        await this.downloadHLSSegments(absoluteSegments, fileName);
        return;
      }
    }

    if (manifest.segments.length > 0) {
      const absoluteSegments = manifest.segments.map((segment) => ({
        uri: new URL(segment.uri, hlsUrl).toString(),
      }));

      await this.downloadHLSSegments(absoluteSegments, fileName);
      return;
    }

    throw new Error("No playable segments found in HLS manifest");
  } catch (error) {
    console.error("❌ HLS download failed:", error);
    throw error;
  }
}

// Download HLS segments (reusing Loom implementation)
