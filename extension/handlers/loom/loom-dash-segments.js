import { logDebug } from '../../log.js';

// Full DASH segment downloading implementation with FastStream offscreen processing
export async function downloadDASHSegments(
  audioSegments,
  videoSegments,
  fileName,
  isEmbedUrl = false,
  videoInfo = null,
  mpdContent = null,
  sourceUrl = null,
  downloadId = null
) {
  logDebug(
    `🔽 Downloading DASH segments using FastStream approach - Audio: ${audioSegments.length}, Video: ${videoSegments.length}`
  );

  const globalState = this.utils.getGlobalState();
  // Don't modify global state here - already handled by main download function

  try {
    // Combine all segments for download with proper type identification
    // IMPORTANT: Video segments MUST come first, then audio segments
    // because offscreen script expects indices 0 to videoCount-1 to be video
    const allSegments = [];

    // Add video segments FIRST with type identifier (keep explicit init markers from the manifest)
    videoSegments.forEach((segment, index) => {
      allSegments.push({
        ...segment,
        segmentType: "video",
        segmentIndex: index,
        originalIndex: index, // Keep track of original position
        isInitSegment: !!segment.isInitSegment,
      });
    });

    // Add audio segments AFTER video segments (keep explicit init markers from the manifest)
    audioSegments.forEach((segment, index) => {
      allSegments.push({
        ...segment,
        segmentType: "audio",
        segmentIndex: index,
        originalIndex: index, // Keep track of original position
        isInitSegment: !!segment.isInitSegment,
      });
    });

    logDebug(`📦 Total segments to download: ${allSegments.length}`);
    logDebug(`📦 Video segments: ${videoSegments.length}, Audio segments: ${audioSegments.length}`);

    if (allSegments.length === 0) {
      throw new Error("No segments to download");
    }
    
    if (videoSegments.length === 0 && audioSegments.length === 0) {
      throw new Error("No video or audio segments found");
    }

    this.utils.sendProgressToPopup(0, "Preparing segment processor...", "", downloadId);

    const requestId = this.utils.uuidv4();
    const segmentsKey = `loom_dash_segments_${requestId}`;

    // Check if this is a single-file case (e.g., Loom videos that don't actually need DASH processing)
    if (videoSegments.length <= 2 && audioSegments.length <= 2) {
      logDebug("⚠️ Small segment count detected - this may be a single video file incorrectly detected as DASH");
      logDebug("🔄 Attempting simple concatenation fallback...");
      
      // For small segment counts, try a simple approach
      try {
        await this.handleSimpleDashFallback(videoSegments, audioSegments, fileName, videoInfo, downloadId);
        
        // Send completion immediately
        this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", downloadId);
        
        chrome.runtime.sendMessage({
          type: "DOWNLOAD_COMPLETE_NOTIFICATION",
          fileName: fileName,
        });
        return;
      } catch (fallbackError) {
        console.warn("⚠️ Simple fallback failed, proceeding with full DASH processing:", fallbackError);
      }
    }

    // Download segments in batches and store in IndexedDB
    await this.downloadSegmentBatches(allSegments, segmentsKey, downloadId);

    const currentGlobalState = this.utils.getGlobalState();
    if (currentGlobalState.downloadCancelled) {
      logDebug("⏹️ Download cancelled, aborting processing");
      return;
    }

    this.utils.sendProgressToPopup(85, "Processing DASH segments...", "", downloadId);

    // Queue the processing task to run sequentially
    await this.utils.queueOffscreenProcessing(async () => {
      // Send to offscreen for processing with corrected parameters
      const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.runtime.onMessage.removeListener(responseListener);
        reject(new Error("Offscreen processing timeout after 60 seconds - check console for errors"));
      }, 60000);

      const responseListener = (message) => {
        if (
          message.type === "MERGE_SEGMENTS_RESPONSE" &&
          message.requestId === requestId
        ) {
          clearTimeout(timeout);
          chrome.runtime.onMessage.removeListener(responseListener);
          if (message.success) {
            resolve(message);
          } else {
            reject(
              new Error(
                message.error?.message || "Offscreen processing failed"
              )
            );
          }
        }
      };

      chrome.runtime.onMessage.addListener(responseListener);

      logDebug("🎬 Sending DASH segments to FastStream with parameters:", {
        requestId,
        fileName,
        totalSegments: allSegments.length,
        videoCount: videoSegments.length,
        audioCount: audioSegments.length,
        isDashStream: sourceUrl && sourceUrl.includes(".mpd"),
        isEmbedSplit: isEmbedUrl,
        totalDuration: videoInfo?.duration,
        sourceUrl: sourceUrl,
        streamFormat: videoInfo?._hlsStreamFormat,
        hasManifest: !!videoInfo?._hlsManifestContent
      });
      
      chrome.runtime.sendMessage({
        type: "MERGE_SEPARATE_AV_FASTSTREAM",
        requestId,
        segmentsKey,
        fileName,
        totalSegments: allSegments.length,
        videoCount: videoSegments.length,
        audioCount: audioSegments.length,
        isDashStream: sourceUrl && sourceUrl.includes(".mpd"), // Proper DASH detection based on source URL
        isEmbedSplit: isEmbedUrl,
        videoInfo: videoInfo,
        totalDuration: videoInfo?.duration,
        mpdContent: mpdContent, // Pass MPD content for DASH processing
        sourceUrl: sourceUrl, // Add source URL like working Vimeo handler does
        streamFormat: videoInfo?._hlsStreamFormat || null,
        manifestContent: videoInfo?._hlsManifestContent || null,
      });
    });

      if (response && response.success) {
        logDebug("✅ Offscreen DASH processing completed");
        
        // Send final 100% progress update immediately upon successful response
        this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", downloadId);
        
        // Send completion notification to properly decrement active downloads
        chrome.runtime.sendMessage({
          type: "DOWNLOAD_COMPLETE_NOTIFICATION",
          fileName: fileName,
        });
      } else {
        throw new Error("Offscreen DASH processing failed");
      }
    }); // End of queueOffscreenProcessing
  } catch (error) {
    console.error("❌ DASH segments download failed:", error);
    
    // More specific error messages based on error type
    let errorMessage = `DASH Download Failed: ${error.message}`;
    if (error.message.includes("timeout")) {
      errorMessage = "DASH processing timeout - segments may be too large or offscreen document crashed";
    } else if (error.message.includes("No segments")) {
      errorMessage = "No video segments found for processing";
    }
    
    this.utils.sendDownloadError(errorMessage);
    throw error;
  } finally {
    // Don't decrement activeDownloads here - handled by main download function and DOWNLOAD_COMPLETE_NOTIFICATION
    const currentGlobalState = this.utils.getGlobalState();
    // Don't close offscreen here - let the Chrome download completion handle it
    logDebug(`📊 Loom HLS handler finished, activeDownloads: ${currentGlobalState.activeDownloads}, keeping offscreen open for Chrome download`);
  }
}

// Simple fallback for small DASH segment counts that might be single files
export async function handleSimpleDashFallback(videoSegments, audioSegments, fileName, videoInfo, downloadId = null) {
  logDebug("🔄 Simple DASH fallback: Downloading segments directly...");
  
  this.utils.sendProgressToPopup(30, "Downloading video segments...", "", downloadId);
  
  // Download all segments and combine them
  const allSegments = [...videoSegments, ...audioSegments];
  const segmentBlobs = [];
  
  for (let i = 0; i < allSegments.length; i++) {
    const segment = allSegments[i];
    logDebug(`⬇️ Downloading segment ${i + 1}/${allSegments.length}: ${segment.uri}`);
    
    const response = await fetch(segment.uri);
    if (!response.ok) {
      throw new Error(`Failed to download segment ${i + 1}: ${response.status}`);
    }
    
    const blob = await response.blob();
    segmentBlobs.push(blob);
    
    // Update progress
    const progress = (i / allSegments.length) * 80;
    this.utils.sendProgressToPopup(progress, `Downloaded segment ${i + 1}/${allSegments.length}`, "", downloadId);
  }
  
  this.utils.sendProgressToPopup(85, "Combining segments...", "", downloadId);
  
  // Combine all blobs
  const combinedBlob = new Blob(segmentBlobs, { type: 'video/mp4' });
  
  this.utils.sendProgressToPopup(95, "Initiating download...", "", downloadId);
  
  // Create download URL and trigger download
  const blobUrl = URL.createObjectURL(combinedBlob);
  
  // Use Chrome downloads API
  chrome.downloads.download({
    url: blobUrl,
    filename: fileName,
    saveAs: false
  });
  
  // Clean up URL after a delay
  setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 5000);
  
  logDebug("✅ Simple DASH fallback completed");
}

export async function downloadSegmentBatches(segments, segmentsKey, downloadId = null) {
  const keyCache = new Map();
  const fetchKeyBytes = async (keyUri) => {
    if (!keyUri) throw new Error("Missing AES-128 key URI");
    if (keyCache.has(keyUri)) return keyCache.get(keyUri);
    logDebug(`🔐 Fetching AES-128 key: ${keyUri}`);
    const resp = await fetch(keyUri, { credentials: "include" });
    if (!resp.ok) {
      throw new Error(`Key fetch failed: ${resp.status}`);
    }
    const keyBuf = await resp.arrayBuffer();
    const keyBytes = new Uint8Array(keyBuf);
    logDebug(`🔐 AES-128 key loaded (${keyBytes.length} bytes)`);
    keyCache.set(keyUri, keyBytes);
    return keyBytes;
  };

  const ivFromString = (ivString, sequenceNumber = 0) => {
    if (ivString && /^0x/i.test(ivString)) {
      const hex = ivString.slice(2).padStart(32, "0").slice(-32);
      const iv = new Uint8Array(16);
      for (let i = 0; i < 16; i += 1) {
        iv[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return iv;
    }
    const seq = Number.isFinite(sequenceNumber) ? Math.max(0, sequenceNumber) : 0;
    const iv = new Uint8Array(16);
    const view = new DataView(iv.buffer);
    // write sequence number into last 4 bytes (big-endian)
    view.setUint32(12, seq >>> 0);
    return iv;
  };

  const maybeDecryptSegment = async (segment, arrayBuffer) => {
    const keyInfo = segment?.key || null;
    if (!keyInfo || String(keyInfo.method || "").toUpperCase() !== "AES-128") {
      return arrayBuffer;
    }
    if (keyInfo.keyFormat && keyInfo.keyFormat !== "identity") {
      return arrayBuffer;
    }
    if (!crypto?.subtle) {
      throw new Error("WebCrypto unavailable for AES-128 decryption");
    }
    const keyBytes = await fetchKeyBytes(keyInfo.uri);
    const iv = ivFromString(keyInfo.iv, segment.sequenceNumber ?? segment.segmentIndex ?? 0);
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "AES-CBC" }, false, [
      "decrypt",
    ]);
    const decrypted = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, key, arrayBuffer);
    return decrypted;
  };
  const batchSize = 5;
  let completedSegments = 0;

  for (let i = 0; i < segments.length; i += batchSize) {
    const currentGlobalState = this.utils.getGlobalState();
    if (currentGlobalState.downloadCancelled) {
      logDebug("⏹️ Segment download cancelled by user");
      return;
    }

    const batch = segments.slice(i, i + batchSize);
    logDebug(
      `📦 Downloading DASH batch ${Math.floor(i / batchSize) + 1}/${Math.ceil(
        segments.length / batchSize
      )} (${batch.length} segments)`
    );

    const batchPromises = batch.map(async (segment, batchIndex) => {
      const segmentNumber = i + batchIndex;

      try {
        const headers = {};
        if (segment.byteRange && Number.isFinite(segment.byteRange.length)) {
          const start = Number(segment.byteRange.offset || 0) || 0;
          const end = start + Number(segment.byteRange.length) - 1;
          if (end >= start) {
            headers.Range = `bytes=${start}-${end}`;
          }
        }
        const response = await fetch(segment.uri, { headers });
        if (!response.ok) {
          throw new Error(
            `Segment ${segmentNumber + 1} download failed: ${response.status}`
          );
        }

        let arrayBuffer = await response.arrayBuffer();
        try {
          arrayBuffer = await maybeDecryptSegment(segment, arrayBuffer);
        } catch (decryptErr) {
          console.warn(
            `❌ Decryption failed for segment ${segmentNumber + 1}:`,
            decryptErr?.message || decryptErr
          );
          throw decryptErr;
        }
        // Reduced logging: Only log every 50th segment or errors to reduce spam
        if ((segmentNumber + 1) % 50 === 0 || segmentNumber === segments.length - 1) {
          logDebug(
            `✅ ${segment.segmentType} segment ${segmentNumber + 1}/${
              segments.length
            } downloaded (${arrayBuffer.byteLength} bytes)`
          );
        }

        // Detect container signature to mark init segments & mime type
        const header = new Uint8Array(arrayBuffer.slice(0, Math.min(4096, arrayBuffer.byteLength)));
        const asciiWindow = (() => {
          try { return Array.from(header).map(b => (b >= 32 && b <= 126) ? String.fromCharCode(b) : '.').join(''); } catch (_) { return ''; }
        })();
        const containsAscii = (s) => asciiWindow.indexOf(s) !== -1;
        const hasFtyp = containsAscii('ftyp');
        const hasMoov = containsAscii('moov');
        const hasMoof = containsAscii('moof');
        const isEbml =
          header.length >= 4 &&
          header[0] === 0x1a &&
          header[1] === 0x45 &&
          header[2] === 0xdf &&
          header[3] === 0xa3;
        const isTs =
          header.length >= 1 && header[0] === 0x47;
        let tsSyncHits = 0;
        if (!isTs && header.length >= 188 * 3) {
          for (let i = 188; i < Math.min(header.length, 188 * 5); i += 188) {
            if (header[i] === 0x47) tsSyncHits += 1;
          }
        }
        const looksLikeTs = isTs || tsSyncHits >= 2;
        const isAdts =
          header.length >= 2 &&
          header[0] === 0xff &&
          (header[1] & 0xf6) === 0xf0;
        const detectedContainer = isEbml
          ? "webm"
          : hasFtyp || hasMoov || hasMoof
            ? "mp4"
            : looksLikeTs
              ? "ts"
            : isAdts
              ? "aac"
              : "unknown";
        const detectedInit =
          detectedContainer === "mp4" ? hasFtyp || hasMoov : detectedContainer === "webm" ? isEbml : false;
        const isInitSegment = Boolean(segment.isInitSegment || segment.segmentIndex === -1 || detectedInit);
        let mimeType = segment.mimeType || null;
        if (detectedContainer === "aac") {
          mimeType = "audio/aac";
        } else if (detectedContainer === "webm") {
          mimeType = `${segment.segmentType}/webm`;
        } else if (detectedContainer === "mp4") {
          mimeType = `${segment.segmentType}/mp4`;
        } else if (detectedContainer === "ts") {
          mimeType = `${segment.segmentType}/mp2t`;
        } else if (!mimeType) {
          mimeType = `${segment.segmentType}/mp4`;
        }
        if (mimeType && segment.segmentType === "audio" && mimeType.startsWith("video/")) {
          mimeType = mimeType.replace("video/", "audio/");
        }

        // Store enriched segment metadata wrapper providing direct ArrayBuffer access
        const segmentKey = `${segmentsKey}_${segmentNumber}`;
        
        // Create wrapper that allows both direct .data access and preserves metadata
        const segmentWrapper = {
          data: arrayBuffer,  // Direct ArrayBuffer access for FastStream
          isInitSegment,
          segmentType: segment.segmentType,
          segmentIndex: segment.segmentIndex || 0,
          mimeType,
          url: segment.uri,
        };
        
        await this.utils.set(segmentKey, segmentWrapper);

        return true;
      } catch (error) {
        console.error(`❌ Segment ${segmentNumber + 1} failed:`, error);
        throw error;
      }
    });

    await Promise.all(batchPromises);

    completedSegments += batch.length;
    const progress = (completedSegments / segments.length) * 75;
    this.utils.sendProgressToPopup(
      Math.min(progress, 80),
      `Downloaded ${completedSegments}/${segments.length} DASH segments`,
      "",
      downloadId
    );

    // Garbage collection
    if (i % (batchSize * 4) === 0 && typeof globalThis.gc === "function") {
      logDebug("🗑️ Running garbage collection");
      globalThis.gc();
    }
  }

  logDebug(
    `✅ All ${segments.length} DASH segments downloaded and stored`
  );
}
