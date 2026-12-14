import { debugLog, downloadBlob } from "./env.js";
import { getSimpleHLS2MP4Converter } from "./module-loader.js";
import { muxDashStreamsToWebM, muxDashStreamsWithMediaBunny } from "./dash-mux.js";

export async function processSegmentsWithFastStream(
  segments,
  fileName,
  totalDuration = null,
  options = {}
) {
  debugLog(`🔍 Processing ${segments.length} segments with Enhanced FastStream`);

  const baseFileName = fileName.replace(/\.(webm|mkv|avi|ts|mp4)$/i, "");
  const outputFileName = `${baseFileName}.mp4`;

  try {
    const Converter = getSimpleHLS2MP4Converter();
    const converter = new Converter({
      onProgress: (progress) => {
        const progressPercent = (progress * 100).toFixed(1);
        if (progressPercent % 10 === 0 || progressPercent == 100) {
          debugLog(`🔍 Conversion progress: ${progressPercent}%`);
        }
      },
    });

    const segmentBuffers = segments.map((segment) => {
      const outer = segment && typeof segment === "object" && "data" in segment ? segment.data : segment;
      const inner = outer && typeof outer === "object" && "data" in outer ? outer.data : outer;
      return inner ?? outer ?? segment;
    });

    if (segmentBuffers.length > 0) {
      const firstSegment = segmentBuffers[0];
      debugLog("🔍 📊 SEGMENT FORMAT ANALYSIS:");
      debugLog(`🔍 📊 - Total segments: ${segmentBuffers.length}`);
      debugLog(`🔍 📊 - First segment type: ${firstSegment?.constructor?.name || typeof firstSegment}`);
      debugLog(
        `🔍 📊 - First segment size: ${firstSegment?.byteLength || firstSegment?.length || "unknown"} bytes`
      );

      let headerBytes = null;
      if (firstSegment instanceof ArrayBuffer) {
        headerBytes = new Uint8Array(firstSegment.slice(0, 32));
      } else if (firstSegment instanceof Uint8Array) {
        headerBytes = firstSegment.slice(0, 32);
      } else if (firstSegment?.buffer) {
        headerBytes = new Uint8Array(firstSegment.buffer.slice(0, 32));
      }

      if (headerBytes) {
        const hexString = Array.from(headerBytes)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(" ");
        const asciiString = Array.from(headerBytes)
          .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : "."))
          .join("");
        debugLog(`🔍 📊 - First 32 bytes (hex): ${hexString}`);
        debugLog(`🔍 📊 - First 32 bytes (ascii): ${asciiString}`);

        const header = headerBytes.slice(0, 16);
        if (header[0] === 0x47) {
          debugLog("🔍 📊 video format detected: MPEG-TS (sync byte 0x47)");
        } else if (
          header[4] === 0x66 &&
          header[5] === 0x74 &&
          header[6] === 0x79 &&
          header[7] === 0x70
        ) {
          debugLog("🔍 📊 video format detected: MP4/fMP4 (ftyp box)");
        } else if (
          header[4] === 0x6d &&
          header[5] === 0x6f &&
          header[6] === 0x6f &&
          header[7] === 0x66
        ) {
          debugLog("🔍 📊 video format detected: fMP4 (moof box)");
        } else if (header[0] === 0x00 && header[1] === 0x00 && header[2] === 0x00) {
          debugLog("🔍 📊 video format detected: Possible MP4 box structure");
        } else {
          debugLog("🔍 📊 video format detected: UNKNOWN header");
        }
      }
    }

    const startTime = performance.now();

    const outputBlob = await converter.convertSegments(segmentBuffers, {
      videoCodec: "avc1.42E01E",
      audioCodec: "mp4a.40.2",
      totalDuration: totalDuration,
      duration: totalDuration || segmentBuffers.length * 2,
      isDASH: options.isDASH,
      segmentType: options.segmentType,
      streamFormat: options.streamFormat,
      sourceUrl: options.sourceUrl,
      manifestContent: options.manifestContent,
      videoMimeType: options.videoMimeType,
      audioMimeType: options.audioMimeType,
      videoInitSegment: options.videoInitSegment,
      audioInitSegment: options.audioInitSegment,
    });

    const endTime = performance.now();
    debugLog(`🔍 ✅ Enhanced FastStream conversion completed in ${(endTime - startTime).toFixed(2)}ms`);
    debugLog(`🔍 Output file size: ${(outputBlob.size / 1024 / 1024).toFixed(2)} MB`);

    if (outputBlob.videoBlob || outputBlob.audioBlob) {
      const baseFileName = fileName.replace(/\.(webm|mkv|avi|ts|mp4)$/i, "");
      let totalSize = 0;

      if (outputBlob.videoBlob instanceof Blob && outputBlob.audioBlob instanceof Blob) {
        try {
          debugLog("🔍 Split A/V detected from converter; attempting mux to single file...");
          const v = outputBlob.videoBlob;
          const a = outputBlob.audioBlob;
          const vIsWebm = /webm/i.test(v.type);
          const aIsWebm = /webm/i.test(a.type);

          const muxed = vIsWebm && aIsWebm
            ? await muxDashStreamsToWebM(v, a)
            : await muxDashStreamsWithMediaBunny(v, a);
          if (muxed && muxed.size > 0) {
            const ext = /webm/i.test(muxed.type) ? "webm" : "mp4";
            const outName = `${baseFileName}.${ext}`;
            await downloadBlob(muxed, outName);
            debugLog(`🔍 ✅ Muxed into single file: ${outName}`);
            return { fileName: outName, size: muxed.size, success: true };
          }
        } catch (muxErr) {
          debugLog(`🔍 ⚠️ Mux failed; falling back to separate downloads: ${muxErr?.message || muxErr}`);
        }
      }

      if (outputBlob.videoBlob && outputBlob.videoBlob instanceof Blob) {
        const videoFileName = `${baseFileName}_video.mp4`;
        await downloadBlob(outputBlob.videoBlob, videoFileName);
        totalSize += outputBlob.videoBlob.size;
        debugLog(`🔍 Downloaded video file: ${videoFileName}`);
      }

      if (outputBlob.audioBlob && outputBlob.audioBlob instanceof Blob) {
        const audioExtension = outputBlob.audioBlob.type.includes("webm") ? "webm" : "mp4";
        const audioFileName = `${baseFileName}_audio.${audioExtension}`;
        await downloadBlob(outputBlob.audioBlob, audioFileName);
        totalSize += outputBlob.audioBlob.size;
        debugLog(`🔍 Downloaded audio file: ${audioFileName}`);
      }

      return {
        fileName: `${baseFileName}_video.mp4 + ${baseFileName}_audio.mp4`,
        size: totalSize,
        success: true,
      };
    }

    await downloadBlob(outputBlob, outputFileName);
    debugLog(`🔍 ✅ Download initiated for ${outputFileName}`);

    converter.destroy();

    return {
      fileName: outputFileName,
      size: outputBlob.size,
      success: true,
    };
  } catch (error) {
    debugLog(`🔍 ❌ Enhanced FastStream processing failed: ${error.message}`);
    throw error;
  }
}
