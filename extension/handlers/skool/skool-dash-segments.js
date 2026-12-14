import { logDebug, logMemory } from './skool-logger.js';

export async function downloadDASHSegments(
  audioSegments,
  videoSegments,
  fileName,
  isEmbedSplit = false,
  downloadId
) {
  logDebug(
    `🔽 Downloading DASH segments using FastStream approach - Audio: ${audioSegments.length}, Video: ${videoSegments.length}`
  );

  const globalState = this.utils.getGlobalState();
  this.utils.setGlobalState({
    // Don't reset downloadCancelled flag here - let cancellation system manage it
    activeDownloads: globalState.activeDownloads + 1,
  });

  try {
    // Combine all segments for download
    const allSegments = [];

    // Add audio segments with type identifier
    audioSegments.forEach((segment, index) => {
      allSegments.push({
        ...segment,
        segmentType: "audio",
        segmentIndex: index,
      });
    });

    // Add video segments with type identifier
    videoSegments.forEach((segment, index) => {
      allSegments.push({
        ...segment,
        segmentType: "video",
        segmentIndex: index,
      });
    });

    logDebug(`📦 Total segments to download: ${allSegments.length}`);

    if (allSegments.length === 0) {
      throw new Error("No segments to download");
    }

    this.utils.sendProgressToPopup(75, "Preparing segment processor...", "", downloadId);
    await this.utils.safeCreateOffscreenDocument();

    const requestId = this.utils.uuidv4();
    const segmentsKey = `skool_dash_segments_${requestId}`;

    // Download segments in batches and store in IndexedDB
    await this.downloadSegmentBatches(allSegments, segmentsKey, downloadId);

    const currentGlobalState = this.utils.getGlobalState();
    if (currentGlobalState.downloadCancelled) {
      logDebug("⏹️ Download cancelled, aborting processing");
      return;
    }

    this.utils.sendProgressToPopup(85, "Processing DASH segments...", "", downloadId);

    // Send to offscreen for processing
    const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.runtime.onMessage.removeListener(responseListener);
        reject(new Error("Offscreen processing timeout"));
      }, 300000);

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

      chrome.runtime.sendMessage({
        type: "MERGE_SEGMENTS_FASTSTREAM",
        requestId,
        segmentsKey,
        fileName,
        totalSegments: allSegments.length,
        segmentTypes: {
          audioCount: audioSegments.length,
          videoCount: videoSegments.length,
        },
        isDashStream: true,
        isEmbedSplit,
      });
    });

    if (response && response.success) {
      logDebug("✅ Offscreen DASH processing completed");
      
      // Send final 100% progress update  
      this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", downloadId);
      
      // Send completion notification to properly update UI and decrement active downloads
      chrome.runtime.sendMessage({
        type: "DOWNLOAD_COMPLETE_NOTIFICATION",
        fileName: fileName,
      });
      
      // Don't send download complete here - let the actual Chrome download completion handle it
      logDebug(
        "📥 Skool DASH processing completed, awaiting Chrome download completion"
      );
    } else {
      throw new Error("Offscreen DASH processing failed");
    }
  } catch (error) {
    console.error("❌ DASH segments download failed:", error);
    this.utils.sendDownloadError(`DASH Download Failed: ${error.message}`);
    throw error;
  } finally {
    const currentGlobalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      activeDownloads: Math.max(0, currentGlobalState.activeDownloads - 1),
    });
    // Don't close offscreen here - let the Chrome download completion handle it
    logDebug(
      `📊 Skool DASH handler finished, activeDownloads: ${currentGlobalState.activeDownloads}, keeping offscreen open for Chrome download`
    );
  }
}

export async function downloadSegmentBatches(segments, segmentsKey, downloadId) {
  const batchSize = 25; // Increased from 10 to 25 for better DASH performance 
  let completedSegments = 0;

  for (let i = 0; i < segments.length; i += batchSize) {
    logMemory(`segmentBatches:batch-start:${Math.floor(i / batchSize) + 1}`);
    const currentGlobalState = this.utils.getGlobalState();
    if (currentGlobalState.downloadCancelled) {
      logDebug("⏹️ Segment download cancelled by user");
      return;
    }

    const batch = segments.slice(i, i + batchSize);
    const batchNumber = Math.floor(i / batchSize) + 1;
    const totalBatches = Math.ceil(segments.length / batchSize);
    
    logDebug(
      `📦 Downloading concurrent DASH batch ${batchNumber}/${totalBatches} (${batch.length} segments)`
    );

    const batchStartTime = Date.now();
    const batchPromises = batch.map(async (segment, batchIndex) => {
      const segmentNumber = i + batchIndex;
      const segmentStartTime = Date.now();

      try {
        const response = await fetch(segment.uri);
        if (!response.ok) {
          throw new Error(
            `Segment ${segmentNumber + 1} download failed: ${response.status}`
          );
        }

        const arrayBuffer = await response.arrayBuffer();
        const segmentDuration = Date.now() - segmentStartTime;
        const speedKbps = (arrayBuffer.byteLength / 1024) / (segmentDuration / 1000);
        
        logDebug(
          `✅ ${segment.segmentType} segment ${segmentNumber + 1}/${
            segments.length
          } downloaded (${arrayBuffer.byteLength} bytes, ${speedKbps.toFixed(1)} KB/s)`
        );

        // Inspect container signature to mark init segments and mime types
        const header = new Uint8Array(arrayBuffer.slice(0, Math.min(4096, arrayBuffer.byteLength)));
        const asciiWindow = (() => {
          try { return Array.from(header).map(b => (b >= 32 && b <= 126) ? String.fromCharCode(b) : '.').join(''); } catch (_) { return ''; }
        })();
        const containsAscii = (s) => asciiWindow.indexOf(s) !== -1;
        const hasFtyp = containsAscii('ftyp');
        const hasMoov = containsAscii('moov');
        const hasMoof = containsAscii('moof');
        const isEbml = header.length >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
        const detectedContainer = isEbml ? 'webm' : (hasFtyp || hasMoov || hasMoof ? 'mp4' : 'unknown');
        const isInitSegment = detectedContainer === 'mp4' ? (hasFtyp || hasMoov) : (detectedContainer === 'webm' ? true : false);
        const mimeType = `${segment.segmentType}/${detectedContainer === 'webm' ? 'webm' : 'mp4'}`;

        // Store in IndexedDB with enriched segment metadata
        const segmentKey = `${segmentsKey}_${segmentNumber}`;
        await this.utils.set(segmentKey, {
          data: arrayBuffer,
          segmentType: segment.segmentType,
          segmentIndex: segment.segmentIndex,
          globalIndex: segmentNumber,
          isInitSegment,
          mimeType,
        });

        return { success: true, size: arrayBuffer.byteLength, duration: segmentDuration };
      } catch (error) {
        console.error(`❌ Segment ${segmentNumber + 1} failed:`, error);
        throw error;
      }
    });

    const batchResults = await Promise.all(batchPromises);
    logMemory(`segmentBatches:batch-end:${batchNumber}`);
    const batchDuration = Date.now() - batchStartTime;
    
    // Calculate DASH batch performance metrics
    const batchSize_bytes = batchResults.reduce((sum, result) => sum + (result.size || 0), 0);
    const avgSpeedKbps = (batchSize_bytes / 1024) / (batchDuration / 1000);

    completedSegments += batch.length;
    const progress = (completedSegments / segments.length) * 75;
    this.utils.sendProgressToPopup(
      Math.min(progress, 80),
      `Downloaded ${completedSegments}/${segments.length} DASH segments (${avgSpeedKbps.toFixed(1)} KB/s avg)`,
      `${avgSpeedKbps.toFixed(1)} KB/s avg`,
      downloadId
    );
    
    logDebug(`📦 DASH batch ${batchNumber} completed: ${batch.length} segments, ${(batchSize_bytes/1024/1024).toFixed(2)} MB, avg ${avgSpeedKbps.toFixed(1)} KB/s`);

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

export async function mergeAudioVideo(audioData, videoData, fileName, isEmbedSplit, downloadId) {
  try {
    if (audioData.length === 0 && videoData.length === 0) {
      throw new Error("No data to merge");
    }

    if (audioData.length === 0) {
      logDebug("📹 Video-only DASH stream");
      const videoBlob = this.concatenateSegments(videoData);
      await this.saveBlob(videoBlob, fileName, downloadId);
      return;
    }

    if (videoData.length === 0) {
      logDebug("🎵 Audio-only DASH stream");
      const audioBlob = this.concatenateSegments(audioData);
      const audioFileName = fileName.replace(".mp4", ".m4a");
      await this.saveBlob(audioBlob, audioFileName, downloadId);
      return;
    }

    logDebug(
      "⚠️ DASH streams with separate audio and video cannot be properly merged in this mode"
    );
    logDebug("🔄 Saving separate audio and video files instead");

    const audioBlob = this.concatenateSegments(audioData);
    const videoBlob = this.concatenateSegments(videoData);

    logDebug(`🎵 Audio blob size: ${audioBlob.size} bytes`);
    logDebug(`📹 Video blob size: ${videoBlob.size} bytes`);

    // Save separate files since combined merging isn't available in this mode
    if (isEmbedSplit) {
      const audioFileName = fileName.replace(".mp4", "_audio.m4a");
      const videoFileName = fileName.replace(".mp4", "_video.mp4");

      await Promise.all([
        this.saveBlob(audioBlob, audioFileName, downloadId),
        this.saveBlob(videoBlob, videoFileName, downloadId),
      ]);

      logDebug(
        `✅ Saved separate files: ${audioFileName} and ${videoFileName}`
      );
    } else {
      await this.saveBlob(videoBlob, fileName, downloadId);
      const audioFileName = fileName.replace(".mp4", "_audio.m4a");
      await this.saveBlob(audioBlob, audioFileName, downloadId);

      logDebug(
        `✅ Saved separate files: ${fileName} and ${audioFileName}`
      );
    }
  } catch (error) {
    console.error("❌ Merge failed:", error);
    throw error;
  }
}

