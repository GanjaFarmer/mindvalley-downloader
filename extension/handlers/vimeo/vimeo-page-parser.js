function findBalancedJson(html, startIndex) {
  let braceCount = 0;
  let inString = false;
  let escapeNext = false;
  let endIndex = startIndex;

  for (let i = startIndex; i < html.length; i += 1) {
    const char = html[i];

    if (escapeNext) {
      escapeNext = false;
      continue;
    }

    if (char === "\\") {
      escapeNext = true;
      continue;
    }

    if (char === '"' && !escapeNext) {
      inString = !inString;
      continue;
    }

    if (!inString) {
      if (char === "{") {
        braceCount += 1;
      } else if (char === "}") {
        braceCount -= 1;
        if (braceCount === 0) {
          endIndex = i;
          break;
        }
      }
    }
  }

  if (braceCount !== 0) return null;
  return html.substring(startIndex, endIndex + 1);
}

export function parsePlayerConfigFromHtml(html) {
  const startMatch = html.match(/window\.playerConfig\s*=\s*({)/);
  if (!startMatch) return null;
  const startIndex = startMatch.index + startMatch[0].length - 1;
  const jsonString = findBalancedJson(html, startIndex);
  if (!jsonString) return null;
  try {
    return JSON.parse(jsonString);
  } catch (_) {
    return null;
  }
}

export function extractConfigUrlFromHtml(html) {
  const dataCfgMatch = html.match(/\bdata-config-url=\"([^\"]+)\"/);
  if (dataCfgMatch && dataCfgMatch[1]) {
    let cfgUrl = dataCfgMatch[1].replace(/&amp;/g, "&");
    if (cfgUrl.startsWith("//")) cfgUrl = `https:${cfgUrl}`;
    return cfgUrl;
  }

  const pageConfigStart = html.match(/vimeo\.(?:clip|vod_title)_page_config\s*=\s*({)/);
  if (!pageConfigStart) return null;
  const startIndex = pageConfigStart.index + pageConfigStart[0].length - 1;
  const jsonString = findBalancedJson(html, startIndex);
  if (!jsonString) return null;
  try {
    const pageConfig = JSON.parse(jsonString);
    let cfgUrl = pageConfig?.player?.config_url || null;
    if (typeof cfgUrl === "string") cfgUrl = cfgUrl.replace(/&amp;/g, "&");
    return cfgUrl;
  } catch (_) {
    return null;
  }
}

export function buildVideoInfoFromPlayerConfig(playerConfig, url) {
  if (!playerConfig?.video?.id) return null;
  const video = playerConfig.video;
  const request = playerConfig.request || {};
  const files = request.files || {};

  const progressive = Array.isArray(files.progressive) ? files.progressive : [];
  const mappedFiles = progressive.map((stream) => ({
    link: stream.url,
    quality: stream.quality,
    width: stream.width,
    height: stream.height,
    mime: stream.mime,
    fps: stream.fps,
    profile: stream.profile,
  }));

  const thumbnail =
    video.thumbnail_url ||
    request?.thumb_preview?.url ||
    null;

  return {
    title: video.title || "Untitled Video",
    id: String(video.id),
    duration: video.duration,
    thumbnail,
    description: video.description || null,
    owner: video.owner?.name || null,
    width: video.width || null,
    height: video.height || null,
    files: mappedFiles,
    config: playerConfig,
    method: "html_player_config",
    url,
  };
}

export async function fetchVimeoPageHtml(url) {
  let referrer = undefined;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url) referrer = tab.url;
  } catch (_) {}

  const response = await fetch(url, {
    credentials: "include",
    referrer: referrer || undefined,
    headers: {
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to fetch page HTML: ${response.status}`);
  }
  return await response.text();
}
