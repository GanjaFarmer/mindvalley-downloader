import { logDebug, logMemory } from './skool-logger.js';

export async function downloadSegmentsDirect(m3u8Url, fileName, authContext, tabId, downloadId = null) {
  logDebug('🎓 Attempting background download - background fetch for manifest and segments', {
    fileName,
    tabId,
    hasAuth: !!authContext,
  });
  logMemory('segmentsDirect:start');
  
  // Use provided download ID or get from current context
  const actualDownloadId = downloadId || this.getCurrentDownloadId();
  logDebug(`🎓 Using download ID for direct download: ${actualDownloadId}`);
  
  try {
    // First try background fetch (DNR sets Origin/Referer). Fall back to proxy if blocked
    logDebug('🔍 Fetching M3U8 manifest via background fetch...');
    logDebug('🔍 M3U8 URL for debugging:', m3u8Url);

    let manifestText;
    try {
      manifestText = await this.backgroundFetchText(m3u8Url);
      logDebug('✅ Background manifest fetch ok, first 200 chars:', manifestText.substring(0, 200));
    } catch (bgErr) {
      console.warn('⚠️ Background manifest fetch failed, falling back to proxy:', bgErr?.message || bgErr);
      const manifestResponse = await this.makeProxiedRequest(tabId, m3u8Url);
      logDebug('📥 Proxy manifest response:', {
        success: manifestResponse?.success,
        status: manifestResponse?.status,
        statusText: manifestResponse?.statusText,
        dataType: manifestResponse?.dataType,
        dataBytes: manifestResponse?.data ? (manifestResponse.data.byteLength || manifestResponse.data.length || 0) : 0,
      });
      if (!manifestResponse.success) {
        throw new Error(`Failed to fetch M3U8 manifest via proxy: ${manifestResponse.status || 'Unknown error'} - ${manifestResponse.error || manifestResponse.statusText}`);
      }
      if (manifestResponse.dataType === 'arrayBuffer' && manifestResponse.data) {
        try {
          manifestText = new TextDecoder().decode(new Uint8Array(manifestResponse.data));
        } catch (_) {
          manifestText = '';
        }
      } else {
        manifestText = manifestResponse.data;
      }
      logDebug('🔍 First 200 chars of proxied manifest:', (manifestText || '').substring(0, 200));
      logDebug('🔍 Proxied manifest length:', (manifestText || '').length);
    }
    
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

        // Extract the best stream URL and audio URL from master playlist
        const { videoUrl: bestStreamUrl, audioUrl: bestAudioUrl } = this.extractBestStreamFromMaster(manifestText, m3u8Url);

        // Fetch the individual video stream manifest (try background first)
        logDebug('🔍 Fetching individual stream manifest:', bestStreamUrl.substring(0, 100) + '...');
        let streamManifestText;
        try {
          streamManifestText = await this.backgroundFetchText(bestStreamUrl);
          logDebug('✅ Background stream manifest ok, first 200 chars:', streamManifestText.substring(0, 200));
        } catch (bgErr) {
          console.warn('⚠️ Background stream manifest fetch failed, falling back to proxy:', bgErr?.message || bgErr);
          const streamManifestResponse = await this.makeProxiedRequest(tabId, bestStreamUrl);
          logDebug('📥 Proxy stream manifest response:', {
            success: streamManifestResponse?.success,
            status: streamManifestResponse?.status,
            statusText: streamManifestResponse?.statusText,
            dataType: streamManifestResponse?.dataType,
            dataBytes: streamManifestResponse?.data ? (streamManifestResponse.data.byteLength || streamManifestResponse.data.length || 0) : 0,
          });
          if (!streamManifestResponse.success) {
            throw new Error(`Failed to fetch stream manifest: ${streamManifestResponse.status || 'Unknown error'} - ${streamManifestResponse.error}`);
          }
          if (streamManifestResponse.dataType === 'arrayBuffer' && streamManifestResponse.data) {
            try {
              streamManifestText = new TextDecoder().decode(new Uint8Array(streamManifestResponse.data));
            } catch (_) {
              streamManifestText = '';
            }
          } else {
            streamManifestText = streamManifestResponse.data;
          }
        }

        // Decode base64 if needed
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

        // If there is a separate audio URL, fetch and parse it
        if (bestAudioUrl) {
          try {
            logDebug('🔍 Fetching audio manifest:', bestAudioUrl.substring(0, 100) + '...');
            let audioManifestText = await this.backgroundFetchText(bestAudioUrl);
            logDebug('✅ Background audio manifest ok, first 200 chars:', audioManifestText.substring(0, 200));
            if (!audioManifestText.startsWith('#EXTM3U')) {
              try { audioManifestText = atob(audioManifestText); } catch { /* ignore */ }
            }
            const audioParse = this.parseM3U8Manifest(audioManifestText, bestAudioUrl, { forceAudio: true });
            audioSegments = audioParse.audioSegments;
          } catch (bgAudErr) {
            console.warn('⚠️ Background audio manifest fetch failed, falling back to proxy:', bgAudErr?.message || bgAudErr);
            const audioResp = await this.makeProxiedRequest(tabId, bestAudioUrl);
            if (audioResp?.success) {
              let audioManifestText;
              if (audioResp.dataType === 'arrayBuffer' && audioResp.data) {
                try { audioManifestText = new TextDecoder().decode(new Uint8Array(audioResp.data)); } catch { audioManifestText = ''; }
              } else { audioManifestText = audioResp.data; }
              if (!audioManifestText.startsWith('#EXTM3U')) {
                try { audioManifestText = atob(audioManifestText); } catch { /* ignore */ }
              }
              const audioParse = this.parseM3U8Manifest(audioManifestText, bestAudioUrl, { forceAudio: true });
              audioSegments = audioParse.audioSegments;
            } else {
              console.warn('⚠️ Could not fetch audio manifest via proxy');
            }
          }
        }

        // Attach processing hints for offscreen (fMP4 if EXT-X-MAP present)
        const processingOptions = {
          manifestContent: streamManifestText,
          streamFormat: /#EXT-X-MAP:/.test(streamManifestText) ? 'fmp4' : 'ts',
          sourceUrl: bestStreamUrl,
        };

        // Replace the default flow by jumping directly to background segment download with options
        await this.downloadAllSegmentsInBackground(actualDownloadId, segments, audioSegments, fileName, totalDuration, processingOptions);
        return; // Early return: we've handled the full flow
      } else {
        throw error;
      }
    }
    
    const totalSegments = segments.length + audioSegments.length;
    
    logDebug(`🎓 Found ${segments.length} video segments and ${audioSegments.length} audio segments via direct method`);
    
    if (totalSegments === 0) {
      console.warn('⚠️ No segments parsed from manifest. Attempting content-script fallback download...');
      await this.triggerContentScriptFallback(tabId, m3u8Url, fileName);
      return; // Fallback will manage progress and completion
    }
    
    // Try background segments first; fall back to proxy if 403/CORS issues
    try {
      // Default processing options based on the manifest we just parsed
      const processingOptions = {
        manifestContent: manifestText,
        streamFormat: /#EXT-X-MAP:/.test(manifestText) ? 'fmp4' : 'ts',
        sourceUrl: m3u8Url,
      };
      await this.downloadAllSegmentsInBackground(actualDownloadId, segments, audioSegments, fileName, totalDuration, processingOptions);
      logDebug('✅ Background segment download completed successfully');
    } catch (segErr) {
      console.warn('⚠️ Background segment download failed, falling back to proxy:', segErr?.message || segErr);
      await this.downloadAllSegmentsViaProxy(actualDownloadId, segments, audioSegments, fileName, totalDuration, tabId, {
        manifestContent: manifestText,
        streamFormat: /#EXT-X-MAP:/.test(manifestText) ? 'fmp4' : 'ts',
        sourceUrl: m3u8Url,
      });
      logDebug('✅ Proxy segment download completed successfully');
    }
    
  } catch (error) {
    console.error('❌ Direct segment download failed:', error);
    throw error;
  }
}

export async function triggerContentScriptFallback(tabId, m3u8Url, fileName) {
  try {
    logDebug('🛟 Fallback: Starting content-script managed HLS download');
    const response = await chrome.tabs.sendMessage(tabId, {
      action: 'startHlsContentDownload',
      m3u8Url,
      fileName,
    });
    if (!response || !response.success) {
      throw new Error(response?.error || 'Content-script fallback failed to start');
    }
    logDebug('🔎 Manifest fetched', { length: (manifestText||'').length });
    logDebug('✅ Fallback started successfully');
  } catch (e) {
    console.error('❌ Fallback content-script download failed to initialize:', e);
    throw e;
  }
}

export async function downloadSegmentWithRetry(segment, tabId, downloadId, attempt = 0) {
  const MAX_RETRIES = 3;
  const RETRY_DELAYS = [1000, 2000, 4000]; // 1s, 2s, 4s
  const segmentStartTime = Date.now();
  
  try {
    // Check if download was cancelled before starting/retrying
    const globalState = this.utils.getGlobalState();
    if (globalState.downloadCancelled) {
      throw new Error("Download cancelled by user");
    }
    
    // Use content script proxy for authenticated request
    const response = await this.makeProxiedRequest(tabId, segment.url);
    
    if (!response.success) {
      throw new Error(`Segment ${segment.index} failed via proxy: ${response.status || 'Unknown'} - ${response.error || response.statusText}`);
    }
    
    // Prefer direct ArrayBuffer from content script; fall back to base64 decoding
    let arrayBuffer;
    if (response.dataType === 'arrayBuffer' && response.data) {
      arrayBuffer = response.data;
    } else if (typeof response.data === 'string') {
      // Base64 -> ArrayBuffer (more efficient conversion than manual loop)
      const bstr = atob(response.data);
      const len = bstr.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = bstr.charCodeAt(i);
      arrayBuffer = bytes.buffer;
    } else {
      throw new Error('Invalid proxy response format');
    }
    
    // Store enriched segment metadata so offscreen can mux fMP4 A/V correctly (init-first, mime types, etc.)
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
    
    // Only log every 10th segment to reduce noise
    if (segment.index % 10 === 0 || attempt > 0) {
      const speedKbps = (arrayBuffer.byteLength / 1024) / (segmentDuration / 1000);
      logDebug(`✅ ${segment.type} segment ${segment.index} downloaded (${arrayBuffer.byteLength} bytes, ${speedKbps.toFixed(1)} KB/s)${attempt > 0 ? ` after ${attempt} retries` : ''}`);
    }
    
    return { success: true, size: arrayBuffer.byteLength, duration: segmentDuration };
    
  } catch (error) {
    if (attempt < MAX_RETRIES) {
      logDebug(`🔄 Retrying segment ${segment.index}, attempt ${attempt + 1}/${MAX_RETRIES + 1} (${error.message})`);
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS[attempt]));
      return this.downloadSegmentWithRetry(segment, tabId, downloadId, attempt + 1);
    }
    
    console.error(`❌ Segment ${segment.index} failed after ${MAX_RETRIES} retries:`, error.message);
    throw error;
  }
}

