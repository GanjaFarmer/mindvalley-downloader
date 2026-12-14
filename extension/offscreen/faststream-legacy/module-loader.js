import { debugLog, logMemory, toUint8Array, containsMP4Box } from "./env.js";
import { processDashSegments } from "./dash-process.js";

let SimpleHLS2MP4Converter = null;

export function getSimpleHLS2MP4Converter() {
  return SimpleHLS2MP4Converter;
}

export async function loadModules() {
  try {
    debugLog("🔄 Loading modules...");
    debugLog("✅ IndexedDB module imported");
    logMemory("loadModules:start");

    const { HLS2MP4 } = await import("../../modules/hls2mp4/hls2mp4.mjs");

    SimpleHLS2MP4Converter = class FastStreamHLS2MP4Wrapper {
      constructor(options = {}) {
        this.cancelled = false;
        this.progressCallback = options.onProgress;
        this.hls2mp4 = null;
      }

      cancel() {
        this.cancelled = true;
        if (this.hls2mp4) {
          this.hls2mp4.cancel();
        }
      }

      async convertSegments(segments, options = {}) {
        debugLog(`🔧 FastStream converter processing ${segments.length} segments`);
        debugLog(`🔧 Stream format detected: ${options.streamFormat || "unknown"}`);

        try {
          if (await this.isFMP4Stream(segments, options)) {
            debugLog("🔧 Detected fMP4 HLS stream with init segments");
            return await this.convertFMP4Segments(segments, options);
          }

          if (options.isDASH || options.segmentType === "DASH") {
            debugLog("🔧 Detected DASH segments, processing...");
            return await this.convertDashSegments(segments, options);
          }

          debugLog("🔧 Processing traditional TS segments");
          return await this.convertTSSegments(segments, options);
        } catch (error) {
          debugLog(`🔧 FastStream conversion failed: ${error.message}`);
          throw error;
        }
      }

      // fMP4 vs TS comes from real evidence only: the caller's streamFormat, an #EXT-X-MAP tag in the playlist, or the
      // first segment's own bytes. #EXT-X-VERSION is not evidence: version 6+ playlists often carry plain TS segments.
      async isFMP4Stream(segments, options) {
        if (
          options.streamFormat === "fmp4" ||
          options.sourceUrl?.includes("sf=fmp4") ||
          options.sourceUrl?.includes("format=fmp4")
        ) {
          debugLog("🔧 fMP4 detected via URL parameters");
          return true;
        }

        if (options.manifestContent && options.manifestContent.includes("#EXT-X-MAP:")) {
          debugLog("🔧 fMP4 indicator: EXT-X-MAP");
          return true;
        }

        if (segments.length > 0) {
          const firstSegment = segments[0];
          const outer = firstSegment && typeof firstSegment === "object" && "data" in firstSegment
            ? firstSegment.data
            : firstSegment;
          const bytes = outer && typeof outer === "object" && "data" in outer ? outer.data : outer;

          const container = this.sniffHlsSegmentContainer(await this.readHlsSegmentHead(bytes));
          if (container !== "unknown") {
            debugLog(`🔧 First segment bytes look like ${container}`);
            return container === "fmp4";
          }

          if (this.containsMP4Box(bytes, "ftyp") || this.containsMP4Box(bytes, "moof")) {
            debugLog("🔧 Found MP4 box structure in segments");
            return true;
          }
        }

        return false;
      }

      // First bytes of a stored segment without consuming it (Blob.slice copies nothing). Other shapes read as empty.
      async readHlsSegmentHead(data, length = 512) {
        try {
          if (typeof Blob !== "undefined" && data instanceof Blob) {
            return new Uint8Array(await data.slice(0, length).arrayBuffer());
          }
          if (data instanceof ArrayBuffer) {
            return new Uint8Array(data, 0, Math.min(data.byteLength, length));
          }
          if (ArrayBuffer.isView(data)) {
            return new Uint8Array(data.buffer, data.byteOffset, Math.min(data.byteLength, length));
          }
        } catch (_) {}
        return new Uint8Array(0);
      }

      // "ts": MPEG-TS sync byte 0x47 at offset 0 and at the next 188-byte packet. "fmp4": an ISO-BMFF box header
      // that starts a fragmented-MP4 segment. Anything else is "unknown" and falls back to the box scan.
      sniffHlsSegmentContainer(head) {
        if (!head || head.length < 8) return "unknown";
        if (head[0] === 0x47 && (head.length <= 188 || head[188] === 0x47)) return "ts";
        const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
        return ["ftyp", "styp", "moof", "moov", "sidx", "emsg", "prft"].includes(type) ? "fmp4" : "unknown";
      }

      async convertFMP4Segments(segments, options = {}) {
        debugLog(`🔧 Processing ${segments.length} fMP4 HLS segments`);

        try {
          const { initSegments, mediaSegments } = this.separateFMP4Segments(segments);

          debugLog(
            `🔧 Found ${initSegments.length} init segments and ${mediaSegments.length} media segments`
          );

          if (initSegments.length === 0) {
            debugLog("🔧 No init segments found, trying fallback concatenation");
            return await this.fallbackConcatenateFMP4(segments, options);
          }

          const completeStream = await this.buildFMP4Stream(initSegments, mediaSegments, options);

          const result = await this.processWithMediaBunny(completeStream, options);
          return result;
        } catch (error) {
          debugLog(`🔧 fMP4 processing failed: ${error.message}`);
          debugLog("🔧 Trying fallback: concatenate all fMP4 segments");
          return await this.fallbackConcatenateFMP4(segments, options);
        }
      }

      separateFMP4Segments(segments) {
        const initSegments = [];
        const mediaSegments = [];

        for (let i = 0; i < segments.length; i++) {
          const segment = segments[i];
          const segmentData = segment.data || segment;
          const dataArray = this.toUint8Array(segmentData);

          // Segment metadata uses `isInitSegment` throughout the HLS/DASH pipeline.
          // Keep `isInit` for backwards compatibility with older stored segment objects.
          const isMarkedInit = segment.isInit === true || segment.isInitSegment === true;
          const isContentInit = this.isInitializationSegment(dataArray);
          const isInitSegment = isMarkedInit || isContentInit;

          if (isInitSegment) {
            initSegments.push(dataArray);
          } else {
            mediaSegments.push(dataArray);
          }
        }

        return { initSegments, mediaSegments };
      }

      isInitializationSegment(data) {
        if (data.length < 16) return false;

        const hasFtyp = this.containsMP4Box(data, "ftyp");
        const hasMoov = this.containsMP4Box(data, "moov");
        const hasMoof = this.containsMP4Box(data, "moof");

        if ((hasFtyp || hasMoov) && !hasMoof) {
          return true;
        }

        if (data.length < 10000 && (hasFtyp || hasMoov)) {
          return true;
        }

        return false;
      }

      async buildFMP4Stream(initSegments, mediaSegments, options) {
        debugLog("🔧 Building complete fMP4 stream");

        const initSegment = initSegments.reduce((largest, current) =>
          current.length > largest.length ? current : largest
        );

        debugLog(`🔧 Using init segment: ${initSegment.length} bytes`);

        const totalSize =
          initSegment.length + mediaSegments.reduce((sum, seg) => sum + seg.length, 0);

        const completeStream = new Uint8Array(totalSize);
        let offset = 0;

        completeStream.set(initSegment, offset);
        offset += initSegment.length;

        for (const mediaSegment of mediaSegments) {
          completeStream.set(mediaSegment, offset);
          offset += mediaSegment.length;
        }

        debugLog(`🔧 Complete fMP4 stream built: ${completeStream.length} bytes`);
        return completeStream;
      }

      async processWithMediaBunny(streamData, options) {
        debugLog(`🔧 Processing fMP4 with MediaBunny: ${streamData.length} bytes`);

        try {
          const {
            Input,
            Output,
            Conversion,
            ALL_FORMATS,
            BufferSource,
            BufferTarget,
            Mp4OutputFormat,
          } = await import("../../modules/mediabunny/dist/bundles/mediabunny.mjs");

          const input = new Input({
            source: new BufferSource(streamData.buffer),
            formats: ALL_FORMATS,
          });

          const output = new Output({
            format: new Mp4OutputFormat({
              fastStart: "in-memory",
            }),
            target: new BufferTarget(),
          });

          debugLog("🔧 Starting MediaBunny conversion...");

          const conversion = await Conversion.init({
            input: input,
            output: output,
          });

          await conversion.execute();

          const outputBuffer = output.target.buffer;
          if (!outputBuffer || outputBuffer.byteLength === 0) {
            throw new Error("MediaBunny conversion failed - output buffer is empty");
          }

          const outputBlob = new Blob([outputBuffer], { type: "video/mp4" });

          debugLog(
            `🔧 MediaBunny conversion successful: ${(
              outputBlob.size /
              1024 /
              1024
            ).toFixed(2)} MB`
          );

          return outputBlob;
        } catch (error) {
          debugLog(`🔧 MediaBunny processing failed: ${error.message}`);
          throw error;
        }
      }

      async fallbackConcatenateFMP4(segments, options) {
        debugLog(`🔧 Fallback: concatenating ${segments.length} fMP4 segments`);

        try {
          const totalSize = segments.reduce((sum, segment) => {
            const segmentData = segment.data || segment;
            const dataArray = this.toUint8Array(segmentData);
            return sum + dataArray.length;
          }, 0);

          const concatenated = new Uint8Array(totalSize);
          let offset = 0;

          for (const segment of segments) {
            const segmentData = segment.data || segment;
            const dataArray = this.toUint8Array(segmentData);
            concatenated.set(dataArray, offset);
            offset += dataArray.length;
          }

          const resultBlob = new Blob([concatenated], { type: "video/mp4" });

          debugLog(
            `🔧 Fallback concatenation complete: ${(
              resultBlob.size /
              1024 /
              1024
            ).toFixed(2)} MB`
          );

          return resultBlob;
        } catch (error) {
          debugLog(`🔧 Fallback concatenation failed: ${error.message}`);
          throw error;
        }
      }

      async convertTSSegments(segments, options = {}) {
        debugLog("🔧 Processing traditional TS segments with FastStream HLS2MP4");

        this.hls2mp4 = new HLS2MP4();

        if (this.progressCallback) {
          this.hls2mp4.on("progress", this.progressCallback);
        }

        const finalDuration = options.totalDuration || options.duration || segments.length * 2;

        const level = {
          audioCodec: options.audioCodec || "mp4a.40.2",
          videoCodec: options.videoCodec || "avc1.42E01E",
          details: {
            totalduration: finalDuration,
          },
        };

        const zippedFragments = [];

        for (let i = 0; i < segments.length; i++) {
          if (this.cancelled) {
            throw new Error("Conversion cancelled");
          }

          const seg = segments[i];
          const outer = seg && typeof seg === "object" && "data" in seg ? seg.data : seg;
          const inner = outer && typeof outer === "object" && "data" in outer ? outer.data : outer;

          let arrayBuffer;
          if (inner instanceof ArrayBuffer) {
            arrayBuffer = inner;
          } else if (inner instanceof Uint8Array) {
            arrayBuffer =
              inner.byteOffset === 0 && inner.byteLength === inner.buffer.byteLength
                ? inner.buffer
                : inner.slice().buffer;
          } else if (inner instanceof Blob) {
            arrayBuffer = await inner.arrayBuffer();
          } else if (inner && inner.buffer && inner.byteLength !== undefined) {
            try {
              arrayBuffer = new Uint8Array(inner.buffer, inner.byteOffset || 0, inner.byteLength)
                .slice()
                .buffer;
            } catch {
              const blob = new Blob([inner]);
              arrayBuffer = await blob.arrayBuffer();
            }
          } else {
            const blob = new Blob([inner]);
            arrayBuffer = await blob.arrayBuffer();
          }

          const fragment = {
            track: 0,
            fragment: {
              sn: i,
              cc: 0,
            },
            async getEntry() {
              return {
                async getDataFromBlob() {
                  return arrayBuffer;
                },
              };
            },
          };

          zippedFragments.push(fragment);
        }

        debugLog(
          `🔧 Starting FastStream TS conversion with ${zippedFragments.length} fragments`
        );

        const resultBlob = await this.hls2mp4.convert(level, null, null, null, zippedFragments);

        debugLog(
          `🔧 FastStream TS conversion complete: ${(
            resultBlob.size /
            1024 /
            1024
          ).toFixed(2)} MB`
        );

        return resultBlob;
      }

      toUint8Array = toUint8Array;

      containsMP4Box = containsMP4Box;

      async convertDashSegments(segments, options = {}) {
        debugLog(`🔧 DASH: Processing ${segments.length} DASH segments with proper muxing`);
        console.log("📝 DASH.convert start", {
          segCount: segments?.length ?? 0,
          hasMpd: !!options?.mpdData,
        });
        logMemory("convertDashSegments:start");

        try {
          const result = await processDashSegments(segments, options.mpdData || {});
          logMemory("convertDashSegments:after-process");

          if (result.videoBlob && result.audioBlob) {
            debugLog(
              `🔧 DASH: Successfully created separate files - Video: ${(
                result.videoBlob.size /
                1024 /
                1024
              ).toFixed(2)} MB, Audio: ${(
                result.audioBlob.size /
                1024 /
                1024
              ).toFixed(2)} MB`
            );
            return result;
          } else if (result.videoBlob) {
            debugLog(
              `🔧 DASH: Successfully created video file: ${(
                result.videoBlob.size /
                1024 /
                1024
              ).toFixed(2)} MB (no audio)`
            );
            return result;
          } else {
            debugLog(
              `🔧 DASH: Successfully created ${(
                result.size /
                1024 /
                1024
              ).toFixed(2)} MB file`
            );
            return result;
          }
        } catch (error) {
          debugLog(`🔧 DASH: Processing failed: ${error.message}`);
          try {
            console.error("❌ DASH.convert error stack:", error?.stack || error);
          } catch (_) {}
          throw error;
        }
      }

      destroy() {
        if (this.hls2mp4) {
          this.hls2mp4.destroy();
          this.hls2mp4 = null;
        }
      }
    };

    debugLog("✅ All modules loaded successfully");
    logMemory("loadModules:done");
    return true;
  } catch (error) {
    debugLog(`❌ Failed to load modules: ${error.message}`);
    console.error("Failed to load modules:", error);
    return false;
  }
}
