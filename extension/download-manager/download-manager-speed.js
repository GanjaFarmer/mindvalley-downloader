export function calculateSpeed(state, downloadId, downloaded) {
  const download = state.getDownload(downloadId);
  if (!download || !download.lastUpdate || !download.downloaded) {
    return '';
  }

  const timeDiff = (Date.now() - download.lastUpdate) / 1000; // seconds
  const bytesDiff = downloaded - download.downloaded;

  if (timeDiff > 0 && bytesDiff > 0) {
    const bytesPerSecond = bytesDiff / timeDiff;
    return formatSpeed(bytesPerSecond);
  }

  return '';
}

export function formatSpeed(bytesPerSecond) {
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  if (bytesPerSecond < 1024 * 1024 * 1024) return `${(bytesPerSecond / (1024 * 1024)).toFixed(1)} MB/s`;
  return `${(bytesPerSecond / (1024 * 1024 * 1024)).toFixed(1)} GB/s`;
}
