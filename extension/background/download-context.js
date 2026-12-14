import { canonicalizePlatformLabel, inferProviderLabelFromUrl } from "./provider-hints.js";

function isMindvalleyUrl(value) {
  return /mindvalley/i.test(String(value || ""));
}

function isMindvalleySubtitle(value) {
  return /(\.webvtt\.m3u8|\.vtt\.m3u8|webvtt|subtitle|captions)/i.test(String(value || ""));
}

function isMindvalleyMain(value) {
  return /\/main\.m3u8(\?|$)/i.test(String(value || ""));
}

function isMindvalleyAssetsVariant(value) {
  return /assets\.mindvalley\.com\/api\/v1\/assets\/[0-9a-f-]{36}\/h264_\d+p_\d+-(video|audio)\.m3u8(\?|$)/i.test(
    String(value || "")
  );
}

function isMindvalleyAudioVariant(value) {
  return /-(audio)\.m3u8(\?|$)/i.test(String(value || ""));
}

function isMindvalleyOtfp(value) {
  return /otfp\.mindvalley\.com/i.test(String(value || ""));
}

function normalizeMindvalleyManifestUrl(value) {
  try {
    const urlObj = new URL(String(value || ""));
    const match = urlObj.pathname.match(/^(.*)\/h264_\d+p_\d+-(video|audio)\.m3u8$/i);
    if (match) {
      urlObj.pathname = `${match[1]}/main.m3u8`;
      return urlObj.toString();
    }
    return urlObj.toString();
  } catch (_) {
    return String(value || "");
  }
}

function collectMindvalleyCandidates(networkCandidates = []) {
  return networkCandidates.filter(
    (candidate) =>
      candidate?.format_type === "hls" &&
      (isMindvalleyUrl(candidate?.url) || isMindvalleyUrl(candidate?.pageUrl)) &&
      !isMindvalleySubtitle(candidate?.url)
  );
}

function pickMindvalleyCandidate(networkCandidates = []) {
  const candidates = collectMindvalleyCandidates(networkCandidates);
  if (!candidates.length) return null;
  const usableCandidates = candidates.filter(
    (candidate) =>
      !isMindvalleyAssetsVariant(candidate?.url) && !isMindvalleyAudioVariant(candidate?.url)
  );
  const pool = usableCandidates.length ? usableCandidates : candidates;
  const score = (candidate) => {
    const url = String(candidate?.url || "");
    let value = 0;
    if (isMindvalleyOtfp(url)) value += 100;
    if (isMindvalleyMain(url)) value += 50;
    if (isMindvalleyAssetsVariant(url) || isMindvalleyAudioVariant(url)) value -= 50;
    if (/assets\.mindvalley\.com/i.test(url)) value -= 10;
    try {
      if (new URL(url).search) value += 5;
    } catch (_) {}
    return value;
  };
  // Equal scores: the newest request wins. The list is in arrival order, so a lesson opened earlier in
  // the same tab (single-page navigation) must not beat the one on screen (conv_99af6d44).
  const sorted = pool
    .slice()
    .reverse()
    .sort((a, b) => score(b) - score(a) || candidateTime(b) - candidateTime(a));
  return sorted[0] || null;
}

function candidateTime(candidate) {
  return typeof candidate?.ts === "number" ? candidate.ts : 0;
}

function appendQueryIfMissing(url, query) {
  if (!url || !query) return url;
  try {
    const urlObj = new URL(url);
    if (urlObj.search) return url;
    const normalized = String(query).startsWith("?") ? query : `?${query}`;
    urlObj.search = normalized;
    return urlObj.toString();
  } catch (_) {
    return url;
  }
}

export function resolveDownloadContext({ request, sender, networkCandidates = [] } = {}) {
  const videoInfo = request?.videoInfo || request?.video || null;
  const embedInfo = request?.embedInfo || null;
  const tabId = request?.tabId ?? sender?.tab?.id ?? null;
  const selectedQualityIndex =
    request?.selectedQualityIndex ?? videoInfo?.selectedQualityIndex ?? null;

  let platform = videoInfo?.platform || embedInfo?.platform || null;
  let platformInfo = videoInfo || embedInfo || null;
  if (!platform && (videoInfo?.format_type || videoInfo?.ext)) {
    platform = "Generic";
  }

  const resolvedUrl =
    request?.url ||
    platformInfo?.url ||
    platformInfo?.embedUrl ||
    platformInfo?.embedSrc ||
    platformInfo?.videoLink ||
    platformInfo?.m3u8Url ||
    "";

  let selectedFormat = videoInfo?.selectedFormat || platformInfo?.selectedFormat || null;
  if (selectedFormat && platformInfo && !platformInfo.selectedFormat) {
    platformInfo = { ...platformInfo, selectedFormat };
  }

  const hintedUrl =
    platformInfo?.url ||
    platformInfo?.embedUrl ||
    platformInfo?.embedSrc ||
    platformInfo?.videoLink ||
    platformInfo?.m3u8Url ||
    resolvedUrl ||
    "";

  const formatType = String(selectedFormat?.format_type || platformInfo?.format_type || "").toLowerCase();
  const formatUrl = String(selectedFormat?.url || platformInfo?.url || "");
  let isPlaylistJson = formatType === "playlist_json" || /playlist\.json/i.test(formatUrl);

  let playlistCandidate = null;
  if (!isPlaylistJson && Array.isArray(networkCandidates) && networkCandidates.length) {
    playlistCandidate = networkCandidates.find((candidate) => candidate?.format_type === "playlist_json") || null;
    if (playlistCandidate) {
      isPlaylistJson = true;
    }
  }

  const hintCandidates = [hintedUrl, formatUrl, playlistCandidate?.url].filter(Boolean);
  const hintedProvider = hintCandidates.map((url) => inferProviderLabelFromUrl(url)).find(Boolean) || null;
  const canonicalHint = canonicalizePlatformLabel(hintedProvider);
  const canonicalPlatform = canonicalizePlatformLabel(platform);
  const isVimeoContext = canonicalPlatform === "Vimeo" || canonicalHint === "Vimeo";

  // If the detector labeled the video as "Generic" but the URL clearly belongs to a supported
  // platform (ex: Mindvalley HLS on otfp.mindvalley.com), upgrade the platform here so that
  // downstream logic (query propagation, auth, etc) runs.
  if ((!canonicalPlatform || canonicalPlatform === "Generic") && canonicalHint && canonicalHint !== "Generic") {
    platform = canonicalHint;
    platformInfo = platformInfo || videoInfo || embedInfo || platformInfo;
  } else {
    platform = canonicalPlatform;
  }

  if (isPlaylistJson && isVimeoContext) {
    platform = "VimeoPlaylist";
    const tabId = request?.tabId ?? sender?.tab?.id ?? null;
    const playlistFormat = selectedFormat || (playlistCandidate ? { ...playlistCandidate } : null);
    const nextInfo = { ...(platformInfo || {}) };
    if (tabId != null) nextInfo._tabId = tabId;
    if (playlistFormat && !nextInfo.selectedFormat) {
      nextInfo.selectedFormat = playlistFormat;
    }
    if (!nextInfo.playlistUrl && playlistFormat?.url && /playlist\.json/i.test(String(playlistFormat.url))) {
      nextInfo.playlistUrl = playlistFormat.url;
    } else if (!nextInfo.playlistUrl && playlistCandidate?.url) {
      nextInfo.playlistUrl = playlistCandidate.url;
    }
    if (!nextInfo.format_type && playlistFormat?.format_type) nextInfo.format_type = playlistFormat.format_type;
    if (!nextInfo.ext && playlistFormat?.ext) nextInfo.ext = playlistFormat.ext;
    platformInfo = nextInfo;
    selectedFormat = nextInfo.selectedFormat || selectedFormat;
  }

  if (platform === "Mindvalley") {
    const mindvalleyCandidates = collectMindvalleyCandidates(networkCandidates);
    const candidate = pickMindvalleyCandidate(mindvalleyCandidates);
    if (candidate?.url) {
      let candidateQuery = "";
      try {
        candidateQuery = new URL(candidate.url).search || "";
      } catch (_) {}

      let nextSelected = selectedFormat;
      const candidateUrlRaw = String(candidate.url || "");
      const candidateUrl = candidateUrlRaw ? normalizeMindvalleyManifestUrl(candidateUrlRaw) : "";
      const candidateIsBadUrl =
        isMindvalleyAssetsVariant(candidateUrlRaw) || isMindvalleyAudioVariant(candidateUrlRaw);
      const candidateIsOtfp = isMindvalleyOtfp(candidateUrl) || isMindvalleyOtfp(candidateUrlRaw);
      const candidateIsMain = isMindvalleyMain(candidateUrl);
      const selectedUrlRaw = String(nextSelected?.url || "");
      const selectedUrl = selectedUrlRaw ? normalizeMindvalleyManifestUrl(selectedUrlRaw) : "";
      const selectedIsOtfp = isMindvalleyOtfp(selectedUrl) || isMindvalleyOtfp(selectedUrlRaw);
      const selectedIsAssets = /assets\.mindvalley\.com/i.test(selectedUrlRaw);
      const selectedIsBadUrl =
        isMindvalleyAssetsVariant(selectedUrlRaw) || isMindvalleyAudioVariant(selectedUrlRaw);

      if (selectedUrl && selectedUrl !== selectedUrlRaw) {
        nextSelected = { ...(nextSelected || {}), url: selectedUrl };
      }

      // We primarily use the network candidate for its query params (tokens), not its pathname.
      // Some Mindvalley asset variant playlists are not fetchable (404) and will break downloads
      // if we overwrite the detector URL with them.
      if (nextSelected?.url && candidateQuery) {
        const enrichedUrl = appendQueryIfMissing(nextSelected.url, candidateQuery);
        if (enrichedUrl && enrichedUrl !== nextSelected.url) {
          nextSelected = { ...nextSelected, url: enrichedUrl };
        }
        if (!nextSelected.segmentQuery) {
          nextSelected.segmentQuery = candidateQuery;
        }
      }

      // If we have a better network candidate (tokenized otfp or main.m3u8), prefer it over assets.
      if (
        candidateUrl &&
        (candidateIsOtfp || candidateIsMain) &&
        (!selectedIsOtfp || selectedIsBadUrl || selectedIsAssets)
      ) {
        const priorUrl = selectedUrl || selectedUrlRaw || resolvedUrl || "";
        nextSelected = {
          ...(nextSelected || {}),
          url: candidateUrl,
          format_type: candidate.format_type || nextSelected?.format_type || "hls",
          ext: candidate.ext || nextSelected?.ext || "m3u8",
          format_id: nextSelected?.format_id || "auto",
          fetchHint: "network",
        };
        if (priorUrl && priorUrl !== candidateUrl) {
          console.log("🔧 Mindvalley selected URL overridden", {
            from: priorUrl,
            to: candidateUrl,
          });
        }
      } else if (!nextSelected && candidateUrl && !candidateIsBadUrl) {
        // Only adopt the candidate URL if we have nothing else AND it's not a known-bad assets variant.
        nextSelected = {
          url: candidateUrl,
          format_type: candidate.format_type || "hls",
          ext: candidate.ext || "m3u8",
          format_id: "auto",
        };
      } else if (!nextSelected && candidateUrlRaw && candidateQuery) {
        // If we only have a bad URL but it contains query params, preserve them for later.
        nextSelected = {
          url: normalizeMindvalleyManifestUrl(resolvedUrl || hintedUrl || candidateUrlRaw),
          format_type: "hls",
          ext: "m3u8",
          format_id: "auto",
          segmentQuery: candidateQuery,
        };
      }

      if (nextSelected && nextSelected !== selectedFormat) {
        selectedFormat = nextSelected;
        platformInfo = { ...(platformInfo || {}), selectedFormat: nextSelected };
      }

      // Don't overwrite platformInfo.url with the network candidate URL; it can be a non-fetchable variant.
    }

    if (mindvalleyCandidates.length) {
      const urls = Array.from(
        new Set(
          mindvalleyCandidates
            .map((item) => item?.url)
            .filter((url) => !!url)
        )
      );
      if (urls.length) {
        platformInfo = { ...(platformInfo || {}), _mindvalleyCandidates: urls };
      }
    }
  }

  if (!platformInfo && resolvedUrl) {
    platformInfo = { url: resolvedUrl };
  }

  if (platformInfo && tabId != null && platformInfo._tabId == null) {
    platformInfo = { ...platformInfo, _tabId: tabId };
  }

  return {
    videoInfo,
    embedInfo,
    selectedQualityIndex,
    platform,
    platformInfo,
    resolvedUrl,
    selectedFormat,
    hintedUrl,
    playlistCandidate,
    isPlaylistJson,
  };
}
