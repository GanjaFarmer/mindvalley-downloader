import { logDebug, logMemory } from './skool-logger.js';

export async function downloadAllSegmentsViaProxy(downloadId, segments, audioSegments, fileName, totalDuration, tabId, processingOptions = {}) {
  const totalSegments = segments.length + audioSegments.length;

  // Combine all segments for processing - video segments first, then audio segments
  const allSegments = [
    ...segments.map((seg, idx) => ({ ...seg, index: idx, type: 'video', originalIndex: idx })),
    ...audioSegments.map((seg, idx) => ({ ...seg, index: segments.length + idx, type: 'audio', originalIndex: idx }))
  ];

  logDebug(`🎓 Starting proxy download of ${totalSegments} segments with concurrency control`);

  // Concurrency-limited worker pool (avoid flooding content script and message channel)
  const MAX_CONCURRENCY = 12;
  let completedSegments = 0;
  let cursor = 0;
  const startTime = Date.now();

  const worker = async () => {
    while (true) {
      const i = cursor++;
      if (i >= allSegments.length) return;
      const seg = allSegments[i];
      try {
        await this.downloadSegmentWithRetry(seg, tabId, downloadId);
        completedSegments++;
      } catch (e) {
        throw e;
      }

      const globalState = this.utils.getGlobalState();
      if (globalState.downloadCancelled) {
        throw new Error('Download cancelled by user');
      }

      if (completedSegments % 20 === 0 || completedSegments === totalSegments) {
        const progress = (completedSegments / totalSegments) * 80; // 0-80% for downloading
        const avgSpeedKbps = completedSegments > 0 ?
          (completedSegments * 50) / ((Date.now() - startTime) / 1000) : 0; // Rough estimate
        this.utils.sendProgressToPopup(
          Math.min(progress, 80),
          `Downloaded ${completedSegments}/${totalSegments} segments`,
          `${avgSpeedKbps.toFixed(1)} KB/s avg`,
          downloadId
        );
      }
    }
  };

  const pool = new Array(Math.min(MAX_CONCURRENCY, allSegments.length)).fill(0).map(() => worker());
  await Promise.all(pool);

  logDebug(`✅ All ${totalSegments} segments downloaded successfully via proxy method`);

  // Process segments in offscreen
  this.utils.sendProgressToPopup(85, "Processing segments...", "", downloadId);
  await this.processSegmentsInOffscreen(
    downloadId,
    fileName,
    totalSegments,
    totalDuration,
    segments.length,
    audioSegments.length,
    processingOptions
  );
}

// Background fetch helpers (rely on DNR Origin/Referer)
export async function backgroundFetchText(url) {
  const resp = await fetch(url, {
    method: 'GET',
    credentials: 'omit',
    mode: 'cors',
    cache: 'no-cache'
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  return await resp.text();
}

export async function backgroundFetchArrayBuffer(url) {
  const resp = await fetch(url, {
    method: 'GET',
    credentials: 'omit',
    mode: 'cors',
    cache: 'no-cache'
  });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}`);
  }
  return await resp.arrayBuffer();
}

export async function downloadSegmentWithRetryBackground(segment, downloadId, attempt = 0) {
  const MAX_RETRIES = 3;
  const RETRY_DELAYS = [1000, 2000, 4000];
  const segmentStartTime = Date.now();

  try {
    const globalState = this.utils.getGlobalState();
    if (globalState.downloadCancelled) {
      throw new Error('Download cancelled by user');
    }

    const arrayBuffer = await this.backgroundFetchArrayBuffer(segment.url);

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
    const isInitSegment = Boolean(segment.isInit || (segment.url && /(?:^|[/?#])init(?:[./?#]|$)/i.test(segment.url))) || (detectedContainer === 'mp4' ? (hasFtyp || hasMoov) : (detectedContainer === 'webm' ? true : false));
    const mimeType = `${segment.type}/${detectedContainer === 'webm' ? 'webm' : 'mp4'}`;

    const segmentKey = `skool_segment_${downloadId}_${segment.index}`;
    await this.utils.set(segmentKey, {
      data: arrayBuffer,
      segmentType: segment.type,
      segmentIndex: segment.originalIndex ?? segment.index,
      globalIndex: segment.index,
      isInitSegment,
      mimeType,
    });

    const segmentDuration = Date.now() - segmentStartTime;
    if (segment.index % 10 === 0 || attempt > 0) {
      const speedKbps = (arrayBuffer.byteLength / 1024) / (segmentDuration / 1000);
      logDebug(`✅ (BG) ${segment.type} seg ${segment.index} (${arrayBuffer.byteLength} bytes, ${speedKbps.toFixed(1)} KB/s)${attempt>0?` after ${attempt} retries`:''}`);
    }

    return { success: true, size: arrayBuffer.byteLength, duration: segmentDuration };
  } catch (error) {
    if (attempt < MAX_RETRIES) {
      logDebug(`🔄 (BG) Retrying segment ${segment.index}, attempt ${attempt + 1}/${MAX_RETRIES + 1} (${error.message})`);
      await new Promise(r => setTimeout(r, RETRY_DELAYS[attempt]));
      return this.downloadSegmentWithRetryBackground(segment, downloadId, attempt + 1);
    }
    throw error;
  }
}

export async function downloadAllSegmentsInBackground(downloadId, segments, audioSegments, fileName, totalDuration, processingOptions = {}) {
  const totalSegments = segments.length + audioSegments.length;
  const allSegments = [
    ...segments.map((seg, idx) => ({ ...seg, index: idx, type: 'video', originalIndex: idx })),
    ...audioSegments.map((seg, idx) => ({ ...seg, index: segments.length + idx, type: 'audio', originalIndex: idx }))
  ];

  logDebug(`🎓 (BG) Starting background download of ${totalSegments} segments`);

  const MAX_CONCURRENCY = 12;
  let completedSegments = 0;
  let cursor = 0;
  const startTime = Date.now();

  const worker = async () => {
    while (true) {
      const i = cursor++;
      if (i >= allSegments.length) return;
      const seg = allSegments[i];
      try {
        await this.downloadSegmentWithRetryBackground(seg, downloadId);
        completedSegments++;
      } catch (e) {
        throw e;
      }

      const globalState = this.utils.getGlobalState();
      if (globalState.downloadCancelled) {
        throw new Error('Download cancelled by user');
      }

      if (completedSegments % 20 === 0 || completedSegments === totalSegments) {
        const progress = (completedSegments / totalSegments) * 80;
        const avgSpeedKbps = completedSegments > 0 ? (completedSegments * 50) / ((Date.now() - startTime) / 1000) : 0;
        this.utils.sendProgressToPopup(
          Math.min(progress, 80),
          `Downloaded ${completedSegments}/${totalSegments} segments`,
          `${avgSpeedKbps.toFixed(1)} KB/s avg`,
          downloadId
        );
      }
    }
  };

  const pool = new Array(Math.min(MAX_CONCURRENCY, allSegments.length)).fill(0).map(() => worker());
  await Promise.all(pool);

  logDebug(`✅ (BG) All ${totalSegments} segments downloaded successfully`);
  this.utils.sendProgressToPopup(85, 'Processing segments...', '', downloadId);
  await this.processSegmentsInOffscreen(
    downloadId,
    fileName,
    totalSegments,
    totalDuration,
    segments.length,
    audioSegments.length,
    processingOptions
  );
}


export async function downloadSegmentsViaProxy(m3u8Url, fileName, tabId, downloadId = null) {
  // Use provided download ID or get from current context
  const actualDownloadId = downloadId || this.getCurrentDownloadId();
  logDebug(`🎓 Using download ID for proxy download: ${actualDownloadId}`);
  
  try {
    // Fetch M3U8 manifest via content script proxy for proper authentication
    logDebug('🎓 Fetching M3U8 manifest via content script proxy...');
    logDebug('🔍 M3U8 URL for debugging:', m3u8Url);
    logDebug('🔍 URL includes token:', m3u8Url.includes('token='));
    
    this.utils.sendProgressToPopup(0, "Fetching video manifest via proxy...", "", actualDownloadId);
    
    logDebug('🔗 Using content script proxy for authenticated request');
    
    const manifestResponse = await this.makeProxiedRequest(tabId, m3u8Url);
    
    if (!manifestResponse.success) {
      throw new Error(`Failed to fetch M3U8 manifest via proxy: ${manifestResponse.status || 'Unknown error'} - ${manifestResponse.error || manifestResponse.statusText}`);
    }
    
    let manifestText;
    if (manifestResponse.dataType === 'arrayBuffer' && manifestResponse.data) {
      try {
        manifestText = new TextDecoder().decode(new Uint8Array(manifestResponse.data));
      } catch (_) {
        manifestText = '';
      }
    } else {
      manifestText = manifestResponse.data;
    }
    logDebug('🎓 Manifest fetched successfully, parsing segments...');
    logDebug('🔍 First 200 chars of manifest:', manifestText.substring(0, 200));
    
    // Check if manifest is base64 encoded and decode if needed
    if (!manifestText.startsWith('#EXTM3U')) {
      try {
        manifestText = atob(manifestText);
        logDebug('🔍 Decoded base64 manifest, first 200 chars:', manifestText.substring(0, 200));
      } catch (e) {
        console.warn('⚠️ Failed to decode manifest as base64, using as-is');
      }
    }
    
    // Parse manifest and get segments
    let segments, totalDuration, audioSegments;
    
    try {
      const result = this.parseM3U8Manifest(manifestText, m3u8Url);
      segments = result.segments;
      totalDuration = result.totalDuration;
      audioSegments = result.audioSegments;
    } catch (error) {
      if (error.message === 'MASTER_PLAYLIST_DETECTED') {
        logDebug('🎓 Master playlist detected, fetching best stream manifest...');

        // Extract the best stream URL and audio URL
        const { videoUrl: bestStreamUrl, audioUrl: bestAudioUrl } = this.extractBestStreamFromMaster(manifestText, m3u8Url);
        logDebug('🎯 Best stream selection', { bestStreamUrl: String(bestStreamUrl||'').slice(0,120), bestAudioUrl: String(bestAudioUrl||'').slice(0,120) });

        // Fetch the individual video stream manifest
        logDebug('🔍 Fetching individual stream manifest:', bestStreamUrl.substring(0, 100) + '...');
        const streamManifestResponse = await this.makeProxiedRequest(tabId, bestStreamUrl);

        if (!streamManifestResponse.success) {
          throw new Error(`Failed to fetch stream manifest: ${streamManifestResponse.status || 'Unknown error'} - ${streamManifestResponse.error}`);
        }
        logDebug('🔎 Stream manifest fetched', { length: (streamManifestText||'').length });

        let streamManifestText;
        if (streamManifestResponse.dataType === 'arrayBuffer' && streamManifestResponse.data) {
          try {
            streamManifestText = new TextDecoder().decode(new Uint8Array(streamManifestResponse.data));
          } catch (_) {
            streamManifestText = '';
          }
        } else {
          streamManifestText = streamManifestResponse.data;
        }

        if (!streamManifestText.startsWith('#EXTM3U')) {
          try {
            streamManifestText = atob(streamManifestText);
            logDebug('🔍 Decoded base64 stream manifest, first 200 chars:', streamManifestText.substring(0, 200));
          } catch (e) {
            console.warn('⚠️ Failed to decode stream manifest as base64, using as-is');
          }
        }

        // Parse video manifest
        const videoParse = this.parseM3U8Manifest(streamManifestText, bestStreamUrl);
        segments = videoParse.segments;
        totalDuration = videoParse.totalDuration;
        audioSegments = [];

        // Fetch and parse audio manifest if present
        if (bestAudioUrl) {
          const audioResp = await this.makeProxiedRequest(tabId, bestAudioUrl);
          if (!audioResp.success) {
            console.warn('⚠️ Failed to fetch audio manifest via proxy:', audioResp?.error || audioResp?.statusText);
          } else {
            let audioManifestText;
            if (audioResp.dataType === 'arrayBuffer' && audioResp.data) {
              try { audioManifestText = new TextDecoder().decode(new Uint8Array(audioResp.data)); } catch { audioManifestText = ''; }
            } else { audioManifestText = audioResp.data; }
            if (!audioManifestText.startsWith('#EXTM3U')) {
              try { audioManifestText = atob(audioManifestText); } catch { /* ignore */ }
            }
            const audioParse = this.parseM3U8Manifest(audioManifestText, bestAudioUrl, { forceAudio: true });
            audioSegments = audioParse.audioSegments;
          }
        }

        // Processing hints for the offscreen worker
        const processingOptions = {
          manifestContent: streamManifestText,
          streamFormat: /#EXT-X-MAP:/.test(streamManifestText) ? 'fmp4' : 'ts',
          sourceUrl: bestStreamUrl,
        };

        // Start download including audio if present
        await this.downloadAllSegmentsViaProxy(actualDownloadId, segments, audioSegments, fileName, totalDuration, tabId, processingOptions);
        return; // handled
      } else {
        throw error;
      }
    }
    
    const totalSegments = segments.length + audioSegments.length;
    
    logDebug(`🎓 Found ${segments.length} video segments and ${audioSegments.length} audio segments`);
    
    if (totalSegments === 0) {
      throw new Error('No segments found in manifest');
    }
    
    this.utils.sendProgressToPopup(0, `Found ${totalSegments} segments, starting download...`, "", actualDownloadId);
    
    // Download all segments with concurrency control via proxy
    await this.downloadAllSegmentsViaProxy(actualDownloadId, segments, audioSegments, fileName, totalDuration, tabId, {
      manifestContent: manifestText,
      streamFormat: /#EXT-X-MAP:/.test(manifestText) ? 'fmp4' : 'ts',
      sourceUrl: m3u8Url,
    });
    
  } catch (error) {
    console.error('❌ Background segment download failed:', error);
    throw error;
  }
}

export async function makeProxiedRequest(tabId, url, options = {}) {
  try {
    const response = await chrome.tabs.sendMessage(tabId, {
      action: "proxyAuthenticatedRequest",
      url: url,
      options: options
    });
    
    return response;
  } catch (error) {
    console.error('🔗 Proxied request error:', error);
    return {
      success: false,
      error: error.message
    };
  }
}


