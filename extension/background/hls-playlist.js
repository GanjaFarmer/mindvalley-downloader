export function parseHlsVariants(manifestText, manifestUrl) {
  let baseQuery = "";
  try {
    baseQuery = new URL(manifestUrl).search || "";
  } catch (_) {}
  const lines = String(manifestText || "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const variants = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.startsWith("#EXT-X-STREAM-INF")) continue;
    const nextLine = lines[i + 1];
    if (!nextLine || nextLine.startsWith("#")) continue;

    const bandwidthMatch = line.match(/BANDWIDTH=(\d+)/i);
    const resolutionMatch = line.match(/RESOLUTION=(\d+)x(\d+)/i);
    const bandwidth = bandwidthMatch ? Number(bandwidthMatch[1]) : null;
    const width = resolutionMatch ? Number(resolutionMatch[1]) : null;
    const height = resolutionMatch ? Number(resolutionMatch[2]) : null;

    try {
      const urlObj = new URL(nextLine, manifestUrl);
      if (!urlObj.search && baseQuery) {
        urlObj.search = baseQuery;
      }
      const url = urlObj.toString();
      variants.push({ url, bandwidth, width, height });
    } catch (_) {}
  }

  return variants;
}

function normalizeQueryString(query) {
  if (!query) return "";
  const raw = String(query).trim();
  if (!raw) return "";
  return raw.startsWith("?") ? raw.slice(1) : raw;
}

function applyQueryParams(rawUrl, query) {
  const normalized = normalizeQueryString(query);
  if (!normalized) return rawUrl;
  const urlObj = new URL(rawUrl);
  const extra = new URLSearchParams(normalized);
  extra.forEach((value, key) => {
    if (!urlObj.searchParams.has(key)) {
      urlObj.searchParams.append(key, value);
    }
  });
  return urlObj.toString();
}

function rewriteHlsPlaylist(content, baseUrl, segmentQuery, keyQuery) {
  const normalizedSegmentQuery = normalizeQueryString(segmentQuery);
  const normalizedKeyQuery = normalizeQueryString(keyQuery) || normalizedSegmentQuery;
  const lines = String(content || "")
    .split("\n")
    .map((line) => line.trim());

  const rewritten = lines.map((line) => {
    if (!line) return line;
    if (line.startsWith("#EXT-X-KEY:")) {
      const uriMatch = line.match(/URI="([^"]+)"/);
      if (!uriMatch) return line;
      const absolute = new URL(uriMatch[1], baseUrl).toString();
      const authenticated = applyQueryParams(absolute, normalizedKeyQuery);
      return line.replace(/URI="[^"]+"/, `URI="${authenticated}"`);
    }
    if (line.startsWith("#EXT-X-MAP:")) {
      const uriMatch = line.match(/URI="([^"]+)"/);
      if (!uriMatch) return line;
      const absolute = new URL(uriMatch[1], baseUrl).toString();
      const authenticated = applyQueryParams(absolute, normalizedSegmentQuery);
      return line.replace(/URI="[^"]+"/, `URI="${authenticated}"`);
    }
    if (line.startsWith("#")) return line;
    try {
      const absolute = new URL(line, baseUrl).toString();
      return applyQueryParams(absolute, normalizedSegmentQuery);
    } catch (_) {
      return line;
    }
  });

  return rewritten.join("\n");
}

async function fetchManifestText(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to fetch HLS manifest: ${response.status}`);
  }
  return await response.text();
}

export async function buildAuthenticatedHlsPlaylist(manifestUrl, segmentQuery, keyQuery) {
  const masterText = await fetchManifestText(manifestUrl);
  let playlistUrl = manifestUrl;
  let playlistText = masterText;

  if (masterText.includes("#EXT-X-STREAM-INF")) {
    const variants = parseHlsVariants(masterText, manifestUrl);
    if (variants.length) {
      variants.sort((a, b) => {
        const aScore = (a.height || 0) * (a.width || 0) || (a.bandwidth || 0);
        const bScore = (b.height || 0) * (b.width || 0) || (b.bandwidth || 0);
        return bScore - aScore;
      });
      playlistUrl = variants[0].url || manifestUrl;
      playlistText = await fetchManifestText(playlistUrl);
    }
  }

  const rewritten = rewriteHlsPlaylist(
    playlistText,
    playlistUrl,
    segmentQuery,
    keyQuery
  );

  return { playlistText: rewritten, playlistUrl };
}
