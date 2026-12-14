import '../../logger.js';
import { logDebug } from '../../log.js';

try {
  if (globalThis.sLogger) {
    globalThis.__SERP_VIDEO_LOG_FILE__ =
      globalThis.__SERP_VIDEO_LOG_FILE__ || 'serp-video-downloader/log.txt';
    try { globalThis.sLogger.file.header('serp-video skool-handler start'); } catch (_) {}
  }
} catch (_) {}

function logMemory(tag = 'mem') {
  try {
    const m = (typeof performance !== 'undefined' && performance.memory) ? performance.memory : null;
    if (m) {
      logDebug(`🧠 ${tag}: used=${m.usedJSHeapSize} total=${m.totalJSHeapSize} limit=${m.jsHeapSizeLimit}`);
    }
  } catch (_) {}
}

export { logDebug, logMemory };
