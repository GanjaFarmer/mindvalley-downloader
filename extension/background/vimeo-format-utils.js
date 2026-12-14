function pickCdnUrl(fileConfig) {
  if (!fileConfig || !fileConfig.cdns) return null;
  const cdns = fileConfig.cdns;
  const def = fileConfig.default_cdn;
  return (
    cdns?.[def]?.url ||
    cdns?.[def]?.avc_url ||
    Object.values(cdns)[0]?.url ||
    Object.values(cdns)[0]?.avc_url ||
    null
  );
}

export function extractVimeoStreamUrls(config) {
  const files = config?.request?.files || {};
  const rawHlsUrl = pickCdnUrl(files.hls);
  const isPlaylistJson = rawHlsUrl && /(playlist|master)\.json/i.test(rawHlsUrl);
  return {
    hlsUrl: isPlaylistJson ? null : rawHlsUrl,
    playlistJsonUrl: isPlaylistJson ? rawHlsUrl : null,
    dashUrl: pickCdnUrl(files.dash),
  };
}
