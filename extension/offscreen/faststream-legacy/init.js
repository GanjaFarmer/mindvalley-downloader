import { debugLog, downloadBlob } from "./env.js";
import { loadModules } from "./module-loader.js";
import { loadAllSegments } from "./segment-loader.js";
import { mergeSegmentsWithFastStream, mergeSeparateAVSegmentsWithFastStream } from "./faststream-merge.js";

let __modulesReady = null;

export function ensureModulesLoaded() {
  if (!__modulesReady) {
    debugLog("🔄 Loading FastStream/MediaBunny modules (lazy)");
    __modulesReady = loadModules().catch((e) => {
      debugLog(`❌ Module loading failed: ${e?.message || e}`);
      throw e;
    });
  }
  return __modulesReady;
}

async function saveRawSegmentsFromIndexedDB(request) {
  const { requestId, segmentsKey, fileName, totalSegments, mimeType = 'application/octet-stream' } = request;
  debugLog(`🔄 Saving raw file from ${totalSegments} stored segments...`);

  try {
    const segments = await loadAllSegments(segmentsKey, totalSegments);
    if (!segments.length) {
      throw new Error('No raw segments found');
    }

    const parts = segments.map((segment) => {
      const outer = segment && typeof segment === 'object' && 'data' in segment ? segment.data : segment;
      const inner = outer && typeof outer === 'object' && 'data' in outer ? outer.data : outer;
      if (inner instanceof Uint8Array) return inner;
      if (inner instanceof ArrayBuffer) return inner;
      if (inner instanceof Blob) return inner;
      if (inner?.buffer instanceof ArrayBuffer) return new Uint8Array(inner.buffer, inner.byteOffset || 0, inner.byteLength || inner.buffer.byteLength);
      return inner ?? outer ?? segment;
    });

    const blob = new Blob(parts, { type: mimeType });
    debugLog(`✅ Raw file blob assembled: ${(blob.size / 1024 / 1024).toFixed(2)} MB`);
    await downloadBlob(blob, fileName);

    chrome.runtime.sendMessage({
      type: 'MERGE_SEGMENTS_RESPONSE',
      success: true,
      requestId,
      downloadInitiated: true,
      results: [{ fileName, size: blob.size, success: true }]
    }).catch(() => {});
  } catch (error) {
    debugLog(`❌ Raw segment save failed: ${error.message}`);
    chrome.runtime.sendMessage({
      type: 'MERGE_SEGMENTS_RESPONSE',
      success: false,
      requestId,
      error: { message: error.message, stack: error.stack, name: error.name }
    }).catch(() => {});
  }
}

export async function initialize() {
  debugLog("🔄 Initializing FastStream offscreen document...");

  ensureModulesLoaded()
    .then(() => {
      debugLog("✅ Modules loaded");
    })
    .catch(() => {});

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    console.log("🔔 FastStream Offscreen received message:", request);
    debugLog(`🔍 MESSAGE: Received ${request.type} message`);

    switch (request.type) {
      case "SAVE_RAW_SEGMENTS_FASTSTREAM":
        saveRawSegmentsFromIndexedDB(request);
        break;
      case "MERGE_SEGMENTS_FASTSTREAM":
        ensureModulesLoaded()
          .then(() => mergeSegmentsWithFastStream(request))
          .catch((e) => {
            debugLog(`❌ MERGE_SEGMENTS_FASTSTREAM cannot proceed: ${e?.message || e}`);
          });
        break;
      case "MERGE_SEPARATE_AV_FASTSTREAM":
        ensureModulesLoaded()
          .then(() => mergeSeparateAVSegmentsWithFastStream(request))
          .catch((e) => {
            debugLog(`❌ MERGE_SEPARATE_AV_FASTSTREAM cannot proceed: ${e?.message || e}`);
          });
        break;
      case "PING":
        console.log("Received PING, sending PONG");
        sendResponse({ type: "PONG", testId: request.testId });
        return true;
    }

    return false;
  });

  console.log("✅ FastStream Offscreen document ready");
  try {
    chrome.runtime.sendMessage({ type: "FASTSTREAM_OFFSCREEN_READY" }).catch(() => {});
  } catch (error) {}
}
