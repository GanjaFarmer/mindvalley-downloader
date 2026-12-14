import { logDebug, logMemory } from './skool-logger.js';

export async function initStreamingDownload(request, sender, sendResponse) {
  try {
    logDebug(
      `🎓 Background Script: 🌊 INIT STREAMING DOWNLOAD for ${request.fileName}`
    );

    const {
      sessionId,
      fileName,
      totalSegments,
      manifestContent,
      renditionContent,
    } = request;

    const sessionData = {
      sessionId,
      fileName,
      totalSegments,
      manifestContent,
      renditionContent,
      receivedSegments: 0,
      segments: {},
      startTime: Date.now(),
      status: "receiving",
    };

    await this.utils.set(`skool_stream_${sessionId}`, sessionData);

    logDebug(
      `🎓 Background Script: ✅ Streaming session initialized: ${sessionId}`
    );
    if (sendResponse) {
      sendResponse({ success: true, sessionId });
    }
  } catch (error) {
    console.error("❌ Error initializing streaming download:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export async function streamSegmentBatch(request, sender, sendResponse) {
  try {
    const { sessionId, batchNumber, batchData, isLastBatch } = request;

    logDebug(
      `🎓 Background Script: 📦 Receiving batch ${batchNumber} with ${batchData.length} segments (last: ${isLastBatch})`
    );

    const sessionKey = `skool_stream_${sessionId}`;
    const sessionData = await this.utils.get(sessionKey);

    if (!sessionData) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    batchData.forEach((segment, index) => {
      const segmentIndex = (batchNumber - 1) * 10 + index;
      sessionData.segments[segmentIndex] = segment;
    });

    sessionData.receivedSegments += batchData.length;

    const progress =
      (sessionData.receivedSegments / sessionData.totalSegments) * 100;
    this.utils.sendProgressToPopup(
      progress,
      `Streaming: ${sessionData.receivedSegments}/${sessionData.totalSegments} segments`,
      "",
      `skool_stream_${sessionId}` // Use unique downloadId for streaming
    );

    await this.utils.set(sessionKey, sessionData);

    logDebug(
      `🎓 Background Script: ✅ Batch ${batchNumber} stored. Progress: ${sessionData.receivedSegments}/${sessionData.totalSegments}`
    );

    if (sendResponse) {
      sendResponse({
        success: true,
        receivedSegments: sessionData.receivedSegments,
      });
    }
  } catch (error) {
    console.error("❌ Error processing segment batch:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export async function finalizeStreamingDownload(request, sender, sendResponse) {
  try {
    const { sessionId } = request;

    logDebug(
      `🎓 Background Script: 🏁 FINALIZING STREAMING DOWNLOAD for session ${sessionId}`
    );

    const sessionKey = `skool_stream_${sessionId}`;
    const sessionData = await this.utils.get(sessionKey);

    if (!sessionData) {
      throw new Error(`Session not found: ${sessionId}`);
    }

    if (sessionData.receivedSegments !== sessionData.totalSegments) {
      throw new Error(
        `Missing segments: received ${sessionData.receivedSegments}, expected ${sessionData.totalSegments}`
      );
    }

    logDebug(
      `🎓 Background Script: 📦 Assembling ${sessionData.receivedSegments} segments into ${sessionData.fileName}`
    );

    const segmentsArray = [];
    for (let i = 0; i < sessionData.totalSegments; i++) {
      if (!sessionData.segments[i]) {
        throw new Error(`Missing segment at index ${i}`);
      }
      segmentsArray.push(sessionData.segments[i]);
    }

    const globalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      activeDownloads: globalState.activeDownloads + 1,
    });

    await this.utils.safeCreateOffscreenDocument();

    await this.assembleAndSaveSkoolVideo(
      segmentsArray,
      sessionData.fileName,
      sessionData.manifestContent,
      sessionData.renditionContent
    );

    await this.utils.remove(sessionKey);

    logDebug(
      `🎓 Background Script: ✅ Streaming download completed: ${sessionData.fileName}`
    );
    // Don't send download complete here - let the actual Chrome download completion handle it
    logDebug(
      "📥 Skool streaming processing completed, awaiting Chrome download completion"
    );

    if (sendResponse) {
      sendResponse({ success: true });
    }
  } catch (error) {
    console.error("❌ Error finalizing streaming download:", error);
    this.utils.sendDownloadError(
      `Streaming download failed: ${error.message}`
    );
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  } finally {
    const globalState = this.utils.getGlobalState();
    if (globalState.activeDownloads > 0) {
      this.utils.setGlobalState({
        activeDownloads: globalState.activeDownloads - 1,
      });
    }
    // Don't close offscreen here - let the Chrome download completion handle it
    logDebug(
      `📊 Skool handler finished, activeDownloads: ${globalState.activeDownloads}, keeping offscreen open for Chrome download`
    );
  }
}

export async function abortStreamingDownload(request, sender, sendResponse) {
  try {
    const { sessionId } = request;

    logDebug(
      `🎓 Background Script: ❌ ABORTING STREAMING DOWNLOAD for session ${sessionId}`
    );

    const sessionKey = `skool_stream_${sessionId}`;
    await this.utils.remove(sessionKey);

    logDebug(
      `🎓 Background Script: ✅ Streaming download session aborted and cleaned up: ${sessionId}`
    );

    if (sendResponse) {
      sendResponse({ success: true });
    }
  } catch (error) {
    console.error("❌ Error aborting streaming download:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export async function assembleAndSaveSkoolVideo(segments, fileName) {
  try {
    logDebug('🧩 assembleAndSaveSkoolVideo:start', { segs: segments?.length ?? 0, fileName });
    logMemory('assemble:start');
    segments.sort((a, b) => a.index - b.index);

    const totalSize = segments.reduce(
      (sum, segment) => sum + segment.size,
      0
    );
    logDebug(
      `🎓 Assembling ${segments.length} segments, total size: ${totalSize} bytes`
    );

    segments.forEach((segment, idx) => {
      logDebug(
        `🎓 Segment ${idx + 1}: index=${segment.index}, size=${
          segment.size
        } bytes`
      );
    });

    const videoData = new Uint8Array(totalSize);
    logMemory('assemble:after-alloc');
    let offset = 0;

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      const segmentData = new Uint8Array(segment.data);
      videoData.set(segmentData, offset);
      offset += segment.size;

      logDebug(
        `🎓 Assembled segment ${i + 1}/${
          segments.length
        }, offset: ${offset}, total progress: ${offset}/${totalSize} bytes`
      );

      const progress = Math.round(80 + (i / segments.length) * 15);
      this.utils.sendProgressToPopup(
        progress,
        `Assembling segment ${i + 1}/${segments.length}...`
      );
    }

    logDebug(
      `🎓 Video assembly complete, final size: ${videoData.byteLength} bytes`
    );

    const videoBlob = new Blob([videoData], { type: "video/mp4" });
    logDebug(`🎓 Created video blob, size: ${videoBlob.size} bytes`);
    logMemory('assemble:after-blob');

    this.utils.sendProgressToPopup(95, "Converting to download format...", "", this.getCurrentDownloadId());

    const arrayBuffer = await videoBlob.arrayBuffer();
    logMemory('assemble:after-arrayBuffer');
    const uint8Array = new Uint8Array(arrayBuffer);

    logDebug(
      `🎓 Converting ${uint8Array.length} bytes to base64 data URL...`
    );

    let base64String = "";
    const chunkSize = 8192;

    for (let i = 0; i < uint8Array.length; i += chunkSize) {
      const chunk = uint8Array.slice(i, i + chunkSize);
      base64String += btoa(String.fromCharCode.apply(null, chunk));

      if (i % (chunkSize * 10) === 0) {
        const progress = Math.round((i / uint8Array.length) * 100);
        logDebug(
          `🎓 Base64 conversion progress: ${progress}% (${i}/${uint8Array.length} bytes)`
        );
        this.utils.sendProgressToPopup(
          95 + progress * 0.03,
          `Converting to download format... ${progress}%`
        );
      }
    }

    const dataUrl = `data:video/mp4;base64,${base64String}`;
    logDebug(`🎓 Data URL created successfully`);

    this.utils.sendProgressToPopup(98, "Saving video file...", "", this.getCurrentDownloadId());

    try {
      const saveAs = (await this.utils.getDownloadSaveAs?.()) ?? true;
      const downloadId = await chrome.downloads.download({
        url: dataUrl,
        filename: fileName,
        saveAs,
      });

      logDebug(`🎓 Video download initiated with ID: ${downloadId} for file: ${fileName}`);
      
      // Register the download ID so completion can be tracked
      await chrome.runtime.sendMessage({
        action: "registerSkoolDownload", 
        downloadId: downloadId,
        parentDownloadId: actualDownloadId
      });
      
      logDebug(`🎓 Download ${downloadId} registered for completion tracking`);
      
      // Send final progress update - download is now complete and handed off to browser
      this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", downloadId);
      
      // Send completion notification to properly update UI and decrement active downloads
      chrome.runtime.sendMessage({
        type: "DOWNLOAD_COMPLETE_NOTIFICATION",
        fileName: fileName,
      });
    } catch (downloadError) {
      console.error(`🎓 Download failed:`, downloadError);
      throw new Error(
        `Download failed: ${downloadError.message} (size: ${uint8Array.length} bytes, dataURL: ${dataUrl.length} chars)`
      );
    }

    logDebug(`🎓 Video saved as: ${fileName}`);
  } catch (error) {
    console.error("🎓 Failed to assemble video:", error?.stack || error);
    throw new Error(`Failed to assemble video: ${error.message}`);
  }
}

