export function parseAttributeList(attributeString = '') {
  const attributes = {};
  const regex = /([A-Z0-9\-]+)=([^,]*)/gi;
  let match;

  while ((match = regex.exec(attributeString)) !== null) {
    const key = match[1];
    let value = match[2] ? match[2].trim() : '';

    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }

    attributes[key.toUpperCase()] = value;
  }

  return attributes;
}

export function inferSegmentMimeType(uri = '', isAudio = false) {
  const lower = uri.toLowerCase();

  if (lower.includes('.m4s') || lower.includes('.mp4') || lower.includes('.ismv')) {
    return isAudio ? 'audio/mp4' : 'video/mp4';
  }

  if (lower.includes('.webm')) {
    return isAudio ? 'audio/webm' : 'video/webm';
  }

  if (lower.includes('.aac')) {
    return 'audio/aac';
  }

  if (lower.includes('.mp3')) {
    return 'audio/mpeg';
  }

  if (lower.includes('.ts') || lower.includes('.m2ts')) {
    return isAudio ? 'audio/mp2t' : 'video/mp2t';
  }

  return isAudio ? 'audio/mp2t' : 'video/mp2t';
}

export function extractCodecInfo(codecsString = '') {
  const codecs = (Array.isArray(codecsString)
    ? codecsString
    : codecsString
        .split(/[,\s]+/)
        .map((part) => part.replace(/"/g, '').trim())
        .filter(Boolean)) || [];

  let videoCodec = null;
  let audioCodec = null;

  codecs.forEach((codec) => {
    const lower = codec.toLowerCase();
    if (
      !videoCodec &&
      (lower.startsWith('avc') ||
        lower.startsWith('hvc') ||
        lower.startsWith('hev1') ||
        lower.startsWith('vp09') ||
        lower.startsWith('av01'))
    ) {
      videoCodec = codec;
    } else if (
      !audioCodec &&
      (lower.includes('mp4a') ||
        lower.startsWith('ac-3') ||
        lower.startsWith('ec-3') ||
        lower.startsWith('opus') ||
        lower.startsWith('vorbis'))
    ) {
      audioCodec = codec;
    }
  });

  return { videoCodec, audioCodec };
}

export function selectBestVariant(variants = [], preferences = {}) {
  if (!Array.isArray(variants) || variants.length === 0) {
    return null;
  }

  const preferredHeight = Number(preferences?.preferredHeight || preferences?.height || 0) || 0;

  const getHeight = (variant) => {
    const res = variant?.resolution || variant?.RESOLUTION || null;
    if (res) {
      const parts = String(res).toLowerCase().split("x");
      const h = Number(parts?.[1] || 0) || 0;
      if (h) return h;
    }
    // Some callers may attach height directly.
    return Number(variant?.height || 0) || 0;
  };

  // If the caller requested a specific resolution, pick the best bandwidth variant at that height.
  if (preferredHeight > 0) {
    const matching = variants.filter((v) => getHeight(v) === preferredHeight);
    if (matching.length) {
      return matching.reduce((best, current) => {
        if (!best) return current;
        const bestBandwidth = parseInt(best.bandwidth || best.BANDWIDTH || "0", 10) || 0;
        const currentBandwidth = parseInt(current.bandwidth || current.BANDWIDTH || "0", 10) || 0;
        return currentBandwidth > bestBandwidth ? current : best;
      }, null);
    }
  }

  return variants.reduce((best, current) => {
    if (!best) return current;

    const bestBandwidth = parseInt(best.bandwidth || best.BANDWIDTH || '0', 10) || 0;
    const currentBandwidth = parseInt(current.bandwidth || current.BANDWIDTH || '0', 10) || 0;

    if (currentBandwidth !== bestBandwidth) {
      return currentBandwidth > bestBandwidth ? current : best;
    }

    const parseResolution = (resolution) => {
      if (!resolution) return 0;
      const [width, height] = resolution
        .toString()
        .toLowerCase()
        .split('x')
        .map((value) => parseInt(value, 10));
      return width && height ? width * height : 0;
    };

    const bestPixels = parseResolution(best.resolution || best.RESOLUTION);
    const currentPixels = parseResolution(current.resolution || current.RESOLUTION);

    if (currentPixels !== bestPixels) {
      return currentPixels > bestPixels ? current : best;
    }

    return current;
  }, null);
}

export function selectPreferredAudioTrack(tracks = []) {
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return null;
  }

  const defaultTrack = tracks.find(
    (track) => track.isDefault === true || track.default === true
  );
  if (defaultTrack) {
    return defaultTrack;
  }

  const autoTrack = tracks.find(
    (track) => track.isAutoSelect === true || track.autoselect === true
  );
  if (autoTrack) {
    return autoTrack;
  }

  return tracks[0];
}
