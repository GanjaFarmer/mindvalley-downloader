import {
  debugLog,
  logMemory,
  parseMpdData,
  getMP4BoxType,
  containsBox,
  containsEBML,
} from "./env.js";
import { muxDashStreamsWithMediaBunny, muxDashStreamsToWebM } from "./dash-mux.js";

export function detectDashFormat(mpdContent) {
  if (!mpdContent) return "mp4";

  const content = String(mpdContent);

  const hasOpus = content.includes('codecs="opus"') || content.includes("codecs='opus'");
  const hasVp9 =
    content.includes('codecs="vp09') ||
    content.includes('codecs="vp9"') ||
    content.includes("codecs='vp09") ||
    content.includes("codecs='vp9");
  const hasVp8 =
    content.includes('codecs="vp08') ||
    content.includes('codecs="vp8"') ||
    content.includes("codecs='vp08") ||
    content.includes("codecs='vp8");
  const hasWebmMime =
    content.includes('mimeType="audio/webm"') ||
    content.includes('mimeType="video/webm"') ||
    content.includes("mimeType='audio/webm'") ||
    content.includes("mimeType='video/webm'");

  if (hasOpus || hasVp9 || hasVp8 || hasWebmMime) {
    return "webm";
  }

  return "mp4";
}

export function detectDashTrackFormats(mpdData) {
  try {
    const content = String(mpdData?.mpdContent || mpdData?.manifestContent || mpdData || "");

    let videoFormat = "mp4";
    let audioFormat = "mp4";

    const hasOpus = /codecs=("|')opus\b/i.test(content) || /mimeType=("|')audio\/webm/i.test(content);
    const hasVp = /codecs=("|')vp0?9|vp8(.*?)("|')/i.test(content) || /mimeType=("|')video\/webm/i.test(content);
    const hasAvc = /codecs=("|')avc1\./i.test(content) || /video\/mp4/i.test(content);
    const hasAac = /mp4a\.40\./i.test(content) || /audio\/mp4/i.test(content);

    if (hasVp) videoFormat = "webm";
    if (hasAvc) videoFormat = "mp4";
    if (hasOpus) audioFormat = "webm";
    if (hasAac) audioFormat = "mp4";

    return { videoFormat, audioFormat };
  } catch (_) {
    return { videoFormat: "mp4", audioFormat: "mp4" };
  }
}

export async function processDashSegments(segments, mpdData) {
  debugLog(`🔧 MEDIABUNNY: Processing ${segments.length} DASH segments using Conversion API`);
  console.log("📝 processDashSegments:start", { segCount: segments?.length ?? 0 });
  logMemory("processDashSegments:start");

  let videoBlob = null;
  let audioBlob = null;

  try {
    const { totalDuration, timescale, segmentTimeline } = parseMpdData(mpdData);
    console.log("📝 MPD meta", {
      totalDuration,
      timescale,
      vTimeline: segmentTimeline?.video?.length ?? 0,
      aTimeline: segmentTimeline?.audio?.length ?? 0,
    });

    debugLog(`🔧 MEDIABUNNY: Total duration: ${totalDuration}s, Timescale: ${timescale}`);

    const { videoFormat, audioFormat } = detectDashTrackFormats(mpdData);
    debugLog(`🔧 MEDIABUNNY: Detected DASH formats → video: ${videoFormat}, audio: ${audioFormat}`);

    const {
      Input,
      Output,
      Conversion,
      ALL_FORMATS,
      BufferSource,
      WebMOutputFormat,
      BufferTarget,
      Mp4OutputFormat,
    } = await import("../../modules/mediabunny/dist/bundles/mediabunny.mjs");

    debugLog("🔧 MEDIABUNNY: Analyzing segment structure...");

    let videoInit = null;
    let audioInit = null;
    const videoMediaSegments = [];
    const audioMediaSegments = [];

    segments.forEach((segment, index) => {
      const segmentData = segment.data || segment;

      let dataArray;
      if (segmentData instanceof Uint8Array) {
        dataArray = segmentData;
      } else if (segmentData instanceof ArrayBuffer) {
        dataArray = new Uint8Array(segmentData);
      } else {
        dataArray = new Uint8Array(segmentData);
      }

      const boxType = getMP4BoxType(dataArray);
      const containsFtyp = boxType === "ftyp" || containsBox(dataArray, "ftyp");
      const containsMoov = containsBox(dataArray, "moov");
      const containsEbml = containsEBML(dataArray);

      const isVideoSegment = segment.segmentType === "video" || segment.mimeType?.includes("video");
      const isAudioSegment = segment.segmentType === "audio" || segment.mimeType?.includes("audio");

      const isInitSegment =
        (isVideoSegment &&
          ((videoFormat === "webm" && containsEbml) || (videoFormat === "mp4" && (containsFtyp || containsMoov)))) ||
        (isAudioSegment &&
          ((audioFormat === "webm" && containsEbml) || (audioFormat === "mp4" && (containsFtyp || containsMoov)))) ||
        segment.isInitSegment === true ||
        segment.url?.includes("init") === true ||
        (segment.range && /\b0-\d+/.test(String(segment.range)));

      const likelyAudioBySize = dataArray.length < 100000 && dataArray.length > 1000;
      const likelyVideoBySize = dataArray.length > 200000;

      debugLog(
        `🔧 MEDIABUNNY: Segment ${index}: ${dataArray.length} bytes, box: ${boxType}, init: ${isInitSegment}, type: ${
          segment.segmentType || "unknown"
        }, audioSize: ${likelyAudioBySize}, videoSize: ${likelyVideoBySize}`
      );

      if (isInitSegment) {
        if (isVideoSegment) {
          videoInit = dataArray;
          debugLog(
            `🔧 MEDIABUNNY: Found VIDEO init segment at index ${index}: ${dataArray.length} bytes (by metadata)`
          );
        } else if (isAudioSegment) {
          if (!audioInit) {
            audioInit = dataArray;
            debugLog(
              `🔧 MEDIABUNNY: Found FIRST AUDIO init segment at index ${index}: ${dataArray.length} bytes (by metadata)`
            );
          } else {
            debugLog(
              `🔧 MEDIABUNNY: Skipping additional audio init segment at index ${index}: ${dataArray.length} bytes (already have audio init)`
            );
          }
        } else if (likelyVideoBySize && !videoInit) {
          videoInit = dataArray;
          debugLog(
            `🔧 MEDIABUNNY: Found VIDEO init segment (size fallback) at index ${index}: ${dataArray.length} bytes`
          );
        }
      } else {
        if (isVideoSegment) {
          videoMediaSegments.push(dataArray);
          debugLog(
            `🔧 MEDIABUNNY: Added video media segment ${index}: ${dataArray.length} bytes (by metadata)`
          );
        } else if (isAudioSegment) {
          audioMediaSegments.push(dataArray);
          debugLog(
            `🔧 MEDIABUNNY: Added audio media segment ${index}: ${dataArray.length} bytes (by metadata)`
          );
        } else if (likelyVideoBySize || dataArray.length > 100000) {
          videoMediaSegments.push(dataArray);
          debugLog(
            `🔧 MEDIABUNNY: Added video media segment ${index}: ${dataArray.length} bytes (by size fallback)`
          );
        } else if (likelyAudioBySize || dataArray.length < 100000) {
          audioMediaSegments.push(dataArray);
          debugLog(
            `🔧 MEDIABUNNY: Added audio media segment ${index}: ${dataArray.length} bytes (by size fallback)`
          );
        }
      }
    });

    debugLog(
      `🔧 MEDIABUNNY: Found ${videoMediaSegments.length} video segments and ${audioMediaSegments.length} audio segments`
    );

    if (!videoInit) {
      debugLog("❌ MEDIABUNNY: No video init with ftyp/moov found. Video assembly cannot proceed.");
    }

    if (!audioInit && audioMediaSegments.length > 0) {
      debugLog("❌ MEDIABUNNY: No audio init found (ftyp/moov for MP4 or EBML for WebM)");
    }

    if (!videoInit) {
      throw new Error("No video initialization segment found - unable to process DASH stream");
    }

    if (!audioInit && audioMediaSegments.length > 0) {
      throw new Error("No audio initialization segment found - cannot create playable audio MP4");
    }

    if (videoMediaSegments.length === 0) {
      throw new Error("No video media segments found");
    }

    debugLog("🔧 MEDIABUNNY: Building video/audio blobs (init-first)");

    const videoBlobParts = [videoInit, ...videoMediaSegments];
    const vbType = videoFormat === "webm" ? "video/webm" : "video/mp4";
    videoBlob = new Blob(videoBlobParts, { type: vbType });
    debugLog(
      `🔧 MEDIABUNNY: Video blob: ${(videoBlob.size / 1024 / 1024).toFixed(2)} MB (${vbType})`
    );

    if (audioInit && audioMediaSegments.length > 0) {
      const audioBlobParts = [audioInit, ...audioMediaSegments];
      const abType = audioFormat === "webm" ? "audio/webm" : "audio/mp4";
      audioBlob = new Blob(audioBlobParts, { type: abType });
      debugLog(
        `🔧 MEDIABUNNY: Audio blob: ${(audioBlob.size / 1024 / 1024).toFixed(2)} MB (${abType})`
      );
    }

    if (videoBlob && audioBlob) {
      try {
        debugLog("🔧 MEDIABUNNY: Trying DASH2MP4 pipeline for single-file MP4");
        const { DASH2MP4 } = await import("../../modules/dash2mp4/dash2mp4.mjs");
        const dash2mp4 = new DASH2MP4();
        const vInit = videoInit instanceof Uint8Array ? videoInit.buffer : videoInit?.buffer || videoInit;
        const aInit = audioInit instanceof Uint8Array ? audioInit.buffer : audioInit?.buffer || audioInit;
        const fragments = [];
        for (const seg of videoMediaSegments) {
          const part = seg instanceof Uint8Array ? seg : new Uint8Array(seg);
          fragments.push({
            track: 0,
            async getEntry() {
              return { async getData() { return new Blob([part], { type: "video/mp4" }); } };
            },
          });
        }
        for (const seg of audioMediaSegments) {
          const part = seg instanceof Uint8Array ? seg : new Uint8Array(seg);
          const aType = audioFormat === "webm" ? "audio/webm" : "audio/mp4";
          fragments.push({
            track: 1,
            async getEntry() {
              return { async getData() { return new Blob([part], { type: aType }); } };
            },
          });
        }
        const out = await dash2mp4.convert(
          vbType || "video/mp4",
          totalDuration,
          vInit,
          audioFormat === "webm" ? "audio/webm" : "audio/mp4",
          totalDuration,
          aInit,
          fragments
        );
        if (out && out.size > 0) {
          debugLog(
            `✅ MEDIABUNNY: DASH2MP4 produced single MP4 ${(out.size / 1024 / 1024).toFixed(2)} MB`
          );
          return out;
        }
      } catch (d2e) {
        debugLog(`❌ MEDIABUNNY: DASH2MP4 pipeline failed: ${d2e?.message || d2e}`);
      }

      try {
        debugLog("🔧 MEDIABUNNY: Attempting to mux video and audio streams with MediaBunny...");
        debugLog(
          `🔧 MEDIABUNNY: Video blob: ${videoBlob.type}, ${(videoBlob.size / 1024 / 1024).toFixed(2)} MB`
        );
        debugLog(
          `🔧 MEDIABUNNY: Audio blob: ${audioBlob.type}, ${(audioBlob.size / 1024 / 1024).toFixed(2)} MB`
        );
        const muxedBlob = await muxDashStreamsWithMediaBunny(videoBlob, audioBlob);
        if (muxedBlob && muxedBlob.size > 0) {
          debugLog(
            `✅ MEDIABUNNY: mux completed: single MP4 ${(muxedBlob.size / 1024 / 1024).toFixed(2)} MB`
          );
          return muxedBlob;
        }
      } catch (muxError) {
        debugLog(`❌ MEDIABUNNY: mux to MP4 failed: ${muxError.message}`);
        console.error("🔧 MEDIABUNNY: Mux error details:", muxError);
        try {
          if (videoFormat === "webm" && audioFormat === "webm") {
            debugLog("🔧 MEDIABUNNY: Trying WebM mux fallback (single file)");
            const webmBlob = await muxDashStreamsToWebM(videoBlob, audioBlob);
            if (webmBlob && webmBlob.size > 0) {
              debugLog(`✅ MEDIABUNNY: WebM mux completed: ${(webmBlob.size / 1024 / 1024).toFixed(2)} MB`);
              return webmBlob;
            }
          }
        } catch (webmErr) {
          debugLog(`❌ MEDIABUNNY: WebM mux fallback failed: ${webmErr?.message || webmErr}`);
        }
      }
    }

    logMemory("processDashSegments:done");
    return { videoBlob, audioBlob };
  } catch (error) {
    debugLog(`🔧 MEDIABUNNY: Conversion failed: ${error.message}`);
    debugLog(`🔧 MEDIABUNNY: Error stack: ${error.stack}`);
    try {
      console.error("❌ MEDIABUNNY.convert error stack:", error?.stack || error);
    } catch (_) {}
    throw error;
  }
}
