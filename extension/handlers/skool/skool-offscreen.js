import { logDebug, logMemory } from './skool-logger.js';

export async function processSegmentsInOffscreen(downloadId, fileName, totalSegments, totalDuration, videoCount, audioCount, options = {}) {
  logDebug(`🎓 Starting offscreen processing for: ${fileName}`);
  
  try {
    const segmentsKey = `skool_segment_${downloadId}`;
    
    // Queue the processing task to run sequentially (like Vimeo/Loom)
    await this.utils.queueOffscreenProcessing(async () => {
      // Send to offscreen for processing
      if (audioCount > 0) {
        logDebug(`🎓 🎵 Using separate A/V processing: ${videoCount} video + ${audioCount} audio segments`);
        
        // Wait for A/V processing to complete
        const response = await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            chrome.runtime.onMessage.removeListener(responseListener);
            reject(new Error("Offscreen A/V processing timeout"));
          }, 300000); // 5 minute timeout

          const responseListener = (message) => {
            if (
              message.type === "MERGE_SEGMENTS_RESPONSE" &&
              message.requestId === downloadId
            ) {
              clearTimeout(timeout);
              chrome.runtime.onMessage.removeListener(responseListener);
              if (message.success) {
                resolve(message);
              } else {
                reject(
                  new Error(
                    message.error?.message || "Offscreen A/V processing failed"
                  )
                );
              }
            }
          };

          chrome.runtime.onMessage.addListener(responseListener);
          
          chrome.runtime.sendMessage({
            type: "MERGE_SEPARATE_AV_FASTSTREAM",
            requestId: downloadId,
            segmentsKey: segmentsKey,
            fileName: fileName,
            totalSegments: totalSegments,
            videoCount: videoCount,
            audioCount: audioCount,
            totalDuration: totalDuration,
            isDashStream: false,
            streamFormat: options.streamFormat || 'ts',
            sourceUrl: options.sourceUrl || null,
            manifestContent: options.manifestContent || null,
          });
        });
        
        if (response && response.success) {
          logDebug("✅ Offscreen A/V processing completed");
          
          // Send final 100% progress update
          this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", downloadId);
          
          // Send completion notification to properly update UI and decrement active downloads
          chrome.runtime.sendMessage({
            type: "DOWNLOAD_COMPLETE_NOTIFICATION",
            fileName: fileName,
          });
        } else {
          throw new Error("Offscreen A/V processing failed");
        }
      } else {
        // Single-stream processing
        logDebug(`🎓 📹 Using single-stream processing: ${videoCount} video segments`);
        
        // Wait for processing to complete, similar to DASH processing
        const response = await new Promise((resolve, reject) => {
          const timeout = setTimeout(() => {
            chrome.runtime.onMessage.removeListener(responseListener);
            reject(new Error("Offscreen processing timeout"));
          }, 300000); // 5 minute timeout

          const responseListener = (message) => {
            if (
              message.type === "MERGE_SEGMENTS_RESPONSE" &&
              message.requestId === downloadId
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
            requestId: downloadId,
            segmentsKey: segmentsKey,
            fileName: fileName,
            totalSegments: totalSegments,
            totalDuration: totalDuration,
            streamFormat: options.streamFormat || 'ts',
            sourceUrl: options.sourceUrl || null,
            manifestContent: options.manifestContent || null,
          });
        });
        
        if (response && response.success) {
          logDebug("✅ Offscreen segments processing completed");
          
          // Send final 100% progress update
          this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", downloadId);
          
          // Send completion notification to properly update UI and decrement active downloads
          chrome.runtime.sendMessage({
            type: "DOWNLOAD_COMPLETE_NOTIFICATION",
            fileName: fileName,
          });
        } else {
          throw new Error("Offscreen segments processing failed");
        }
      }
    }); // End of queueOffscreenProcessing
    
    logDebug('🎓 Offscreen processing completed');
    
  } catch (error) {
    console.error('❌ Failed to start offscreen processing:', error);
    this.utils.sendDownloadError(`Processing failed: ${error.message}`);
    throw error;
  }
}

export async function storeSegment(request, sender, sendResponse) {
  try {
    const {
      segmentKey,
      segmentData,
      downloadId,
      segmentIndex,
      totalSegments,
    } = request;

    // Import IndexedDB utilities
    const DB_NAME = "SerpVideoDownloaderDB";
    const STORE_NAME = "fileStore";
    const DB_VERSION = 1;

    const openDB = () => {
      return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (event) => {
          const db = event.target.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        request.onsuccess = (event) => resolve(event.target.result);
        request.onerror = (event) => reject(event.target.error);
      });
    };

    const db = await openDB();
    await new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);

      let segmentUint8Array;
      if (segmentData instanceof Uint8Array) {
        segmentUint8Array = segmentData;
        request.segmentData = null;
      } else if (segmentData instanceof ArrayBuffer) {
        segmentUint8Array = new Uint8Array(segmentData);
        request.segmentData = null;
      } else if (Array.isArray(segmentData)) {
        segmentUint8Array = new Uint8Array(segmentData);
        segmentData.length = 0;
        request.segmentData = null;
      } else if (typeof segmentData === "object" && segmentData !== null) {
        const values = Object.values(segmentData);
        segmentUint8Array = new Uint8Array(values);
        Object.keys(segmentData).forEach((key) => delete segmentData[key]);
        request.segmentData = null;
      } else {
        throw new Error(`Invalid segment data type: ${typeof segmentData}`);
      }

      const putRequest = store.put(segmentUint8Array, segmentKey);

      transaction.oncomplete = () => resolve();
      transaction.onerror = (event) => reject(event.target.error);
      putRequest.onerror = (event) => reject(event.target.error);
    });

    // Force garbage collection every 25 segments
    if (segmentIndex % 25 === 0 && typeof globalThis.gc === "function") {
      globalThis.gc();
    }

    // Log progress every 50 segments
    if (segmentIndex % 50 === 0 && segmentIndex > 0) {
      logDebug(
        `✅ Stored ${
          segmentIndex + 1
        }/${totalSegments} segments in extension IndexedDB`
      );
    }

    if (sendResponse) {
      sendResponse({ success: true });
    }
  } catch (error) {
    console.error(
      `❌ Failed to store segment ${request.segmentIndex}:`,
      error
    );
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export function handleProgress(request, sender, sendResponse) {
  this.utils.sendProgressToPopup(request.progress * 0.8, request.status, "", request.downloadId || this.getCurrentDownloadId());
  if (sendResponse) {
    sendResponse({ success: true });
  }
}

export async function handleReadyForProcessing(request, sender, sendResponse) {
  try {
    logDebug(
      "🎓 All segments in IndexedDB. Starting merge process in offscreen document."
    );
    logDebug(`🎓 📊 BACKGROUND RECEIVED: totalDuration = ${request.totalDuration ? request.totalDuration.toFixed(2) + 's' : 'undefined/null'}`);
    this.utils.sendProgressToPopup(
      80,
      "Segments downloaded. Verifying segments..."
    );

    const segmentsKey = `skool_segment_${request.downloadId}`;
    logDebug(
      `✅ Content script verified all ${request.totalSegments} segments. Proceeding with merge...`
    );
    this.utils.sendProgressToPopup(85, "Starting merge process...", "", request.downloadId || this.getCurrentDownloadId());

    await this.utils.safeCreateOffscreenDocument();

    logDebug(`🎓 📊 SENDING TO OFFSCREEN: totalDuration = ${request.totalDuration ? request.totalDuration.toFixed(2) + 's' : 'undefined/null'}`);
    
    // Check if we have separate audio/video tracks
    if (request.hasAudio && request.videoSegments && request.audioSegments) {
      logDebug(`🎓 🎵 Using separate A/V processing: ${request.videoSegments} video + ${request.audioSegments} audio segments`);
      chrome.runtime.sendMessage({
        type: "MERGE_SEPARATE_AV_FASTSTREAM",
        requestId: request.downloadId,
        segmentsKey: segmentsKey,
        fileName: request.fileName,
        totalSegments: request.totalSegments,
        videoCount: request.videoSegments,
        audioCount: request.audioSegments,
        totalDuration: request.totalDuration,
        isDashStream: false, // Skool uses HLS, not DASH
        streamFormat: 'hls',
      });
    } else {
      // Legacy single-stream processing
      chrome.runtime.sendMessage({
        type: "MERGE_SEGMENTS_FASTSTREAM",
        requestId: request.downloadId,
        segmentsKey: segmentsKey,
        fileName: request.fileName,
        totalSegments: request.totalSegments,
        totalDuration: request.totalDuration,
      });
    }

    if (sendResponse) {
      sendResponse({ success: true });
    }
  } catch (error) {
    console.error("❌ Failed to start offscreen processing:", error);
    this.utils.sendDownloadError(`Merge failed: ${error.message}`);
    const globalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      activeDownloads: Math.max(0, globalState.activeDownloads - 1),
    });
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export function handleDownloadFailed(request, sender, sendResponse) {
  console.error(
    "❌ Content script reported a download failure:",
    request.error
  );
  this.utils.sendDownloadError(request.error);
  const globalState = this.utils.getGlobalState();
  this.utils.setGlobalState({
    activeDownloads: Math.max(0, globalState.activeDownloads - 1),
  });
  if (sendResponse) {
    sendResponse({ success: true });
  }
}

