import { debugLog, downloadBlob } from "./env.js";
import { loadAllSegments, loadSeparateAVSegments } from "./segment-loader.js";
import { processSegmentsWithFastStream } from "./faststream-process.js";
import { processAVSegmentsWithFastStream } from "./faststream-av-process.js";

export async function mergeSegmentsWithFastStream(request) {
  debugLog("🔄 Starting FastStream segments merge...");

  const {
    requestId,
    segmentsKey,
    fileName,
    totalSegments,
    totalDuration,
    isDashStream,
    streamFormat,
    sourceUrl,
    manifestContent,
  } = request;

  const manifestHasMap = !!(manifestContent && /#EXT-X-MAP:/i.test(manifestContent));
  const manifestVersion = manifestContent ? (manifestContent.match(/#EXT-X-VERSION:(\\d+)/i)?.[1] || null) : null;
  debugLog(
    `🎬 FastStream video merge context: streamFormat=${streamFormat || "unknown"} ` +
      `isDash=${!!isDashStream} manifestHasMap=${manifestHasMap} manifestVersion=${manifestVersion || "n/a"}`
  );

  console.log("🕐 FastStream received totalDuration:", totalDuration);

  try {
    chrome.runtime
      .sendMessage({
        type: "DEBUG_MESSAGE",
        message: `🔄 FASTSTREAM OFFSCREEN: Starting HLS merge for ${totalSegments} segments`,
      })
      .catch(() => {});
  } catch (error) {}

  try {
    const segments = await loadAllSegments(segmentsKey, totalSegments);

    if (segments.length === 0) {
      throw new Error("No segments found");
    }

    const result = await processSegmentsWithFastStream(segments, fileName, totalDuration, {
      isDASH: isDashStream,
      streamFormat: streamFormat,
      sourceUrl: sourceUrl,
      manifestContent: manifestContent,
    });

    debugLog("🔍 ✅ FastStream merge completed successfully");

    try {
      chrome.runtime
        .sendMessage({
          type: "MERGE_SEGMENTS_RESPONSE",
          success: true,
          requestId: requestId,
          downloadInitiated: true,
          splitIntoMultipleParts: false,
          totalParts: 1,
          successfulParts: 1,
          failedParts: 0,
          results: [result],
        })
        .catch(() => {});
    } catch (error) {}
  } catch (error) {
    console.error("❌ FastStream merge failed:", error);
    try {
      chrome.runtime
        .sendMessage({
          type: "MERGE_SEGMENTS_RESPONSE",
          success: false,
          requestId: requestId,
          error: {
            message: error.message,
            stack: error.stack,
            name: error.name,
          },
        })
        .catch(() => {});
    } catch (error) {}
  }
}

export async function mergeSeparateAVSegmentsWithFastStream(request) {
  debugLog("🔄 Starting FastStream A/V merge...");

  const {
    requestId,
    segmentsKey,
    fileName,
    totalSegments,
    totalDuration,
    videoCount,
    audioCount,
    isDashStream,
    streamFormat,
    sourceUrl,
    mpdContent,
    manifestContent,
  } = request;

  const manifestHasMap = !!(manifestContent && /#EXT-X-MAP:/i.test(manifestContent));
  const manifestVersion = manifestContent ? (manifestContent.match(/#EXT-X-VERSION:(\\d+)/i)?.[1] || null) : null;
  debugLog(
    `🎬 FastStream A/V merge context: streamFormat=${streamFormat || "unknown"} ` +
      `isDash=${!!isDashStream} manifestHasMap=${manifestHasMap} manifestVersion=${manifestVersion || "n/a"}`
  );

  console.log("🕐 FastStream received totalDuration:", totalDuration);

  try {
    chrome.runtime
      .sendMessage({
        type: "DEBUG_MESSAGE",
        message: `🔄 FASTSTREAM OFFSCREEN: Starting A/V merge for ${videoCount} video + ${audioCount} audio segments`,
      })
      .catch(() => {});
  } catch (error) {}

  try {
    const { videoSegments, audioSegments } = await loadSeparateAVSegments(
      segmentsKey,
      totalSegments,
      videoCount,
      audioCount
    );

    if (videoSegments.length === 0) {
      throw new Error("No video segments found");
    }

    if (audioSegments.length === 0) {
      throw new Error("No audio segments found");
    }

    // [YT-HD-AVMUX-20261108] YouTube video+audio pairs become one streamed MP4 (modules/youtube/av-mux.js);
    // the generic DASH path below saved separate _video/_audio files or ran out of memory for them.
    const result = request.youtubeAvMux
      ? await (await import("../../modules/youtube/av-mux.js")).saveYouTubeAvAsMp4({ videoSegments, audioSegments, fileName, downloadBlob: (blob, name) => downloadBlob(blob, name, name, requestId), log: debugLog, requestId })
      : await processAVSegmentsWithFastStream(
      videoSegments,
      audioSegments,
      fileName,
      totalDuration,
      {
        isDASH: isDashStream,
        mpdData: mpdContent,
        streamFormat: streamFormat,
        sourceUrl: sourceUrl,
        manifestContent: manifestContent,
      }
    );

    debugLog("🔍 ✅ FastStream A/V merge completed successfully");

    try {
      chrome.runtime
        .sendMessage({
          type: "MERGE_SEGMENTS_RESPONSE",
          success: true,
          requestId: requestId,
          downloadInitiated: true,
          splitIntoMultipleParts: false,
          totalParts: 1,
          successfulParts: 1,
          failedParts: 0,
          results: [result],
        })
        .catch(() => {});
    } catch (error) {}
  } catch (error) {
    console.error("❌ FastStream A/V merge failed:", error);
    try {
      chrome.runtime
        .sendMessage({
          type: "MERGE_SEGMENTS_RESPONSE",
          success: false,
          requestId: requestId,
          error: {
            message: error.message,
            stack: error.stack,
            name: error.name,
          },
        })
        .catch(() => {});
    } catch (error) {}
  }
}

// [YT-CANCEL-20261110] Merge cancels from the YouTube handler (YT_MERGE_CANCEL { requestId }) are recorded
// here, before the A/V mux runs; the mux checks globalThis.__serpYtMergeCancelled and saves nothing.
if (!globalThis.__serpYtMergeCancelListener && globalThis.chrome?.runtime?.onMessage) {
  globalThis.__serpYtMergeCancelListener = true;
  globalThis.__serpYtMergeCancelled = globalThis.__serpYtMergeCancelled || new Set();
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'YT_MERGE_CANCEL' && msg.requestId) globalThis.__serpYtMergeCancelled.add(String(msg.requestId));
    return false;
  });
}
