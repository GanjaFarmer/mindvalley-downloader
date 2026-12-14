import { logDebug, logMemory } from './skool-logger.js';

export function extractBestStreamFromMaster(manifestText, baseUrl) {
  logDebug('🎓 Extracting best stream from master playlist...');

  const lines = manifestText.split('\n');
  const streams = [];
  const audioGroups = new Map(); // groupId -> [{ uri, isDefault, name, lang }]

  // First, collect audio groups
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('#EXT-X-MEDIA:') && line.includes('TYPE=AUDIO')) {
      const gid = (line.match(/GROUP-ID="([^"]+)"/) || [])[1];
      const uri = (line.match(/URI="([^"]+)"/) || [])[1];
      const isDefault = /DEFAULT=YES/.test(line);
      const name = (line.match(/NAME="([^"]+)"/) || [])[1] || null;
      const lang = (line.match(/LANGUAGE="([^"]+)"/) || [])[1] || null;
      if (gid && uri) {
        const abs = uri.startsWith('http') ? uri : new URL(uri, baseUrl).toString();
        const list = audioGroups.get(gid) || [];
        list.push({ uri: abs, isDefault, name, lang });
        audioGroups.set(gid, list);
      }
    }
  }

  // Then, collect video streams with their AUDIO group ref
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith('#EXT-X-STREAM-INF:')) {
      logDebug('🔍 Stream info:', line);

      const bandwidthMatch = line.match(/BANDWIDTH=(\d+)/);
      const bandwidth = bandwidthMatch ? parseInt(bandwidthMatch[1]) : 0;

      const resolutionMatch = line.match(/RESOLUTION=(\d+x\d+)/);
      const resolution = resolutionMatch ? resolutionMatch[1] : null;

      const audioGroupId = (line.match(/AUDIO="([^"]+)"/) || [])[1] || null;

      if (i + 1 < lines.length) {
        const urlLine = lines[i + 1].trim();
        if (urlLine && !urlLine.startsWith('#')) {
          const absoluteStreamUrl = urlLine.startsWith('http')
            ? urlLine
            : new URL(urlLine, baseUrl).toString();

          // Resolve default audio URL for this stream's group
          let audioUrl = null;
          if (audioGroupId && audioGroups.has(audioGroupId)) {
            const groupList = audioGroups.get(audioGroupId);
            const preferred = groupList.find(a => a.isDefault) || groupList[0];
            audioUrl = preferred?.uri || null;
          }

          streams.push({
            url: absoluteStreamUrl,
            bandwidth,
            resolution,
            audioGroupId,
            audioUrl,
          });

          logDebug('🔍 Found stream:', { url: absoluteStreamUrl.substring(0, 100) + '...', bandwidth, resolution, audioGroupId, audioUrl: audioUrl ? audioUrl.substring(0, 80) + '...' : null });
        }
      }
    }
  }

  if (streams.length === 0) {
    throw new Error('No streams found in master playlist');
  }

  // Select best stream (highest bandwidth/quality)
  const bestStream = streams.reduce((best, current) =>
    current.bandwidth > best.bandwidth ? current : best
  );

  logDebug('🔍 Selected best stream:', {
    bandwidth: bestStream.bandwidth,
    resolution: bestStream.resolution,
    url: bestStream.url.substring(0, 100) + '...',
    audioGroupId: bestStream.audioGroupId,
    audioUrl: bestStream.audioUrl ? bestStream.audioUrl.substring(0, 100) + '...' : null,
  });

  return { videoUrl: bestStream.url, audioUrl: bestStream.audioUrl, audioGroupId: bestStream.audioGroupId };
}

export function parseM3U8Manifest(manifestText, baseUrl, options = {}) {
  logDebug('🎓 Parsing M3U8 with token-authenticated segments...');
  logDebug('🔍 Full manifest content:');
  logDebug(manifestText);
  logDebug('🔍 Manifest length:', manifestText.length, 'characters');
  logDebug('🔍 Number of lines in manifest:', manifestText.split('\n').length);
  
  // Extract token from manifest URL to apply to segments
  const tokenMatch = baseUrl.match(/[?&]token=([^&]+)/);
  const token = tokenMatch ? tokenMatch[1] : null;
  logDebug('🔍 Extracted token from manifest URL:', token ? 'Present' : 'Missing');
  
  const lines = manifestText.split('\n');
  const segments = [];
  const audioSegments = [];
  let totalDuration = 0;
  let currentDuration = 0;
  const forceAudio = !!options.forceAudio;
  let initSegmentUrl = null;
  
  // Check if this is a master playlist with multiple streams
  const isMasterPlaylist = manifestText.includes('#EXT-X-STREAM-INF');
  logDebug('🔍 Is master playlist (contains multiple streams):', isMasterPlaylist ? 'YES' : 'NO');
  
  if (isMasterPlaylist) {
    logDebug('🔍 Found master playlist - need to fetch individual stream manifest');
    throw new Error('MASTER_PLAYLIST_DETECTED');
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    // Capture init segment for fMP4 streams
    if (line.startsWith('#EXT-X-MAP:')) {
      const uriMatch = line.match(/URI="([^"]+)"/);
      if (uriMatch && uriMatch[1]) {
        const mapUri = uriMatch[1];
        initSegmentUrl = mapUri.startsWith('http') ? mapUri : new URL(mapUri, baseUrl).toString();

        // Ensure init segment inherits the same auth token as media segments
        const initHasAuth =
          initSegmentUrl.includes('token=') ||
          initSegmentUrl.includes('cdn=') ||
          initSegmentUrl.includes('signature=') ||
          initSegmentUrl.includes('expires=');
        if (token && !initHasAuth) {
          const separator = initSegmentUrl.includes('?') ? '&' : '?';
          const videoIdMatch = baseUrl.match(/\/([^\/]+)\.m3u8/);
          const videoId = videoIdMatch ? videoIdMatch[1] : 'unknown';
          const sessionId = Date.now().toString(16) + '-' + Math.random().toString(16).slice(2, 8);
          const cmcd = `cid%3D%22${videoId}%22%2Csid%3D%22${sessionId}%22`;
          initSegmentUrl = `${initSegmentUrl}${separator}token=${token}&CMCD=${cmcd}`;
        }
      }
      continue;
    }
    
    // Extract duration from EXTINF
    if (line.startsWith('#EXTINF:')) {
      const durationMatch = line.match(/#EXTINF:([0-9.]+)/);
      if (durationMatch) {
        currentDuration = parseFloat(durationMatch[1]);
      }
    }
    
    // Process segment URLs
    if (line && !line.startsWith('#')) {
      // Check if original URL already has authentication parameters
      const hasAuth = line.includes('cdn=') || line.includes('signature=') || line.includes('expires=');
      
      // Each segment URL inherits authentication from the manifest URL
      let segmentUrl;
      if (line.startsWith('http')) {
        segmentUrl = line;
      } else {
        segmentUrl = new URL(line, baseUrl).toString();
      }
      
      
      // Only append token if the URL doesn't already have authentication
      if (token && !segmentUrl.includes('token=') && !hasAuth) {
        const separator = segmentUrl.includes('?') ? '&' : '?';
        // Extract video ID from baseUrl for CMCD parameter
        const videoIdMatch = baseUrl.match(/\/([^\/]+)\.m3u8/);
        const videoId = videoIdMatch ? videoIdMatch[1] : 'unknown';
        const sessionId = Date.now().toString(16) + '-' + Math.random().toString(16).slice(2, 8);
        const cmcd = `cid%3D%22${videoId}%22%2Csid%3D%22${sessionId}%22`;
        
        segmentUrl = `${segmentUrl}${separator}token=${token}&CMCD=${cmcd}`;
        logDebug('🔍 Generated segment URL with CMCD:', segmentUrl);
      } else if (hasAuth) {
        }
      
      const segment = {
        url: segmentUrl,
        duration: currentDuration || 10,
      };

      if (forceAudio) {
        audioSegments.push(segment);
      } else {
        segments.push(segment);
      }
      
      totalDuration += currentDuration || 10;
      currentDuration = 0;
    }
  }

  // If we have an init segment URL, prepend it to the appropriate list
  if (initSegmentUrl) {
    const initSeg = { url: initSegmentUrl, duration: 0, isInit: true };
    if (forceAudio) {
      audioSegments.unshift(initSeg);
    } else {
      segments.unshift(initSeg);
    }
  }

  logDebug(`🎓 Parsed ${segments.length} video segments and ${audioSegments.length} audio segments (total duration: ${totalDuration}s)`);

  return { 
    segments, 
    totalDuration,
    audioSegments
  };
}

