import { logDebug } from '../../log.js';
import {
  extractCodecInfo,
  inferSegmentMimeType,
  parseAttributeList,
  selectBestVariant,
  selectPreferredAudioTrack,
} from './loom-hls-utils.js';

export function parseLoomM3U8(content) {
  logDebug('🔍 Parsing M3U8 content:', content.substring(0, 200) + '...');

  const lines = content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line);

  const result = {
    isMasterPlaylist: false,
    variants: [],
    segments: [],
    audioTracks: [],
    initializationSegment: null,
    initializationSegmentRange: null,
    initializationSegmentKey: null,
    segmentMimeType: null,
    mediaSequence: 0,
    discontinuitySequence: 0,
  };

  if (content.includes('#EXT-X-STREAM-INF')) {
    result.isMasterPlaylist = true;
    logDebug('📋 Detected master playlist');

    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].startsWith('#EXT-X-MEDIA:TYPE=AUDIO')) {
        const line = lines[i];
        const attrs = parseAttributeList(line.replace('#EXT-X-MEDIA:', ''));
        const uri = attrs.URI || null;
        result.audioTracks.push({
          uri,
          groupId: attrs['GROUP-ID'] || null,
          language: attrs.LANGUAGE || null,
          name: attrs.NAME || null,
          isDefault: attrs.DEFAULT === 'YES' || attrs.DEFAULT === true,
          isAutoSelect: attrs.AUTOSELECT === 'YES' || attrs.AUTOSELECT === true,
          codecs: attrs.CODECS || null,
        });
        if (uri) {
          logDebug('🎵 Found audio track:', uri);
        }
      }
    }

    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
        const streamInfoLine = lines[i];
        const nextLine = lines[i + 1];

        if (nextLine && !nextLine.startsWith('#')) {
          const attrs = parseAttributeList(
            streamInfoLine.replace('#EXT-X-STREAM-INF:', '')
          );
          const bandwidth = parseInt(attrs.BANDWIDTH || '0', 10) || 0;
          const resolution = attrs.RESOLUTION || null;
          const codecs = attrs.CODECS || null;
          const { videoCodec, audioCodec } = extractCodecInfo(codecs || '');

          result.variants.push({
            uri: nextLine,
            bandwidth,
            resolution,
            codecs,
            videoCodec,
            audioCodec,
            audioGroup: attrs.AUDIO || null,
          });
        }
      }
    }

    result.variants.sort((a, b) => b.bandwidth - a.bandwidth);
    logDebug(
      `📊 Found ${result.variants.length} video variants, sorted by quality`
    );
  } else {
    logDebug('📋 Detected media playlist');
    let pendingByteRange = null;
    let lastByteRangeEnd = null;
    let currentKey = null;

    const parseByteRange = (rawRange) => {
      if (!rawRange) return null;
      const parts = String(rawRange).split('@');
      const length = parseInt(parts[0], 10);
      if (!Number.isFinite(length) || length <= 0) return null;
      let offset = null;
      if (parts[1] !== undefined) {
        const parsed = parseInt(parts[1], 10);
        if (Number.isFinite(parsed) && parsed >= 0) {
          offset = parsed;
        }
      }
      if (offset === null) {
        offset = Number.isFinite(lastByteRangeEnd) ? lastByteRangeEnd : 0;
      }
      return { length, offset };
    };

    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
        const seq = parseInt(lines[i].split(':')[1], 10);
        if (!Number.isNaN(seq)) {
          result.mediaSequence = seq;
        }
      } else if (lines[i].startsWith('#EXT-X-DISCONTINUITY-SEQUENCE:')) {
        const seq = parseInt(lines[i].split(':')[1], 10);
        if (!Number.isNaN(seq)) {
          result.discontinuitySequence = seq;
        }
      } else if (lines[i].startsWith('#EXT-X-KEY:')) {
        const attrs = parseAttributeList(lines[i].replace('#EXT-X-KEY:', ''));
        const method = attrs.METHOD ? String(attrs.METHOD).toUpperCase() : null;
        if (!method || method === 'NONE') {
          currentKey = null;
        } else {
          currentKey = {
            method,
            uri: attrs.URI || null,
            iv: attrs.IV || null,
            keyFormat: attrs.KEYFORMAT || null,
            keyFormatVersions: attrs.KEYFORMATVERSIONS || null,
          };
        }
      } else if (lines[i].startsWith('#EXT-X-BYTERANGE:')) {
        const raw = lines[i].split(':')[1];
        pendingByteRange = parseByteRange(raw);
        if (pendingByteRange) {
          lastByteRangeEnd = pendingByteRange.offset + pendingByteRange.length;
        }
      } else if (lines[i].startsWith('#EXT-X-MAP:')) {
        const attrs = parseAttributeList(lines[i].replace('#EXT-X-MAP:', ''));
        const mapMatch = attrs.URI ? [attrs.URI] : null;
        if (mapMatch) {
          result.initializationSegment = mapMatch[0];
          if (attrs.BYTERANGE) {
            const initRange = parseByteRange(attrs.BYTERANGE);
            if (initRange) {
              result.initializationSegmentRange = initRange;
            }
          }
          if (currentKey) {
            result.initializationSegmentKey = { ...currentKey };
          }
          logDebug('🔧 Found initialization segment:', result.initializationSegment);
          result.segmentMimeType = inferSegmentMimeType(
            result.initializationSegment,
            false
          );
        }
      } else if (lines[i].startsWith('#EXTINF')) {
        const extinfMatch = lines[i].match(/#EXTINF:([0-9.]+),?(.*)?/);
        const nextLine = lines[i + 1];
        if (extinfMatch && nextLine && !nextLine.startsWith('#')) {
          const segmentDuration = parseFloat(extinfMatch[1]);
          const byteRange = pendingByteRange;
          if (byteRange) {
            lastByteRangeEnd = byteRange.offset + byteRange.length;
          }
          pendingByteRange = null;
          result.segments.push({
            uri: nextLine,
            duration: segmentDuration,
            sequenceNumber: result.mediaSequence + result.segments.length,
            byteRange,
            key: currentKey ? { ...currentKey } : null,
          });
        }
      }
    }
  }

  let hlsTotalDuration = 0;
  if (result.segments.length > 0) {
    hlsTotalDuration = result.segments.reduce((total, segment) => {
      return total + (segment.duration || 0);
    }, 0);
    logDebug(
      '🕐 HLS Total Duration from segments:',
      hlsTotalDuration.toFixed(2),
      'seconds'
    );
    logDebug(
      '🕐 HLS Duration (formatted):',
      Math.floor(hlsTotalDuration / 60) +
        ':' +
        (hlsTotalDuration % 60).toFixed(0).padStart(2, '0')
    );
  }

  logDebug('✅ Parsed M3U8:', {
    isMasterPlaylist: result.isMasterPlaylist,
    variantCount: result.variants.length,
    segmentCount: result.segments.length,
    audioTrackCount: result.audioTracks.length,
    hasInitializationSegment: !!result.initializationSegment,
    hlsTotalDuration: hlsTotalDuration,
  });

  return result;
}

// fMP4 needs an init segment (#EXT-X-MAP). The playlist version number is logged only: version 6+ playlists often
// carry plain TS segments, and the offscreen merge also checks the first segment's bytes.
function detectStreamFormatFromManifest(content, playlist = null) {
  const hasMap =
    /#EXT-X-MAP:/i.test(content) || !!playlist?.initializationSegment;
  const version6Plus = /#EXT-X-VERSION:([6-9]|\d{2,})/i.test(content);
  const streamFormat = hasMap ? 'fmp4' : 'ts';
  return { streamFormat, hasMap, version6Plus };
}

export async function downloadLoomHls({
  hlsUrl,
  fileName,
  isEmbedUrl,
  videoInfo,
  downloadId,
  options = null,
  utils,
  downloadDASHSegments,
  downloadHLSSegments,
}) {
  const redactUrlForLog = (value) => {
    try {
      const u = new URL(String(value || ""));
      // Tokenized Mindvalley URLs can be huge; keep logs readable.
      const hasQuery = !!u.search;
      return `${u.origin}${u.pathname}${hasQuery ? "?…" : ""}`;
    } catch (_) {
      const s = String(value || "");
      return s.length > 140 ? `${s.slice(0, 140)}…` : s;
    }
  };

  const previewManifestForLog = (content, maxLines = 60) => {
    const text = String(content || "");
    const lines = text.split("\n").slice(0, maxLines);
    return lines
      .map((line) =>
        line.replace(
          /(https?:\/\/[^\s"']+)\?([^\s"']+)/g,
          (_m, base) => `${base}?…`
        )
      )
      .join("\n");
  };

  const ensureLooksLikeM3U8 = (content, urlLabel) => {
    const text = String(content || "");
    if (text.trim().startsWith("#EXTM3U")) return;
    const head = text.slice(0, 240);
    console.error("❌ Manifest did not look like m3u8", {
      url: redactUrlForLog(urlLabel),
      head,
    });
    throw new Error(
      `Manifest did not look like m3u8 (${redactUrlForLog(urlLabel)}): ${head}`
    );
  };

  const tabId = options?.tabId ?? videoInfo?._tabId ?? null;
  const canProxy = !!(
    tabId != null &&
    utils &&
    typeof utils.fetchTextWithAuth === 'function'
  );
  const fetchTextMaybeAuthenticated = async (url) => {
    // Always prefer the auth-aware fetch helper when available. It contains page-context + proxy
    // fallbacks, and avoids credentialed CORS footguns on assets.mindvalley.com.
    if (canProxy) {
      try {
        if (/mindvalley\.com/i.test(String(url || ""))) {
          logDebug("🧭 Mindvalley fetchTextWithAuth", {
            url: redactUrlForLog(url),
            tabId,
          });
        }
        const text = await utils.fetchTextWithAuth(tabId, url);
        return text;
      } catch (e) {
        console.warn("⚠️ fetchTextWithAuth failed, falling back to direct fetch", {
          url: redactUrlForLog(url),
          error: e?.message || String(e),
        });
      }
    }

    try {
      // Direct fetch: omit credentials first; include cookies only when required by auth (usually not for tokenized URLs).
      let response = await fetch(url, { credentials: 'omit', cache: 'no-store' });
      if (!response?.ok && (response.status === 401 || response.status === 403)) {
        response = await fetch(url, { credentials: 'include', cache: 'no-store' });
      }
      if (response?.ok) return await response.text();
      return null;
    } catch (_) {
      return null;
    }
  };

  logDebug('📺 HLS stream detected. Processing manifest...');
  const mindvalleyCandidateHosts = Array.isArray(videoInfo?._mindvalleyCandidates)
    ? Array.from(
        new Set(
          videoInfo._mindvalleyCandidates
            .map((entry) => {
              try {
                return new URL(String(entry || "")).hostname;
              } catch (_) {
                return null;
              }
            })
            .filter(Boolean)
        )
      )
    : [];

  logDebug("🎛️ HLS download context:", {
    downloadId,
    fileName,
    tabId,
    preferredHeight: options?.preferredHeight ?? null,
    segmentQuery: options?.segmentQuery ?? null,
    fetchHint: options?.fetchHint ?? null,
    mindvalleyCandidates: Array.isArray(videoInfo?._mindvalleyCandidates)
      ? videoInfo._mindvalleyCandidates.length
      : 0,
    mindvalleyCandidateHosts,
    url: redactUrlForLog(hlsUrl),
  });

  let resolvedUrl = hlsUrl;
  if (resolvedUrl.includes('-split.m3u8')) {
    resolvedUrl = resolvedUrl.replace('-split.m3u8', '.m3u8');
    logDebug('🔄 Updated Download URL:', resolvedUrl);
  }
  const normalizeMindvalleyManifestUrl = (value) => {
    try {
      const urlObj = new URL(String(value || ""));
      if (/mindvalley\.com$/i.test(urlObj.hostname)) {
        const match = urlObj.pathname.match(/^(.*)\/h264_\d+p_\d+-(video|audio)\.m3u8$/i);
        if (match) {
          urlObj.pathname = `${match[1]}/main.m3u8`;
          return urlObj.toString();
        }
      }
      return urlObj.toString();
    } catch (_) {
      return String(value || "");
    }
  };

  // Some Mindvalley variant playlists are not fetchable (404). Normalize them to main.m3u8.
  try {
    const normalized = normalizeMindvalleyManifestUrl(resolvedUrl);
    if (normalized && normalized !== resolvedUrl) {
      logDebug('🔄 Normalized Mindvalley variant to main manifest:', {
        from: redactUrlForLog(resolvedUrl),
        to: redactUrlForLog(normalized),
      });
      resolvedUrl = normalized;
    }
  } catch (_) {}

  // Prefer tokenized otfp manifests when available; assets variants often 404.
  if (Array.isArray(videoInfo?._mindvalleyCandidates) && videoInfo._mindvalleyCandidates.length) {
    const candidates = videoInfo._mindvalleyCandidates.map((item) => String(item || ""));
    const preferred =
      candidates.find((url) => /otfp\.mindvalley\.com/i.test(url)) ||
      candidates.find((url) => /assets\.mindvalley\.com/i.test(url)) ||
      candidates[0];
    const normalizedPreferred = normalizeMindvalleyManifestUrl(preferred);
    if (normalizedPreferred && normalizedPreferred !== resolvedUrl) {
      logDebug("🔁 Switching to Mindvalley candidate manifest:", {
        from: redactUrlForLog(resolvedUrl),
        to: redactUrlForLog(normalizedPreferred),
      });
      resolvedUrl = normalizedPreferred;
    }
  }

  try {
    if (/mindvalley\.com/i.test(String(resolvedUrl || ""))) {
      logDebug("🧭 Mindvalley final manifest URL", {
        url: redactUrlForLog(resolvedUrl),
      });
    }
  } catch (_) {}

  logDebug(`🌐 Fetching HLS manifest from: ${resolvedUrl}`);
  const m3u8Content = await fetchTextMaybeAuthenticated(resolvedUrl);
  if (!m3u8Content) {
    let status = 0;
    let statusText = '';
    try {
      const resp = await fetch(resolvedUrl);
      status = resp.status;
      statusText = resp.statusText;
    } catch (_) {}
    console.error('❌ HLS manifest fetch failed:', {
      status,
      statusText,
      url: resolvedUrl,
      proxied: canProxy,
    });
    throw new Error(`Failed to fetch HLS manifest: ${status} ${statusText}`.trim());
  }
  ensureLooksLikeM3U8(m3u8Content, resolvedUrl);
  logDebug("📋 M3U8 Manifest (preview):\n" + previewManifestForLog(m3u8Content));
  try {
    const dump = !!globalThis?.SiteConfig?.DUMP_MANIFESTS;
    if (dump) {
      console.log("📋 M3U8 Manifest (FULL):", m3u8Content);
    }
  } catch (_) {}

  const m3u8 = parseLoomM3U8(m3u8Content);
  let manifestContentForProcessing = m3u8Content;
  let manifestFormatInfo = detectStreamFormatFromManifest(m3u8Content, m3u8);
  let manifestSourceUrlForProcessing = resolvedUrl;
  let manifestQuery = '';
  try {
    manifestQuery = new URL(resolvedUrl).search || '';
  } catch (_) {}

  const rawSegmentQuery = options?.segmentQuery || '';
  const normalizedSegmentQuery = rawSegmentQuery
    ? rawSegmentQuery.startsWith('?')
      ? rawSegmentQuery
      : `?${rawSegmentQuery}`
    : '';
  const segmentSearch = normalizedSegmentQuery || manifestQuery;
  const applySegmentQuery = (segmentUrl) => {
    if (!segmentSearch) return;
    if (!segmentUrl.search) {
      segmentUrl.search = segmentSearch;
    }
  };

  let audioSegments = [];
  let videoSegments = [];

  if (m3u8.isMasterPlaylist) {
    logDebug('🎯 Master playlist detected.');
    if (Array.isArray(m3u8.variants) && m3u8.variants.length) {
      logDebug(
        "🎚️ Master variants (top 8):",
        m3u8.variants.slice(0, 8).map((v) => ({
          uri: redactUrlForLog(v.uri),
          bandwidth: v.bandwidth,
          resolution: v.resolution,
          videoCodec: v.videoCodec,
          audioCodec: v.audioCodec,
          audioGroup: v.audioGroup,
        }))
      );
    }
    const masterUrl = new URL(resolvedUrl);
    const query = masterUrl.search;

    const appendSegmentsFromPlaylist = (
      target,
      playlist,
      playlistUrl,
      type,
      queryString
    ) => {
      if (!playlist) return;

      const baseUrl = playlistUrl.substring(
        0,
        playlistUrl.lastIndexOf('/') + 1
      );
      const mediaSequence =
        typeof playlist.mediaSequence === 'number' ? playlist.mediaSequence : 0;
      const discontinuityBase =
        typeof playlist.discontinuitySequence === 'number'
          ? playlist.discontinuitySequence
          : 0;

      let localIndex = 0;

      const pushSegment = (segmentUri, options = {}) => {
        if (!segmentUri) return;
        const segmentUrl = new URL(segmentUri, baseUrl);
        segmentUrl.search = queryString;
        applySegmentQuery(segmentUrl);

        let keyInfo = options.key || null;
        if (keyInfo && keyInfo.uri) {
          try {
            const keyUrl = new URL(keyInfo.uri, baseUrl);
            keyUrl.search = queryString;
            applySegmentQuery(keyUrl);
            keyInfo = { ...keyInfo, uri: keyUrl.href };
          } catch (_) {}
        }

        target.push({
          uri: segmentUrl.href,
          duration: options.duration ?? null,
          isInitSegment: options.isInitSegment || false,
          byteRange: options.byteRange || null,
          key: keyInfo,
          mimeType:
            options.mimeType ||
            playlist.segmentMimeType ||
            inferSegmentMimeType(segmentUri, type === 'audio'),
          sequenceNumber:
            typeof options.sequenceNumber === 'number'
              ? options.sequenceNumber
              : null,
          discontinuitySequence:
            typeof options.discontinuitySequence === 'number'
              ? options.discontinuitySequence
              : discontinuityBase,
          segmentType: type,
        });
      };

      if (playlist.initializationSegment) {
        const sequenceNumber =
          typeof playlist.mediaSequence === 'number'
            ? playlist.mediaSequence - 1
            : -1;
        pushSegment(playlist.initializationSegment, {
          isInitSegment: true,
          byteRange: playlist.initializationSegmentRange || null,
          key: playlist.initializationSegmentKey || null,
          mimeType:
            playlist.segmentMimeType ||
            inferSegmentMimeType(
              playlist.initializationSegment,
              type === 'audio'
            ),
          sequenceNumber,
          discontinuitySequence: discontinuityBase,
        });
      }

      if (Array.isArray(playlist.segments)) {
        for (const segment of playlist.segments) {
          const sequenceNumber =
            typeof segment.sequenceNumber === 'number'
              ? segment.sequenceNumber
              : mediaSequence + localIndex;
          const discontinuity =
            typeof segment.discontinuitySequence === 'number'
              ? segment.discontinuitySequence
              : discontinuityBase;

          pushSegment(segment.uri, {
            duration: segment.duration,
            sequenceNumber,
            discontinuitySequence: discontinuity,
            byteRange: segment.byteRange || null,
            key: segment.key || null,
          });

          localIndex += 1;
        }
      }
    };

    const selectedVariant = selectBestVariant(m3u8.variants, {
      preferredHeight: Number(options?.preferredHeight || 0) || 0,
    });
    if (!selectedVariant) {
      throw new Error('No playable variant found in master manifest');
    }
    logDebug("🎯 Selected HLS variant:", {
      uri: redactUrlForLog(selectedVariant.uri),
      bandwidth: selectedVariant.bandwidth,
      resolution: selectedVariant.resolution,
      preferredHeight: options?.preferredHeight ?? null,
    });

    const playlistUrl = new URL(selectedVariant.uri, resolvedUrl);
    playlistUrl.search = query;
    const playlistUrlHref = playlistUrl.href;

    logDebug(`📥 Fetching video playlist from: ${playlistUrlHref}`);
    const mediaPlaylistContent = await fetchTextMaybeAuthenticated(playlistUrlHref);
    if (!mediaPlaylistContent) {
      throw new Error(`Failed to fetch media playlist: ${redactUrlForLog(playlistUrlHref)}`);
    }
    ensureLooksLikeM3U8(mediaPlaylistContent, playlistUrlHref);
    const mediaPlaylist = parseLoomM3U8(mediaPlaylistContent);
    manifestContentForProcessing = mediaPlaylistContent;
    manifestFormatInfo = detectStreamFormatFromManifest(mediaPlaylistContent, mediaPlaylist);
    manifestSourceUrlForProcessing = playlistUrlHref;
    appendSegmentsFromPlaylist(
      videoSegments,
      mediaPlaylist,
      playlistUrlHref,
      'video',
      query
    );
    if (videoInfo) {
      videoInfo._hlsPlaylist = mediaPlaylist;
    }

    const candidateAudioTracks = selectedVariant.audioGroup
      ? m3u8.audioTracks.filter(
          (track) => track.groupId === selectedVariant.audioGroup
        )
      : m3u8.audioTracks.slice();
    const preferredAudioTrack = selectPreferredAudioTrack(candidateAudioTracks);

    if (preferredAudioTrack?.uri) {
      const audioPlaylistUrl = new URL(preferredAudioTrack.uri, resolvedUrl);
      audioPlaylistUrl.search = query;
      const audioPlaylistUrlHref = audioPlaylistUrl.href;

      logDebug(`🎵 Fetching audio playlist from: ${audioPlaylistUrlHref}`);
      const audioPlaylistContent = await fetchTextMaybeAuthenticated(audioPlaylistUrlHref);
      if (!audioPlaylistContent) {
        console.warn("⚠️ Failed to fetch audio playlist, continuing without audio", {
          url: redactUrlForLog(audioPlaylistUrlHref),
        });
      } else {
        ensureLooksLikeM3U8(audioPlaylistContent, audioPlaylistUrlHref);
      const audioPlaylist = parseLoomM3U8(audioPlaylistContent);
      appendSegmentsFromPlaylist(
        audioSegments,
        audioPlaylist,
        audioPlaylistUrlHref,
        'audio',
        query
      );
      }
    }
  } else {
    logDebug('📋 Media playlist detected.');
    if (m3u8.segments && m3u8.segments.length > 0) {
      const playlistUrlObject = new URL(resolvedUrl);
      const baseUrl = resolvedUrl.substring(0, resolvedUrl.lastIndexOf('/') + 1);

      // fMP4 HLS streams commonly use EXT-X-MAP for an init segment. If we don't include it,
      // offscreen processing will only see moof/mdat fragments and output an unplayable file.
      if (m3u8.initializationSegment) {
        const initUrl = new URL(m3u8.initializationSegment, baseUrl);
        applySegmentQuery(initUrl);
        let initKey = m3u8.initializationSegmentKey || null;
        if (initKey && initKey.uri) {
          try {
            const keyUrl = new URL(initKey.uri, baseUrl);
            applySegmentQuery(keyUrl);
            initKey = { ...initKey, uri: keyUrl.href };
          } catch (_) {}
        }
        videoSegments.push({
          uri: initUrl.href,
          duration: 0,
          segmentType: 'video',
          isInitSegment: true,
          sequenceNumber:
            typeof m3u8.mediaSequence === 'number' ? m3u8.mediaSequence - 1 : -1,
          discontinuitySequence:
            typeof m3u8.discontinuitySequence === 'number' ? m3u8.discontinuitySequence : 0,
          byteRange: m3u8.initializationSegmentRange || null,
          key: initKey,
          mimeType:
            m3u8.segmentMimeType ||
            inferSegmentMimeType(m3u8.initializationSegment, false),
        });
      }

      for (const segment of m3u8.segments) {
        const segmentUrl = new URL(segment.uri, baseUrl);
        applySegmentQuery(segmentUrl);
        let segKey = segment.key || null;
        if (segKey && segKey.uri) {
          try {
            const keyUrl = new URL(segKey.uri, baseUrl);
            applySegmentQuery(keyUrl);
            segKey = { ...segKey, uri: keyUrl.href };
          } catch (_) {}
        }
        videoSegments.push({
          uri: segmentUrl.href,
          duration: segment.duration || 0,
          segmentType: 'video',
          byteRange: segment.byteRange || null,
          key: segKey,
          mimeType: inferSegmentMimeType(segment.uri, false),
        });
      }
      if (videoInfo) {
        videoInfo._hlsPlaylist = m3u8;
      }
    }
  }

  if (videoInfo) {
    videoInfo._hlsManifestContent = manifestContentForProcessing;
    videoInfo._hlsStreamFormat = manifestFormatInfo.streamFormat;
    videoInfo._hlsManifestHasMap = manifestFormatInfo.hasMap;
    videoInfo._hlsManifestVersion6Plus = manifestFormatInfo.version6Plus;
    videoInfo._hlsSourceUrl = manifestSourceUrlForProcessing;
    try {
      console.log('📋 HLS manifest format summary:', {
        streamFormat: manifestFormatInfo.streamFormat,
        hasMap: manifestFormatInfo.hasMap,
        version6Plus: manifestFormatInfo.version6Plus,
        sourceUrl: manifestSourceUrlForProcessing,
      });
    } catch (_) {}
  }

  logDebug('🔍 Debug: audio segments:', audioSegments.length);
  logDebug('🔍 Debug: video segments:', videoSegments.length);
  if (videoSegments.length === 0) {
    console.error("❌ No video segments found after parsing. Manifest preview:", {
      url: redactUrlForLog(manifestSourceUrlForProcessing),
      isMaster: !!m3u8.isMasterPlaylist,
      hasMap: !!m3u8.initializationSegment,
      variants: m3u8.variants?.length || 0,
      segments: m3u8.segments?.length || 0,
      preview: previewManifestForLog(manifestContentForProcessing),
    });
  }

  const apiDuration = videoInfo?.duration || 0;
  let hlsCalculatedDuration = 0;

  if (videoSegments.length > 0) {
    hlsCalculatedDuration = videoSegments.reduce((total, segment) => {
      return total + (segment.duration || 0);
    }, 0);
  } else if (videoInfo?._hlsPlaylist && videoInfo._hlsPlaylist.segments) {
    hlsCalculatedDuration = videoInfo._hlsPlaylist.segments.reduce(
      (total, segment) => {
        return total + (segment.duration || 0);
      },
      0
    );
  }

  logDebug('🕐 Duration Comparison:');
  logDebug(
    '   API Duration:',
    apiDuration,
    'seconds (' +
      Math.floor(apiDuration / 60) +
      ':' +
      (apiDuration % 60).toString().padStart(2, '0') +
      ')'
  );
  logDebug(
    '   HLS Calculated Duration:',
    hlsCalculatedDuration.toFixed(2),
    'seconds (' +
      Math.floor(hlsCalculatedDuration / 60) +
      ':' +
      (hlsCalculatedDuration % 60).toFixed(0).padStart(2, '0') +
      ')'
  );

  if (Math.abs(apiDuration - hlsCalculatedDuration) > 10) {
    console.warn(
      '⚠️ Large duration discrepancy detected! API vs HLS differs by',
      Math.abs(apiDuration - hlsCalculatedDuration).toFixed(2),
      'seconds'
    );
    console.warn(
      '⚠️ Using HLS calculated duration as it is more accurate for actual segments'
    );
    if (hlsCalculatedDuration > 0 && videoInfo) {
      videoInfo.duration = hlsCalculatedDuration;
      logDebug(
        '✅ Updated videoInfo.duration to HLS calculated duration:',
        hlsCalculatedDuration
      );
    }
  }

  if (audioSegments.length === 0 && videoSegments.length === 0) {
    throw new Error('No segments found in HLS manifest.');
  }

  if (audioSegments.length > 0 && videoSegments.length > 0) {
    logDebug(
      `📦 Found ${audioSegments.length} audio + ${videoSegments.length} video HLS segments - processing as separate streams`
    );
    await downloadDASHSegments(
      audioSegments,
      videoSegments,
      fileName,
      isEmbedUrl,
      videoInfo,
      null,
      manifestSourceUrlForProcessing,
      downloadId
    );
  } else if (videoSegments.length > 0) {
    logDebug(`📦 Found ${videoSegments.length} video-only segments`);
    await downloadHLSSegments(videoSegments, fileName, videoInfo, downloadId);
  } else if (audioSegments.length > 0) {
    logDebug(`📦 Found ${audioSegments.length} audio-only segments`);
    await downloadHLSSegments(
      audioSegments,
      fileName.replace('.mp4', '_audio.mp4'),
      videoInfo,
      downloadId
    );
  }
}
