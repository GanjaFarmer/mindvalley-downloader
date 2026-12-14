import {
  debugLog,
  logMemory,
  peekBlobHeader,
  bytesToHex,
  bytesToAscii,
  detectContainerFromBytes,
  isAdtsFrame,
} from "./env.js";

export async function opfsCreateWritableFile(suggestedName) {
  const root = await navigator.storage.getDirectory();
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  const safeName = suggestedName && suggestedName.trim() ? suggestedName : `output-${stamp}.mp4`;
  const unique = `${safeName.replace(/\s+/g, "_").replace(/[^\w\-.]/g, "")}-${stamp}-${rand}`;
  const handle = await root.getFileHandle(unique, { create: true });
  const writable = await handle.createWritable({ keepExistingData: false });
  return { root, handle, writable, name: unique };
}

export async function opfsCloseToBlob(handle, writable) {
  try {
    await writable.close();
  } catch (_) {}
  const file = await handle.getFile();
  return file;
}

export async function muxDashStreamsWithMediaBunny(videoBlob, audioBlob) {
  debugLog("🔧 MUXING: Using EncodedVideoPacketSource with proper metadata...");
  debugLog(
    `🔧 MUXING: Input - Video: ${videoBlob.type} (${videoBlob.size} bytes), Audio: ${audioBlob.type} (${audioBlob.size} bytes)`
  );

  try {
    try {
      const [vh, ah] = await Promise.all([peekBlobHeader(videoBlob, 64), peekBlobHeader(audioBlob, 64)]);
      debugLog(`🔧 MUXING: Video head hex: ${bytesToHex(vh.slice(0, 32))}`);
      debugLog(`🔧 MUXING: Video head asc: ${bytesToAscii(vh.slice(0, 32))}`);
      debugLog(`🔧 MUXING: Audio head hex: ${bytesToHex(ah.slice(0, 32))}`);
      debugLog(`🔧 MUXING: Audio head asc: ${bytesToAscii(ah.slice(0, 32))}`);
    } catch (_) {}
    const {
      Input,
      Output,
      ALL_FORMATS,
      BlobSource,
      Mp4OutputFormat,
      EncodedVideoPacketSource,
      EncodedAudioPacketSource,
      EncodedPacketSink,
      StreamTarget,
    } = await import("../../modules/mediabunny/dist/bundles/mediabunny.mjs");

    debugLog("🔧 MUXING: Creating video input...");
    const videoInput = new Input({
      source: new BlobSource(videoBlob),
      formats: ALL_FORMATS,
    });

    debugLog("🔧 MUXING: Creating audio input...");
    let audioInput = null;
    let audioInputError = null;
    let audioHeader = null;
    let audioContainer = "unknown";
    try {
      audioInput = new Input({
        source: new BlobSource(audioBlob),
        formats: ALL_FORMATS,
      });
      await audioInput.getFormat();
    } catch (e) {
      audioInputError = e;
      debugLog(`🔧 MUXING: Audio input failed to parse: ${e?.message || e}`);
    }

    debugLog("🔧 MUXING: Getting primary tracks...");
    const videoTrack = await videoInput.getPrimaryVideoTrack();
    let audioTrack = null;
    if (audioInput) {
      try {
        audioTrack = await audioInput.getPrimaryAudioTrack();
      } catch (_) {
        audioTrack = null;
      }
    }

    if (!videoTrack) throw new Error("No video track found");

    debugLog(`🔧 MUXING: Video codec: ${videoTrack.codec}, Audio codec: ${audioTrack?.codec || "none"}`);

    const videoWidth = videoTrack.codedWidth || videoTrack.displayWidth || 1920;
    const videoHeight = videoTrack.codedHeight || videoTrack.displayHeight || 1080;
    const audioChannels = audioTrack ? audioTrack.numberOfChannels || 2 : 2;
    const audioSampleRate = audioTrack ? audioTrack.sampleRate || 48000 : 48000;

    const videoDecoderConfig = await videoTrack.getDecoderConfig();
    const audioDecoderConfig = audioTrack ? await audioTrack.getDecoderConfig() : null;

    debugLog(
      `🔧 MUXING: Video: ${videoWidth}x${videoHeight}, Audio: ${audioChannels}ch @ ${audioSampleRate}Hz`
    );

    const of = await opfsCreateWritableFile(`${Date.now().toString(36)}-mux.mp4`);
    debugLog(`🔧 MUXING: OPFS file opened: ${of.name}`);
    let muxBytes = 0;
    const bridge = new WritableStream({
      async write(chunk) {
        await of.writable.write({ type: "write", position: chunk.position >>> 0, data: chunk.data });
        muxBytes += chunk.data.byteLength;
        if (((muxBytes >>> 20) % 256) === 0) {
          debugLog(`🔧 MUXING: OPFS wrote ~${(muxBytes / 1024 / 1024).toFixed(2)} MB`);
          logMemory("muxDash:stream-chunk");
        }
      },
      async close() {
        try {
          await of.writable.close();
        } catch (_) {}
      },
      async abort() {
        try {
          await of.writable.abort();
        } catch (_) {}
      },
    });
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 2 }),
      target: new StreamTarget(bridge, { chunked: true, chunkSize: 2 ** 24 }),
    });

    const videoSource = new EncodedVideoPacketSource(videoTrack.codec);

    let audioSource = null;
    if (audioTrack) {
      audioSource = new EncodedAudioPacketSource(audioTrack.codec);
    } else if (audioInputError || !audioInput || !audioTrack) {
      try {
        audioHeader = audioHeader || (await peekBlobHeader(audioBlob, 64));
        audioContainer = detectContainerFromBytes(audioHeader);
        const isAacLike = audioContainer === "aac" || isAdtsFrame(audioHeader) || /aac|mpeg/i.test(audioBlob.type);
        const isWebmLike = audioContainer === "webm" || /webm/i.test(audioBlob.type);
        if (isWebmLike || isAacLike || audioContainer === "unknown") {
          debugLog(`🔧 MUXING: Attempting audio transcode (${audioContainer}) → AAC/MP4`);
          const transcoded = await transcodeAudioBlobToAac(audioBlob);
          if (transcoded && transcoded.size > 0) {
            debugLog(`🔧 MUXING: Transcoded audio size ${(transcoded.size / 1024 / 1024).toFixed(2)} MB`);
            audioInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(transcoded) });
            audioTrack = await audioInput.getPrimaryAudioTrack();
            if (audioTrack) {
              audioSource = new EncodedAudioPacketSource(audioTrack.codec);
            }
          }
        }
      } catch (te) {
        debugLog(`🔧 MUXING: Audio transcode fallback failed: ${te?.message || te}`);
      }
    }

    output.addVideoTrack(videoSource);
    if (audioSource) {
      output.addAudioTrack(audioSource);
    }

    await output.start();

    const videoSink = new EncodedPacketSink(videoTrack);
    let videoCount = 0;
    let isFirstVideoPacket = true;

    debugLog("🔧 MUXING: Processing video packets...");

    for await (const packet of videoSink.packets()) {
      videoCount++;

      try {
        if (isFirstVideoPacket) {
          await videoSource.add(packet, {
            decoderConfig: videoDecoderConfig,
          });
          isFirstVideoPacket = false;
          debugLog("🔧 MUXING: Added first video packet with decoder config");
        } else {
          await videoSource.add(packet);
        }
      } catch (methodError) {
        debugLog(`🔧 MUXING: Error with video packet ${videoCount}: ${methodError.message}`);
        if (videoCount === 1) {
          throw methodError;
        }
      }

      if (videoCount % 100 === 0) {
        debugLog(`🔧 MUXING: Processed ${videoCount} video packets...`);
      }
    }

    debugLog(`🔧 MUXING: Processed ${videoCount} video packets total`);

    if (audioTrack && audioSource) {
      debugLog("🔧 MUXING: Processing audio packets...");

      const audioSink = new EncodedPacketSink(audioTrack);
      let audioCount = 0;
      let isFirstAudioPacket = true;

      for await (const packet of audioSink.packets()) {
        audioCount++;

        try {
          if (isFirstAudioPacket) {
            await audioSource.add(packet, {
              decoderConfig: audioDecoderConfig,
            });
            isFirstAudioPacket = false;
            debugLog("🔧 MUXING: Added first audio packet with decoder config");
          } else {
            await audioSource.add(packet);
          }
        } catch (methodError) {
          debugLog(`🔧 MUXING: Error with audio packet ${audioCount}: ${methodError.message}`);
          if (audioCount === 1) {
            throw methodError;
          }
        }

        if (audioCount % 100 === 0) {
          debugLog(`🔧 MUXING: Processed ${audioCount} audio packets...`);
        }
      }

      debugLog(`🔧 MUXING: Processed ${audioCount} audio packets total`);
    }

    await output.finalize();

    const fileBlob = await of.handle.getFile();
    debugLog(
      `✅ MUXING: completed: created ${(fileBlob.size / 1024 / 1024).toFixed(2)} MB MP4`
    );
    return fileBlob;
  } catch (error) {
    debugLog(`❌ MUXING: failed: ${error.message}`);
    debugLog(`❌ MUXING: Error stack: ${error.stack}`);
    console.error("❌ MUXING full error:", error);
    throw error;
  }
}

export async function muxDashStreamsToWebM(videoBlob, audioBlob) {
  debugLog("🔧 MUXING (WebM): Using EncodedPacketSources for VPx/Opus → WebM");
  debugLog(
    `🔧 MUXING (WebM): Input - Video: ${videoBlob.type} (${videoBlob.size} bytes), Audio: ${audioBlob.type} (${audioBlob.size} bytes)`
  );
  try {
    try {
      const [vh, ah] = await Promise.all([peekBlobHeader(videoBlob, 64), peekBlobHeader(audioBlob, 64)]);
      debugLog(`🔧 MUXING (WebM): Video head hex: ${bytesToHex(vh.slice(0, 32))}`);
      debugLog(`🔧 MUXING (WebM): Audio head hex: ${bytesToHex(ah.slice(0, 32))}`);
    } catch (_) {}

    const {
      Input,
      Output,
      ALL_FORMATS,
      BlobSource,
      WebMOutputFormat,
      EncodedVideoPacketSource,
      EncodedAudioPacketSource,
      EncodedPacketSink,
      StreamTarget,
    } = await import("../../modules/mediabunny/dist/bundles/mediabunny.mjs");

    const videoInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(videoBlob) });
    const audioInput = new Input({ formats: ALL_FORMATS, source: new BlobSource(audioBlob) });

    const videoTrack = await videoInput.getPrimaryVideoTrack();
    const audioTrack = await audioInput.getPrimaryAudioTrack();
    if (!videoTrack || !audioTrack) throw new Error("Missing tracks for WebM mux");

    const of = await opfsCreateWritableFile(`${Date.now().toString(36)}-mux.webm`);
    let muxBytes = 0;
    const bridge = new WritableStream({
      async write(chunk) {
        await of.writable.write({ type: "write", position: chunk.position >>> 0, data: chunk.data });
        muxBytes += chunk.data.byteLength;
        if (((muxBytes >>> 20) % 256) === 0) logMemory("muxWebM:stream-chunk");
      },
      async close() {
        try {
          await of.writable.close();
        } catch (_) {}
      },
      async abort() {
        try {
          await of.writable.abort();
        } catch (_) {}
      },
    });

    const output = new Output({
      format: new WebMOutputFormat(),
      target: new StreamTarget(bridge, { chunked: true, chunkSize: 2 ** 24 }),
    });

    const videoSource = new EncodedVideoPacketSource(videoTrack.codec);
    const audioSource = new EncodedAudioPacketSource(audioTrack.codec);
    output.addVideoTrack(videoSource);
    output.addAudioTrack(audioSource);

    await output.start();

    const videoSink = new EncodedPacketSink(videoTrack);
    for await (const packet of videoSink.packets()) {
      await videoSource.add(packet);
    }

    const audioSink = new EncodedPacketSink(audioTrack);
    for await (const packet of audioSink.packets()) {
      await audioSource.add(packet);
    }

    await output.finalize();
    const fileBlob = await of.handle.getFile();
    debugLog(`✅ MUXING (WebM): completed ${(fileBlob.size / 1024 / 1024).toFixed(2)} MB`);
    return fileBlob;
  } catch (error) {
    debugLog(`❌ MUXING (WebM): failed: ${error?.message || error}`);
    throw error;
  }
}

export async function transcodeAudioBlobToAac(audioBlob) {
  try {
    const {
      Input,
      Output,
      Conversion,
      ALL_FORMATS,
      BlobSource,
      BufferTarget,
      Mp4OutputFormat,
    } = await import("../../modules/mediabunny/dist/bundles/mediabunny.mjs");

    const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(audioBlob) });
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: "in-memory" }),
      target: new BufferTarget(),
    });

    const conversion = await Conversion.init({
      input,
      output,
      audio: { sampleRate: 48000, bitrate: 128000, numberOfChannels: 2 },
    });
    await conversion.execute();
    const buf = output?.target?.buffer;
    if (!buf || buf.byteLength === 0) throw new Error("Empty transcoded audio buffer");
    return new Blob([buf], { type: "audio/mp4" });
  } catch (e) {
    debugLog(`🔧 AUDIO TRANSCODE failed: ${e?.message || e}`);
    throw e;
  }
}
