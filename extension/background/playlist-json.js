export function safeJsonParse(text) {
  if (!text) return null;
  try {
    if (typeof text === "string") return JSON.parse(text);
    return text;
  } catch (_) {
    return null;
  }
}

export function collectPlaylistTrackArrays(obj) {
  const out = [];
  const seen = new Set();
  const walk = (value) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      const first = value[0];
      if (
        first &&
        typeof first === "object" &&
        (first.segments || first.index_segment || first.init_segment || first.init_segment_url)
      ) {
        const sig = JSON.stringify(Object.keys(first).sort());
        if (!seen.has(sig)) {
          out.push(value);
          seen.add(sig);
        }
      }
      value.forEach(walk);
      return;
    }
    Object.values(value).forEach(walk);
  };
  walk(obj);
  return out;
}

export function extractPlaylistTracks(data, playlistUrl) {
  const toArray = (value) =>
    Array.isArray(value)
      ? value
      : value && typeof value === "object"
      ? Object.values(value)
      : [];

  let videoTracks = toArray(data?.video);
  let audioTracks = toArray(data?.audio);

  if (!videoTracks.length || !audioTracks.length) {
    const candidates = collectPlaylistTrackArrays(data);
    if (!videoTracks.length && candidates.length) videoTracks = candidates[0];
    if (!audioTracks.length && candidates.length > 1) audioTracks = candidates[candidates.length - 1];
  }

  let playlistBase = null;
  try {
    playlistBase = new URL(data?.base_url || "", playlistUrl);
  } catch (_) {
    try {
      playlistBase = new URL(playlistUrl);
    } catch (_) {
      playlistBase = null;
    }
  }

  return { videoTracks, audioTracks, playlistBase };
}

export function pickBestPlaylistTrack(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  return [...tracks].sort((a, b) => {
    const bwA = Number(a?.bitrate || a?.avg_bitrate || 0);
    const bwB = Number(b?.bitrate || b?.avg_bitrate || 0);
    const resA = Number(a?.width || 0) * Number(a?.height || 0);
    const resB = Number(b?.width || 0) * Number(b?.height || 0);
    if (resB !== resA) return resB - resA;
    return bwB - bwA;
  })[0];
}

export function buildPlaylistFormats(videoTracks, playlistUrl) {
  const formats = (videoTracks || []).map((track, index) => {
    const height = Number(track?.height) || null;
    const width = Number(track?.width) || null;
    const bitrate = Number(track?.bitrate || track?.avg_bitrate || 0) || null;
    const trackKey = `${width || 0}x${height || 0}:${bitrate || 0}`;
    return {
      url: playlistUrl,
      ext: "json",
      format_type: "playlist_json",
      format_id: height ? `${height}p` : `track_${index}`,
      height,
      width,
      bandwidth: bitrate,
      trackIndex: index,
      trackKey
    };
  });

  formats.sort((a, b) => {
    const resA = Number(a.width || 0) * Number(a.height || 0);
    const resB = Number(b.width || 0) * Number(b.height || 0);
    if (resB !== resA) return resB - resA;
    return Number(b.bandwidth || 0) - Number(a.bandwidth || 0);
  });
  return formats;
}

export function buildPlaylistSegments(track, type, playlistBase) {
  const segments = [];
  if (!track) return segments;
  let base = playlistBase;
  try {
    base = new URL(track?.base_url || "", playlistBase);
  } catch (_) {}

  const mimeType = track?.mime_type || (type === "audio" ? "audio/mp4" : "video/mp4");

  const pushUrl = (value, opts = {}) => {
    if (!value) return;
    const absolute = new URL(value, base).toString();
    segments.push({ uri: absolute, type, mimeType, ...opts });
  };

  if (track?.init_segment && typeof track.init_segment === "string") {
    const dataUri = `data:application/octet-stream;base64,${track.init_segment}`;
    segments.push({ uri: dataUri, type, mimeType, isInitializationSegment: true, inline: true });
  } else if (track?.init_segment_url) {
    pushUrl(track.init_segment_url, { isInitializationSegment: true });
  }

  if (Array.isArray(track?.segments)) {
    for (const seg of track.segments) {
      if (seg?.url) pushUrl(seg.url);
    }
  }

  return segments;
}

export function selectPlaylistTrack(tracks, selectedFormat) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  if (selectedFormat?.trackKey) {
    const match = tracks.find((track) => {
      const height = Number(track?.height || 0);
      const width = Number(track?.width || 0);
      const bitrate = Number(track?.bitrate || track?.avg_bitrate || 0);
      const key = `${width}x${height}:${bitrate}`;
      return key === selectedFormat.trackKey;
    });
    if (match) return match;
  }
  if (Number.isFinite(selectedFormat?.trackIndex)) {
    const idx = Number(selectedFormat.trackIndex);
    if (tracks[idx]) return tracks[idx];
  }
  return pickBestPlaylistTrack(tracks);
}
