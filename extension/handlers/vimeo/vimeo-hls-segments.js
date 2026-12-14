import { logDebug } from '../../log.js';

export async function downloadHLSSegments(segments, fileName) {
  logDebug(`🔽 Downloading ${segments.length} HLS segments`);

  const globalState = this.utils.getGlobalState();
  this.utils.setGlobalState({
    activeDownloads: globalState.activeDownloads + 1,
  });
  logDebug(`📊 Active downloads: ${globalState.activeDownloads + 1}`);

  // Create a unique ID for this HLS download to track it
  const hlsDownloadId = `hls_${Date.now()}_${Math.random()
    .toString(36)
    .substr(2, 9)}`;
  this.utils.addActiveDownloadId(hlsDownloadId);
  logDebug(`📦 HLS download ID: ${hlsDownloadId}`);

  this.utils.sendProgressToPopup(30, "Downloading video segments...", "", this.mainDownloadId);

  // Check for cancellation
  if (this.utils.getGlobalState().downloadCancelled) {
    logDebug("❌ Download cancelled during HLS segment preparation");
    const globalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      activeDownloads: globalState.activeDownloads - 1,
    });
    throw new Error("Download cancelled");
  }

  try {
    logDebug(
      "📦 HLS video detected - downloading segments directly to offscreen document for processing"
    );

    this.utils.sendProgressToPopup(
      0,
      `Starting to download ${segments.length} video segments...`,
      "",
      this.mainDownloadId
    );

    this.utils.sendProgressToPopup(0, "Preparing segment processor...", "", this.mainDownloadId);
    await this.utils.safeCreateOffscreenDocument();

    const BATCH_SIZE = 10;
    const MAX_CONCURRENT_BATCHES = 1;
    const BATCH_DELAY_MS = 1;

    const requestId = this.utils.uuidv4();
    const segmentsKey = `segments_${requestId}`;

    const abortController = new AbortController();

    this.utils.sendProgressToPopup(0, "Starting segment downloads...", "", this.mainDownloadId);

    const batches = [];
    for (let i = 0; i < segments.length; i += BATCH_SIZE) {
      batches.push({
        startIndex: i,
        segments: segments.slice(i, i + BATCH_SIZE),
      });
    }

    logDebug(
      `📦 Processing ${batches.length} batches of ~${BATCH_SIZE} segments each with ${MAX_CONCURRENT_BATCHES} concurrent batches (${BATCH_DELAY_MS}ms delay between batches)`
    );

    let completedSegments = 0;
    const progressLock = { current: 0 };

    const processBatch = async (batch) => {
      if (this.utils.getGlobalState().downloadCancelled) {
        logDebug("🚫 Aborting all segment downloads");
        abortController.abort();
        throw new Error("Download cancelled by user");
      }

      const { startIndex, segments: batchSegments } = batch;

      const segmentPromises = batchSegments.map(async (segment, index) => {
        if (this.utils.getGlobalState().downloadCancelled) {
          logDebug("🚫 Aborting all segment downloads");
          abortController.abort();
          throw new Error("Download cancelled by user");
        }

        const segmentNumber = startIndex + index;

        const downloadSegmentWithRetry = async () => {
          const maxRetries = 5;
          const baseRetryDelay = 1000;
          const startTime = Date.now();
          const maxDuration = 60000;

          for (let attempt = 1; attempt <= maxRetries; attempt++) {
            if (Date.now() - startTime > maxDuration) {
              throw new Error(
                `Segment ${
                  segmentNumber + 1
                } download timed out after 60 seconds`
              );
            }

            if (this.utils.getGlobalState().downloadCancelled) {
              logDebug("🚫 Aborting all segment downloads");
              abortController.abort();
              throw new Error("Download cancelled by user");
            }

            try {
              const response = await fetch(segment.uri, {
                signal: abortController.signal,
              });

              if (this.utils.getGlobalState().downloadCancelled) {
                logDebug("🚫 Aborting all segment downloads");
                abortController.abort();
                throw new Error("Download cancelled by user");
              }

              if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
              }

              return response;
            } catch (error) {
              logDebug(
                `⚠️ Segment ${
                  segmentNumber + 1
                } download attempt ${attempt}/${maxRetries} failed:`,
                error.message
              );

              if (
                this.utils.getGlobalState().downloadCancelled ||
                error.message === "Download cancelled by user" ||
                (error.name === "AbortError" &&
                  abortController.signal.aborted)
              ) {
                logDebug("🚫 User cancelled download - not retrying");
                throw error;
              }

              if (Date.now() - startTime > maxDuration) {
                throw new Error(
                  `Segment ${
                    segmentNumber + 1
                  } download timed out after 60 seconds`
                );
              }

              if (attempt === maxRetries) {
                throw new Error(
                  `Segment ${
                    segmentNumber + 1
                  } download failed after ${maxRetries} attempts: ${
                    error.message
                  }`
                );
              }

              let waitTime = baseRetryDelay * Math.pow(2, attempt - 1);

              if (
                error.message.includes("429") ||
                error.message.includes("Too Many Requests")
              ) {
                waitTime = Math.min(15000, waitTime);
                logDebug(
                  `⏱️ Rate limit detected, waiting ${waitTime}ms before retry...`
                );
              } else if (
                error.name === "AbortError" ||
                error.message.includes("network") ||
                error.message.includes("timeout") ||
                error.message.includes("connection")
              ) {
                const jitter = Math.random() * 0.3;
                waitTime = Math.min(10000, waitTime * (1 + jitter));
                logDebug(
                  `🔄 Network error detected, waiting ${Math.round(
                    waitTime
                  )}ms before retry...`
                );
              } else {
                waitTime = Math.min(8000, waitTime);
                logDebug(`⏳ Retrying in ${waitTime}ms...`);
              }

              await new Promise((resolve) => setTimeout(resolve, waitTime));
            }
          }
        };

        const response = await downloadSegmentWithRetry();

        if (this.utils.getGlobalState().downloadCancelled) {
          logDebug("🚫 Aborting all segment downloads");
          abortController.abort();
          throw new Error("Download cancelled by user");
        }

        return {
          key: `${segmentsKey}_${segmentNumber}`,
          data: await response.arrayBuffer(),
        };
      });

      const batchData = await Promise.all(segmentPromises);

      if (this.utils.getGlobalState().downloadCancelled) {
        logDebug("🚫 Aborting all segment downloads");
        abortController.abort();
        throw new Error("Download cancelled by user");
      }

      await Promise.all(
        batchData.map((item) => this.utils.set(item.key, item.data))
      );

      if (this.utils.getGlobalState().downloadCancelled) {
        logDebug("🚫 Aborting all segment downloads");
        abortController.abort();
        throw new Error("Download cancelled by user");
      }

      completedSegments += batchSegments.length;
      const progressPercent = (completedSegments / segments.length) * 85;
      const currentBatch = Math.ceil(completedSegments / BATCH_SIZE);
      const totalBatches = batches.length;

      progressLock.current = progressPercent;
      this.utils.sendProgressToPopup(
        progressPercent,
        `Downloaded batch ${currentBatch}/${totalBatches} - ${completedSegments}/${segments.length} segments`,
        "",
        this.mainDownloadId
      );

      logDebug(
        `✅ Batch ${currentBatch}/${totalBatches} completed: ${batchSegments.length} segments (${completedSegments}/${segments.length} total)`
      );
    };

    let batchIndex = 0;
    const processNextBatch = async () => {
      while (
        batchIndex < batches.length &&
        !this.utils.getGlobalState().downloadCancelled
      ) {
        const currentBatchIndex = batchIndex++;
        if (currentBatchIndex >= batches.length) break;

        if (this.utils.getGlobalState().downloadCancelled) {
          logDebug("❌ Download cancelled by user");
          logDebug("🚫 Aborting all segment downloads");
          abortController.abort();
          throw new Error("Download cancelled by user");
        }

        logDebug(
          `🔄 Processing batch ${currentBatchIndex + 1}/${batches.length}...`
        );
        await processBatch(batches[currentBatchIndex]);

        if (
          currentBatchIndex < batches.length - 1 &&
          !this.utils.getGlobalState().downloadCancelled
        ) {
          logDebug(`⏳ Waiting ${BATCH_DELAY_MS}ms before next batch...`);
          await new Promise((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
        }
      }
    };

    const concurrentProcessors = Array.from(
      { length: MAX_CONCURRENT_BATCHES },
      () => processNextBatch()
    );
    await Promise.all(concurrentProcessors);

    logDebug(
      `✅ All ${segments.length} segments downloaded and stored in IndexedDB`
    );

    if (this.utils.getGlobalState().downloadCancelled) {
      logDebug("❌ Download cancelled before merging phase");
      throw new Error("Download cancelled by user");
    }

    this.utils.sendProgressToPopup(88, "Merging video segments...", "", this.mainDownloadId);

    // Queue the processing task to run sequentially  
    await this.utils.queueOffscreenProcessing(async () => {
      const response = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        chrome.runtime.onMessage.removeListener(responseListener);
        clearInterval(cancelCheck);
        reject(new Error("Offscreen processing timeout"));
      }, 300000);

      const cancelCheck = setInterval(() => {
        if (this.utils.getGlobalState().downloadCancelled) {
          clearTimeout(timeout);
          clearInterval(cancelCheck);
          chrome.runtime.onMessage.removeListener(responseListener);
          reject(new Error("Download cancelled by user"));
        }
      }, 500);

      const responseListener = (message) => {
        if (
          message.type === "MERGE_SEGMENTS_RESPONSE" &&
          message.requestId === requestId
        ) {
          clearTimeout(timeout);
          clearInterval(cancelCheck);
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
        totalSegments: segments.length,
        sourceUrl: hlsUrl, // Add source URL for format detection
      });
    });

    if (response && response.success) {
      logDebug("✅ Offscreen processing completed");
      const { downloadInitiated, results } = response;

      if (!downloadInitiated) {
        console.error("❌ Download was not initiated by offscreen document");
        throw new Error("Download failed to initiate");
      }

      logDebug("✅ Download initiated by background script");

      this.utils.deleteActiveDownloadId(hlsDownloadId);
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({
        activeDownloads: Math.max(0, globalState.activeDownloads - 1),
      });
      logDebug(
        `📊 HLS download ${hlsDownloadId} completed successfully, active downloads: ${
          globalState.activeDownloads - 1
        }`
      );
      
      // Send final 100% progress update for HLS downloads
      this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", this.mainDownloadId);
      
      // Send completion notification to properly update UI and decrement active downloads
      chrome.runtime.sendMessage({
        type: "DOWNLOAD_COMPLETE_NOTIFICATION",
        fileName: fileName,
      });
      
      this.utils.sendDownloadComplete(
        `HLS video download completed: ${fileName}`
      );
    } else {
      throw new Error("Offscreen processing failed");
    }
    }); // End of queueOffscreenProcessing

    logDebug(`✅ Merged HLS download completed: ${fileName}`);
    return { success: true };
  } catch (error) {
    console.error("❌ HLS segment download failed:", error);

    if (
      error.message === "Download cancelled by user" ||
      error.name === "AbortError"
    ) {
      this.utils.deleteActiveDownloadId(hlsDownloadId);
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({
        activeDownloads: Math.max(0, globalState.activeDownloads - 1),
      });
      logDebug(
        `📊 HLS download ${hlsDownloadId} cancelled, active downloads: ${
          globalState.activeDownloads - 1
        }`
      );
      logDebug(
        "🔄 Keeping downloadCancelled flag true to prevent fallback approaches"
      );
      this.utils.sendDownloadError("Download cancelled by user");
    } else {
      this.utils.sendDownloadError(`HLS download failed: ${error.message}`);
    }

    throw error;
  } finally {
    if (
      this.utils.getGlobalState().activeDownloadIds.has &&
      this.utils.getGlobalState().activeDownloadIds.has(hlsDownloadId)
    ) {
      this.utils.deleteActiveDownloadId(hlsDownloadId);
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({
        activeDownloads: Math.max(0, globalState.activeDownloads - 1),
      });
      logDebug(
        `📊 HLS download ${hlsDownloadId} cleanup in finally, active downloads: ${
          globalState.activeDownloads - 1
        }`
      );
    }
  }
}

