import { debugLog, downloadBlob, isAdtsFrame, isSegmentFMP4, toUint8Array } from "./env.js";
import { getSimpleHLS2MP4Converter } from "./module-loader.js";
import { processDashSegments } from "./dash-process.js";
import { muxDashStreamsToWebM, muxDashStreamsWithMediaBunny, opfsCreateWritableFile } from "./dash-mux.js";

export async function processAVSegmentsWithFastStream(
  videoSegments,
  audioSegments,
  fileName,
  totalDuration = null,
  options = {}
) {
  debugLog(
    `🔍 Processing ${videoSegments.length} video and ${audioSegments.length} audio segments with FastStream`
  );

  const baseFileName = fileName.replace(/\.(webm|mkv|avi|ts|mp4)$/i, "");
  const outputFileName = `${baseFileName}.mp4`;

  try {
    if (options.isDASH) {
      debugLog("🔍 Detected DASH A/V segments, using proper DASH processing");
      const analyzedSegments = [
        ...videoSegments.map((segment) => ({
          data: segment.data,
          segmentType: segment.segmentType || "video",
          mimeType: segment.mimeType || "video/mp4",
          isInitSegment: segment.isInitSegment || false,
          segmentIndex: segment.segmentIndex || 0,
        })),
        ...audioSegments.map((segment) => ({
          data: segment.data,
          segmentType: segment.segmentType || "audio",
          mimeType: segment.mimeType || "audio/mp4",
          isInitSegment: segment.isInitSegment || false,
          segmentIndex: segment.segmentIndex || 0,
        })),
      ];
      debugLog(`🔍 Analyzed ${analyzedSegments.length} segments with proper metadata`);
      const result = await processDashSegments(analyzedSegments, options.mpdData || {});

      const baseFileName = fileName.replace(/\.(webm|mkv|avi|ts|mp4)$/i, "");
      let totalSize = 0;

      if (result.videoBlob || result.audioBlob) {
        if (result.videoBlob instanceof Blob && result.audioBlob instanceof Blob) {
          try {
            debugLog("🔍 DASH A/V: Attempting mux to single file...");
            const vIsWebm = /webm/i.test(result.videoBlob.type);
            const aIsWebm = /webm/i.test(result.audioBlob.type);
            const muxed = vIsWebm && aIsWebm
              ? await muxDashStreamsToWebM(result.videoBlob, result.audioBlob)
              : await muxDashStreamsWithMediaBunny(result.videoBlob, result.audioBlob);
            if (muxed && muxed.size > 0) {
              const ext = /webm/i.test(muxed.type) ? "webm" : "mp4";
              const outName = `${baseFileName}.${ext}`;
              await downloadBlob(muxed, outName);
              debugLog(`🔍 ✅ DASH A/V muxed into: ${outName}`);
              return { fileName: outName, size: muxed.size, success: true };
            }
          } catch (muxErr) {
            debugLog(
              `🔍 ⚠️ DASH A/V mux failed; falling back to separate downloads: ${muxErr?.message || muxErr}`
            );
          }
        }

        debugLog("🔍 DASH A/V: Downloading separate video and audio files");

        if (result.videoBlob && result.videoBlob instanceof Blob) {
          const videoFileName = `${baseFileName}_video.mp4`;
          debugLog(`🔍 DASH A/V: Creating video download URL for ${result.videoBlob.size} bytes...`);
          await downloadBlob(result.videoBlob, videoFileName);
          totalSize += result.videoBlob.size;
          debugLog(`🔍 DASH A/V: Downloaded video file: ${videoFileName}`);
        }

        if (result.audioBlob && result.audioBlob instanceof Blob) {
          const audioExtension = result.audioBlob.type.includes("webm") ? "webm" : "mp4";
          const audioFileName = `${baseFileName}_audio.${audioExtension}`;
          debugLog(
            `🔍 DASH A/V: Creating audio download URL for ${result.audioBlob.size} bytes (${result.audioBlob.type})...`
          );
          await downloadBlob(result.audioBlob, audioFileName);
          totalSize += result.audioBlob.size;
          debugLog(`🔍 DASH A/V: Downloaded audio file: ${audioFileName}`);
        }

        return {
          fileName: `${baseFileName}_video.mp4 + ${baseFileName}_audio.mp4`,
          size: totalSize,
          success: true,
        };
      }

      const ext = result?.type?.includes("mp4") ? "mp4" : result?.type?.includes("webm") ? "webm" : "mp4";
      const outputFileName = `${baseFileName}.${ext}`;
      await downloadBlob(result, outputFileName);

      return {
        fileName: outputFileName,
        size: result.size,
        success: true,
      };
    }

    const firstVideo = videoSegments.find((segment) => segment?.data) || null;
    const firstAudio = audioSegments.find((segment) => segment?.data) || null;

    const videoBytes = firstVideo ? toUint8Array(firstVideo.data) : null;
    const audioBytes = firstAudio ? toUint8Array(firstAudio.data) : null;

    const looksLikeTs = (bytes) => {
      if (!bytes || bytes.length === 0) return false;
      if (bytes[0] === 0x47) return true;
      const maxScan = Math.min(bytes.length, 188 * 5);
      let syncHits = 0;
      for (let i = 188; i < maxScan; i += 188) {
        if (bytes[i] === 0x47) syncHits += 1;
      }
      return syncHits >= 2;
    };

    const videoIsFmp4 = firstVideo ? isSegmentFMP4(firstVideo.data) : false;
    const audioIsFmp4 = firstAudio ? isSegmentFMP4(firstAudio.data) : false;
    const videoLooksTs = looksLikeTs(videoBytes);
    const audioLooksTs = looksLikeTs(audioBytes);
    const audioIsAdts = audioBytes ? isAdtsFrame(audioBytes) : false;
    const videoMime = firstVideo?.mimeType || "";
    const audioMime = firstAudio?.mimeType || "";
    const audioLooksMp4 = audioIsFmp4 || /mp4/i.test(audioMime);
    const hasAudio = audioSegments.length > 0;
    const mimeLooksTs =
      /mp2t|mpegts|mpeg\/ts/i.test(videoMime) || /mp2t|mpegts|mpeg\/ts/i.test(audioMime);
    const manifestHasMap = !!(options.manifestContent && /#EXT-X-MAP:/i.test(options.manifestContent));

    let isFMP4Stream =
      options.streamFormat === "fmp4" ||
      options.sourceUrl?.includes("sf=fmp4") ||
      options.sourceUrl?.includes("format=fmp4") ||
      manifestHasMap ||
      videoIsFmp4;
    const forceTsPipeline = (videoLooksTs || audioLooksTs || mimeLooksTs) && !videoIsFmp4 && !audioIsFmp4;
    if (forceTsPipeline) {
      isFMP4Stream = false;
    }

    if (hasAudio) {
      debugLog(
        `🔍 Audio format sniff: adts=${audioIsAdts} mp4=${audioIsFmp4} mime=${audioMime || "n/a"}`
      );
    }
    debugLog(
      `🔍 Format sniff: videoMime=${videoMime || "n/a"} audioMime=${audioMime || "n/a"} ` +
        `videoMp4=${videoIsFmp4} audioMp4=${audioIsFmp4} ` +
        `videoTs=${videoLooksTs} audioTs=${audioLooksTs} ` +
        `manifestMap=${manifestHasMap} forceTs=${forceTsPipeline}`
    );

    const logHeader = (label, bytes) => {
      try {
        if (!bytes || bytes.length === 0) return;
        const head = bytes.slice(0, Math.min(bytes.length, 32));
        const hex = Array.from(head)
          .map((b) => b.toString(16).padStart(2, "0"))
          .join(" ");
        debugLog(`🔍 ${label} head (hex): ${hex}`);
      } catch (_) {}
    };
    logHeader("VIDEO", videoBytes);
    logHeader("AUDIO", audioBytes);

    if (isFMP4Stream && hasAudio && !audioLooksMp4) {
      debugLog("🔍 fMP4 hinted by manifest, but audio is not MP4. Will rewrap/transcode audio.");
    }

    if (isFMP4Stream) {
      debugLog("🔍 Detected FMP4 A/V segments, using MediaBunny proper conversion");

      function collectPartsWithInitFirst(segs) {
        const inits = [];
        const media = [];
        for (const s of segs) {
          const part = s?.data;
          const view =
            part instanceof ArrayBuffer || part instanceof Uint8Array || part instanceof Blob
              ? part
              : part && part.buffer
                ? new Uint8Array(part.buffer, part.byteOffset || 0, part.byteLength)
                : null;
          if (!view) continue;
          (s?.isInitSegment ? inits : media).push(view);
        }
        if (inits.length === 0) {
          debugLog("🔍 No explicit init segment detected; proceeding with media-only order");
        } else {
          debugLog(`🔍 Detected ${inits.length} init segment part(s); placing before ${media.length} media parts`);
        }
        return [...inits, ...media];
      }

      const videoParts = collectPartsWithInitFirst(videoSegments);
      const audioParts = collectPartsWithInitFirst(audioSegments);

      const videoMime = videoIsFmp4 ? "video/mp4" : firstVideo?.mimeType || "video/mp4";
      const audioBlobType = audioIsAdts
        ? "audio/aac"
        : audioIsFmp4
          ? "audio/mp4"
          : audioMime || "audio/mp4";

      const videoBlob = new Blob(videoParts, { type: videoMime });
      const audioBlob = new Blob(audioParts, { type: audioBlobType });

      debugLog(`🔍 Created video blob: ${(videoBlob.size / 1024 / 1024).toFixed(2)} MB`);
      debugLog(`🔍 Created audio blob: ${(audioBlob.size / 1024 / 1024).toFixed(2)} MB`);

      try {
        debugLog("🔍 fMP4 A/V: Attempting mux to single file via muxDashStreamsWithMediaBunny...");
        const muxed = await muxDashStreamsWithMediaBunny(videoBlob, audioBlob);
        if (!muxed || muxed.size === 0) {
          throw new Error("muxDashStreamsWithMediaBunny returned empty output");
        }

        await downloadBlob(muxed, outputFileName);
        debugLog(
          `🔍 ✅ fMP4 A/V muxed into: ${outputFileName} (${(muxed.size / 1024 / 1024).toFixed(2)} MB)`
        );
        return { fileName: outputFileName, size: muxed.size, success: true };
      } catch (error) {
        debugLog(`🔍 MediaBunny mux failed: ${error.message}`);
        debugLog(`🔍 MediaBunny mux stack: ${error.stack}`);
        debugLog("🔍 Retrying: converting audio to MP4 and re-muxing");

        try {
          const {
            Input,
            Output,
            Conversion,
            ALL_FORMATS,
            BlobSource,
            Mp4OutputFormat,
            StreamTarget,
          } = await import("../../modules/mediabunny/dist/bundles/mediabunny.mjs");

          const audioInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(audioBlob) });
          const ofAudio = await opfsCreateWritableFile(`${baseFileName}-audio-rewrap.mp4`);
          const bridge = new WritableStream({
            async write(chunk) {
              await ofAudio.writable.write({ type: "write", position: chunk.position >>> 0, data: chunk.data });
            },
            async close() {
              try {
                await ofAudio.writable.close();
              } catch (_) {}
            },
            async abort() {
              try {
                await ofAudio.writable.abort();
              } catch (_) {}
            },
          });
          const audioOutput = new Output({
            format: new Mp4OutputFormat({ fastStart: "in-memory" }),
            target: new StreamTarget(bridge, { chunked: true, chunkSize: 2 ** 24 }),
          });

          const conv = await Conversion.init({ input: audioInput, output: audioOutput });
          await conv.execute();
          const convertedAudioBlob = await ofAudio.handle.getFile();
          debugLog(`🔍 Audio converted to MP4 (OPFS): ${(convertedAudioBlob.size / 1024 / 1024).toFixed(2)} MB`);

          const muxed = await muxDashStreamsWithMediaBunny(videoBlob, convertedAudioBlob);
          if (muxed && muxed.size > 0) {
            debugLog(
              `✅ MEDIABUNNY: re-mux after audio convert: ${(muxed.size / 1024 / 1024).toFixed(2)} MB`
            );
            await downloadBlob(muxed, outputFileName);
            return { fileName: outputFileName, size: muxed.size, success: true };
          }
          debugLog("❌ Re-mux after audio conversion did not produce output; falling back to separate A/V");
        } catch (retryErr) {
          debugLog(`❌ Audio convert + re-mux failed: ${retryErr.message}`);
        }

        const videoFileName = `${baseFileName}_video.mp4`;
        const audioFileName = `${baseFileName}_audio.mp4`;
        await downloadBlob(videoBlob, videoFileName);
        await downloadBlob(audioBlob, audioFileName);

        return {
          fileName: `${videoFileName} + ${audioFileName}`,
          size: videoBlob.size + audioBlob.size,
          success: true,
        };
      }
    }

    const normalizeMp4BoxAligned = (bytes) => {
      try {
        const markers = [
          [0x66, 0x74, 0x79, 0x70], // ftyp
          [0x6d, 0x6f, 0x6f, 0x76], // moov
          [0x6d, 0x6f, 0x6f, 0x66], // moof
        ];
        for (const marker of markers) {
          for (let i = 0; i <= bytes.length - marker.length; i += 1) {
            let match = true;
            for (let j = 0; j < marker.length; j += 1) {
              if (bytes[i + j] !== marker[j]) {
                match = false;
                break;
              }
            }
            if (match) {
              const start = Math.max(0, i - 4);
              return start > 0 ? bytes.slice(start) : bytes;
            }
          }
        }
      } catch (_) {}
      return bytes;
    };

    const stripId3Header = (bytes) => {
      try {
        if (bytes.length < 10) return bytes;
        if (bytes[0] !== 0x49 || bytes[1] !== 0x44 || bytes[2] !== 0x33) return bytes;
        const size =
          ((bytes[6] & 0x7f) << 21) |
          ((bytes[7] & 0x7f) << 14) |
          ((bytes[8] & 0x7f) << 7) |
          (bytes[9] & 0x7f);
        const offset = 10 + size;
        if (offset > 0 && offset < bytes.length) {
          return bytes.slice(offset);
        }
      } catch (_) {}
      return bytes;
    };

    const normalizeAudioBytes = (bytes) => {
      let out = bytes;
      out = stripId3Header(out);
      // If we still don't see an ADTS sync word, try aligning to MP4 boxes.
      if (out.length >= 2 && out[0] === 0x47) {
        return out; // TS sync byte
      }
      if (out.length >= 2 && out[0] === 0xff && (out[1] & 0xf6) === 0xf0) {
        return out; // ADTS
      }
      return normalizeMp4BoxAligned(out);
    };

    const Converter = getSimpleHLS2MP4Converter();
    const converter = new Converter({
      onProgress: (progress) => {
        const progressPercent = (progress * 100).toFixed(1);
        if (progressPercent % 10 === 0 || progressPercent == 100) {
          debugLog(`🔍 A/V Conversion progress: ${progressPercent}%`);
        }
      },
    });

    debugLog("🔍 Setting up separate A/V conversion");

    try {
      const { HLS2MP4 } = await import("../../modules/hls2mp4/hls2mp4.mjs");
      const hls2mp4 = new HLS2MP4();

      hls2mp4.on("progress", (progress) => {
        const progressPercent = (progress * 100).toFixed(1);
        if (progressPercent % 10 === 0 || progressPercent == 100) {
          debugLog(`🔍 A/V FastStream progress: ${progressPercent}%`);
        }
      });

      const calculatedDuration =
        totalDuration || Math.max(videoSegments.length, audioSegments.length) * 2;

      const videoLevel = {
        audioCodec: "mp4a.40.2",
        videoCodec: "avc1.42E01E",
        details: {
          totalduration: calculatedDuration,
        },
      };

      const audioLevel = {
        audioCodec: "mp4a.40.2",
        videoCodec: "",
        details: {
          totalduration: calculatedDuration,
        },
      };

      hls2mp4.setup(videoLevel, null, audioLevel, null);

      const BATCH_SIZE = 20;
      for (let batchStart = 0; batchStart < videoSegments.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, videoSegments.length);
        const batch = videoSegments.slice(batchStart, batchEnd);

        for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
          const i = batchStart + batchIndex;
          const segment = batch[batchIndex];
          const segmentData = segment.data;
          let arrayBuffer;

          if (segmentData instanceof ArrayBuffer) {
            arrayBuffer = segmentData.slice(0);
          } else if (segmentData instanceof Uint8Array) {
            const view = segmentData;
            arrayBuffer =
              view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
                ? view.buffer.slice(0)
                : view.slice().buffer;
          } else if (segmentData instanceof Blob) {
            arrayBuffer = await segmentData.arrayBuffer();
          } else {
            const blob = new Blob([segmentData]);
            arrayBuffer = await blob.arrayBuffer();
          }

          const bytes = toUint8Array(arrayBuffer);
          const normalized = videoLooksTs || mimeLooksTs ? bytes : normalizeMp4BoxAligned(bytes);
          const normalizedBuffer = normalized.buffer.slice(
            normalized.byteOffset || 0,
            (normalized.byteOffset || 0) + normalized.byteLength
          );

          const fragment = {
            fragment: {
              sn: i,
              cc: 0,
            },
            async getEntry() {
              return {
                async getDataFromBlob() {
                  return normalizedBuffer;
                },
              };
            },
          };

          await hls2mp4.pushFragment(fragment);
        }
      }

      for (let batchStart = 0; batchStart < audioSegments.length; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, audioSegments.length);
        const batch = audioSegments.slice(batchStart, batchEnd);

        for (let batchIndex = 0; batchIndex < batch.length; batchIndex += 1) {
          const i = batchStart + batchIndex;
          const segment = batch[batchIndex];
          const segmentData = segment.data;
          let arrayBuffer;

          if (segmentData instanceof ArrayBuffer) {
            arrayBuffer = segmentData.slice(0);
          } else if (segmentData instanceof Uint8Array) {
            const view = segmentData;
            arrayBuffer =
              view.byteOffset === 0 && view.byteLength === view.buffer.byteLength
                ? view.buffer.slice(0)
                : view.slice().buffer;
          } else if (segmentData instanceof Blob) {
            arrayBuffer = await segmentData.arrayBuffer();
          } else {
            const blob = new Blob([segmentData]);
            arrayBuffer = await blob.arrayBuffer();
          }

          const bytes = toUint8Array(arrayBuffer);
          const normalized =
            audioLooksTs || mimeLooksTs ? bytes : normalizeAudioBytes(bytes);
          const normalizedBuffer = normalized.buffer.slice(
            normalized.byteOffset || 0,
            (normalized.byteOffset || 0) + normalized.byteLength
          );

          const fragment = {
            fragment: {
              sn: i,
              cc: 0,
            },
            async getEntry() {
              return {
                async getDataFromBlob() {
                  return normalizedBuffer;
                },
              };
            },
          };

          await hls2mp4.pushFragmentAudio(fragment);
        }
      }

      const outputBlob = await hls2mp4.finalize();

      debugLog("🔍 ✅ A/V FastStream conversion completed");
      debugLog(`🔍 Output file size: ${(outputBlob.size / 1024 / 1024).toFixed(2)} MB`);

      await downloadBlob(outputBlob, outputFileName);
      debugLog(`🔍 ✅ Download initiated for ${outputFileName}`);

      hls2mp4.destroy();

      return {
        fileName: outputFileName,
        size: outputBlob.size,
        success: true,
      };
    } catch (hls2Err) {
      debugLog(`🔍 HLS2MP4 A/V conversion failed: ${hls2Err?.message || hls2Err}`);
      debugLog("🔍 Falling back to separate audio/video downloads");

      const collectInitFirst = (segments, fallbackMime) => {
        const inits = [];
        const media = [];
        for (const s of segments) {
          const part = s?.data;
          const view =
            part instanceof ArrayBuffer || part instanceof Uint8Array || part instanceof Blob
              ? part
              : part && part.buffer
                ? new Uint8Array(part.buffer, part.byteOffset || 0, part.byteLength)
                : null;
          if (!view) continue;
          (s?.isInitSegment ? inits : media).push(view);
        }
        const mimeType = segments?.[0]?.mimeType || fallbackMime;
        return {
          blob: new Blob([...inits, ...media], { type: mimeType }),
          mimeType,
        };
      };

      const videoData = collectInitFirst(videoSegments, "video/mp4");
      const audioData = collectInitFirst(audioSegments, "audio/mp4");

      const videoExt = /webm/i.test(videoData.mimeType)
        ? "webm"
        : /mp2t|mpegts|mp2t/i.test(videoData.mimeType)
          ? "ts"
          : "mp4";
      const audioExt = /aac/i.test(audioData.mimeType)
        ? "aac"
        : /webm/i.test(audioData.mimeType)
          ? "webm"
          : /mp2t|mpegts|mp2t/i.test(audioData.mimeType)
            ? "ts"
            : "mp4";

      const videoFileName = `${baseFileName}_video.${videoExt}`;
      const audioFileName = `${baseFileName}_audio.${audioExt}`;
      await downloadBlob(videoData.blob, videoFileName);
      await downloadBlob(audioData.blob, audioFileName);

      return {
        fileName: `${videoFileName} + ${audioFileName}`,
        size: videoData.blob.size + audioData.blob.size,
        success: true,
      };
    }
  } catch (error) {
    debugLog(`🔍 A/V Processing failed: ${error.message}`);
    throw error;
  }
}
