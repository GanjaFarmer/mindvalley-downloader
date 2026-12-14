export async function hlsStreamContainsAudio({ hlsUrl, parseM3U8, logDebug, abortSignal } = {}) {
  try {
    if (!hlsUrl || typeof parseM3U8 !== 'function') return false;

    const response = await fetch(hlsUrl, abortSignal ? { signal: abortSignal } : undefined);
    if (!response.ok) return false;

    const manifestContent = await response.text();
    const manifest = parseM3U8(manifestContent);

    if (!manifest.isMasterPlaylist) return false;
    if (manifestContent.includes('TYPE=AUDIO')) return false;

    for (const variant of manifest.variants || []) {
      if (variant.codecs && variant.codecs.includes('mp4a')) return true;
    }

    if (manifest.variants && manifest.variants.length > 0) {
      const variantUrl = new URL(manifest.variants[0].uri, hlsUrl).toString();
      const variantResponse = await fetch(variantUrl, abortSignal ? { signal: abortSignal } : undefined);
      if (!variantResponse.ok) return false;
      const variantContent = await variantResponse.text();
      const hasAudioIndicators =
        variantContent.includes('st=audio') || variantContent.includes('audio');
      return !hasAudioIndicators;
    }

    return false;
  } catch (error) {
    logDebug?.('⚠️ Failed to detect audio in HLS stream:', error?.message || error);
    return false;
  }
}

export async function downloadHlsSeparateAvSegments({
  segments,
  fileName,
  videoCount,
  audioCount,
  utils,
  mainDownloadId,
  logDebug,
  videoInfo = null,
  hlsUrl = null,
} = {}) {
  if (!utils || !segments || !segments.length) {
    throw new Error('Missing segments for separate A/V download');
  }

  logDebug?.(
    `🔽 Downloading ${segments.length} HLS segments (${videoCount} video, ${audioCount} audio)`
  );

  const globalState = utils.getGlobalState();
  utils.setGlobalState({
    activeDownloads: globalState.activeDownloads + 1,
  });
  logDebug?.(`📊 Active downloads: ${globalState.activeDownloads + 1}`);

  const hlsDownloadId = `hls_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  utils.addActiveDownloadId(hlsDownloadId);
  logDebug?.(`📦 HLS download ID: ${hlsDownloadId}`);

  try {
    logDebug?.('📦 HLS video with separate A/V detected - downloading segments directly to offscreen processor');

    utils.sendProgressToPopup(
      0,
      `Starting to download ${segments.length} video+audio segments...`,
      '',
      mainDownloadId
    );

    utils.sendProgressToPopup(0, 'Preparing processing engine...', '', mainDownloadId);
    await utils.safeCreateOffscreenDocument();

    const BATCH_SIZE = 10;
    const MAX_CONCURRENT_BATCHES = 1;
    const BATCH_DELAY_MS = 1;

    const requestId = utils.uuidv4();
    const segmentsKey = `segments_${requestId}`;
    const abortController = new AbortController();

    utils.sendProgressToPopup(0, 'Starting segment downloads...', '', mainDownloadId);

    const batches = [];
    for (let i = 0; i < segments.length; i += BATCH_SIZE) {
      batches.push({
        startIndex: i,
        segments: segments.slice(i, i + BATCH_SIZE),
      });
    }

    logDebug?.(
      `📦 Processing ${batches.length} batches of ~${BATCH_SIZE} segments each with ${MAX_CONCURRENT_BATCHES} concurrent batches (${BATCH_DELAY_MS}ms delay between batches)`
    );

    let completedSegments = 0;
    const progressLock = { current: 0 };

    const processBatch = async (batch) => {
      if (utils.getGlobalState().downloadCancelled) {
        logDebug?.('🚫 Aborting all segment downloads');
        abortController.abort();
        throw new Error('Download cancelled by user');
      }

      const { startIndex, segments: batchSegments } = batch;

      const segmentPromises = batchSegments.map(async (segment, index) => {
        if (utils.getGlobalState().downloadCancelled) {
          logDebug?.('🚫 Aborting all segment downloads');
          abortController.abort();
          throw new Error('Download cancelled by user');
        }

        const segmentNumber = startIndex + index;
        const segmentType = segment?.type === 'audio' || segment?.segmentType === 'audio' ? 'audio' : 'video';
        const mimeType = segment?.mimeType || (segmentType === 'audio' ? 'audio/mp4' : 'video/mp4');
        const isInitSegment = !!(segment?.isInitializationSegment || segment?.isInitSegment || segment?.isInit);

        const downloadSegmentWithRetry = async () => {
          const maxRetries = 5;
          const baseRetryDelay = 1000;
          const startTime = Date.now();
          const maxDuration = 60000;

          for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
            if (Date.now() - startTime > maxDuration) {
              throw new Error(`Segment ${segmentNumber + 1} download timed out after 60 seconds`);
            }

            if (utils.getGlobalState().downloadCancelled) {
              logDebug?.('🚫 Aborting all segment downloads');
              abortController.abort();
              throw new Error('Download cancelled by user');
            }

            try {
              if (typeof segment?.uri === 'string' && segment.uri.startsWith('data:')) {
                const [, meta, payload] = segment.uri.match(/^data:([^,]*),(.*)$/) || [];
                const isBase64 = /;base64/i.test(meta || '');
                let buffer;
                if (isBase64) {
                  const binary = atob(payload || '');
                  const len = binary.length;
                  const arr = new Uint8Array(len);
                  for (let i = 0; i < len; i += 1) arr[i] = binary.charCodeAt(i);
                  buffer = arr.buffer;
                } else {
                  const text = decodeURIComponent(payload || '');
                  buffer = new TextEncoder().encode(text).buffer;
                }
                return { data: buffer };
              }

              const response = await fetch(segment.uri, { signal: abortController.signal });

              if (utils.getGlobalState().downloadCancelled) {
                logDebug?.('🚫 Aborting all segment downloads');
                abortController.abort();
                throw new Error('Download cancelled by user');
              }

              if (!response.ok) {
                throw new Error(`HTTP ${response.status}`);
              }

              return { response };
            } catch (error) {
              logDebug?.(
                `⚠️ Segment ${segmentNumber + 1} (A/V) download attempt ${attempt}/${maxRetries} failed:`,
                error.message || error
              );

              if (
                utils.getGlobalState().downloadCancelled ||
                error.message === 'Download cancelled by user' ||
                (error.name === 'AbortError' && abortController.signal.aborted)
              ) {
                logDebug?.('🚫 User cancelled download - not retrying');
                throw error;
              }

              if (Date.now() - startTime > maxDuration) {
                throw new Error(`Segment ${segmentNumber + 1} download timed out after 60 seconds`);
              }

              if (attempt === maxRetries) {
                throw new Error(
                  `Segment ${segmentNumber + 1} download failed after ${maxRetries} attempts: ${error.message}`
                );
              }

              let waitTime = baseRetryDelay * Math.pow(2, attempt - 1);

              if (
                error.message.includes('429') ||
                error.message.includes('Too Many Requests')
              ) {
                waitTime = Math.min(15000, waitTime);
                logDebug?.(`⏱️ Rate limit detected, waiting ${waitTime}ms before retry...`);
              } else if (
                error.name === 'AbortError' ||
                error.message.includes('network') ||
                error.message.includes('timeout') ||
                error.message.includes('connection')
              ) {
                const jitter = Math.random() * 0.3;
                waitTime = Math.min(10000, waitTime * (1 + jitter));
                logDebug?.(`🔄 Network error detected, waiting ${Math.round(waitTime)}ms before retry...`);
              } else {
                waitTime = Math.min(8000, waitTime);
                logDebug?.(`⏳ Retrying in ${waitTime}ms...`);
              }

              await new Promise((resolve) => setTimeout(resolve, waitTime));
            }
          }
          throw new Error(`Segment ${segmentNumber + 1} download failed`);
        };

        const { response, data } = await downloadSegmentWithRetry();

        if (utils.getGlobalState().downloadCancelled) {
          logDebug?.('🚫 Aborting all segment downloads');
          abortController.abort();
          throw new Error('Download cancelled by user');
        }

        const buffer = data || (response ? await response.arrayBuffer() : null);
        if (!buffer) {
          throw new Error(`Segment ${segmentNumber + 1} download returned no data`);
        }

        return {
          key: `${segmentsKey}_${segmentNumber}`,
          payload: {
            data: buffer,
            segmentType,
            segmentIndex: segmentNumber,
            mimeType,
            isInitSegment,
            isInit: isInitSegment,
          },
        };
      });

      const batchData = await Promise.all(segmentPromises);

      if (utils.getGlobalState().downloadCancelled) {
        logDebug?.('🚫 Aborting all segment downloads');
        abortController.abort();
        throw new Error('Download cancelled by user');
      }

      await Promise.all(batchData.map((entry) => utils.set(entry.key, entry.payload)));

      if (utils.getGlobalState().downloadCancelled) {
        logDebug?.('🚫 Aborting all segment downloads');
        abortController.abort();
        throw new Error('Download cancelled by user');
      }

      completedSegments += batchSegments.length;
      const progressPercent = (completedSegments / segments.length) * 85;
      const currentBatch = Math.ceil(completedSegments / BATCH_SIZE);
      const totalBatches = batches.length;

      progressLock.current = progressPercent;
      utils.sendProgressToPopup(
        progressPercent,
        `Downloaded batch ${currentBatch}/${totalBatches} - ${completedSegments}/${segments.length} segments (video+audio)`,
        '',
        mainDownloadId
      );

      logDebug?.(
        `✅ Batch ${currentBatch}/${totalBatches} completed: ${batchSegments.length} segments (${completedSegments}/${segments.length} total)`
      );
    };

    let batchIndex = 0;
    const processNextBatch = async () => {
      while (batchIndex < batches.length && !utils.getGlobalState().downloadCancelled) {
        const currentBatchIndex = batchIndex++;
        if (currentBatchIndex >= batches.length) break;

        if (utils.getGlobalState().downloadCancelled) {
          logDebug?.('❌ Download cancelled by user');
          logDebug?.('🚫 Aborting all segment downloads');
          abortController.abort();
          throw new Error('Download cancelled by user');
        }

        logDebug?.(`🔄 Processing batch ${currentBatchIndex + 1}/${batches.length}...`);
        await processBatch(batches[currentBatchIndex]);

        if (
          currentBatchIndex < batches.length - 1 &&
          !utils.getGlobalState().downloadCancelled
        ) {
          logDebug?.(`⏳ Waiting ${BATCH_DELAY_MS}ms before next batch...`);
          await new Promise((resolve) => setTimeout(resolve, BATCH_DELAY_MS));
        }
      }
    };

    const concurrentProcessors = Array.from(
      { length: MAX_CONCURRENT_BATCHES },
      () => processNextBatch()
    );
    await Promise.all(concurrentProcessors);

    logDebug?.(`✅ All ${segments.length} segments downloaded and stored in IndexedDB`);

    if (utils.getGlobalState().downloadCancelled) {
      logDebug?.('❌ Download cancelled before merging phase');
      throw new Error('Download cancelled by user');
    }

    utils.sendProgressToPopup(88, 'Merging video and audio segments...', '', mainDownloadId);

    const response = await utils.queueOffscreenProcessing(async () => {
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          chrome.runtime.onMessage.removeListener(responseListener);
          clearInterval(cancelCheck);
          reject(new Error('Offscreen processing timeout'));
        }, 300000);

        const cancelCheck = setInterval(() => {
          if (utils.getGlobalState().downloadCancelled) {
            clearTimeout(timeout);
            clearInterval(cancelCheck);
            chrome.runtime.onMessage.removeListener(responseListener);
            reject(new Error('Download cancelled by user'));
          }
        }, 500);

        const responseListener = (message) => {
          if (
            (message.type === 'MERGE_SEGMENTS_RESPONSE' || message.type === 'MERGE_SEPARATE_AV_RESPONSE') &&
            message.requestId === requestId
          ) {
            clearTimeout(timeout);
            clearInterval(cancelCheck);
            chrome.runtime.onMessage.removeListener(responseListener);
            if (message.success) {
              resolve(message);
            } else {
              reject(new Error(message.error?.message || 'Offscreen processing failed'));
            }
          }
        };

        chrome.runtime.onMessage.addListener(responseListener);

        const mergeMessage = {
          type: 'MERGE_SEPARATE_AV_FASTSTREAM',
          requestId,
          segmentsKey,
          fileName,
          totalSegments: segments.length,
          videoCount,
          audioCount,
          totalDuration: videoInfo?.duration,
          videoInfo,
          sourceUrl: hlsUrl,
        };

        logDebug?.('🔍 DEBUG: Sending merge message to offscreen:', mergeMessage);

        try {
          chrome.runtime.sendMessage(mergeMessage).catch(() => {});
        } catch (_) {}
      });
    });

    if (response && response.success) {
      logDebug?.('✅ Offscreen processing completed');
      const { downloadInitiated } = response;

      if (!downloadInitiated) {
        throw new Error('Download failed to initiate');
      }

      utils.deleteActiveDownloadId(hlsDownloadId);
      const current = utils.getGlobalState();
      utils.setGlobalState({
        activeDownloads: Math.max(0, current.activeDownloads - 1),
      });

      utils.sendProgressToPopup(100, 'Download complete! Check your downloads folder.', '', mainDownloadId);
      chrome.runtime.sendMessage({
        type: 'DOWNLOAD_COMPLETE_NOTIFICATION',
        fileName,
      });
      utils.sendDownloadComplete(`HLS video download completed: ${fileName}`);
    } else {
      throw new Error('Offscreen processing failed');
    }
  } catch (error) {
    if (
      error.message === 'Download cancelled by user' ||
      error.name === 'AbortError'
    ) {
      utils.deleteActiveDownloadId(hlsDownloadId);
      const current = utils.getGlobalState();
      utils.setGlobalState({
        activeDownloads: Math.max(0, current.activeDownloads - 1),
      });
      logDebug?.(
        `📊 HLS download ${hlsDownloadId} cancelled, active downloads: ${current.activeDownloads - 1}`
      );
      logDebug?.('🔄 Keeping downloadCancelled flag true to prevent fallback approaches');
      utils.sendDownloadError('Download cancelled by user');
    } else {
      utils.sendDownloadError(`HLS download failed: ${error.message}`);
    }

    throw error;
  } finally {
    if (
      utils.getGlobalState().activeDownloadIds.has &&
      utils.getGlobalState().activeDownloadIds.has(hlsDownloadId)
    ) {
      utils.deleteActiveDownloadId(hlsDownloadId);
      const current = utils.getGlobalState();
      utils.setGlobalState({
        activeDownloads: Math.max(0, current.activeDownloads - 1),
      });
      logDebug?.(
        `📊 HLS download ${hlsDownloadId} cleanup in finally, active downloads: ${current.activeDownloads - 1}`
      );
    }
  }
}
