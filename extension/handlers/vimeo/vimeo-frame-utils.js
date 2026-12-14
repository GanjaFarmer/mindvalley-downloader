const DEFAULT_TIMEOUT_MS = 8000;

function scoreVimeoFrame(frame = {}, hints = {}) {
  const url = String(frame?.url || '');
  let score = 0;

  if (url.includes('player.vimeo.com')) score += 3;
  if (url.includes('vimeo.com')) score += 2;

  if (hints.frameUrl && url === hints.frameUrl) score += 6;
  if (hints.frameUrl && url.startsWith(hints.frameUrl)) score += 4;
  if (hints.videoId && url.includes(`/video/${hints.videoId}`)) score += 3;

  return score;
}

async function listVimeoFrames(tabId, hints = {}) {
  try {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    const filtered = (frames || []).filter((frame) => /vimeo\.com/i.test(frame?.url || ''));
    return filtered.sort((a, b) => scoreVimeoFrame(b, hints) - scoreVimeoFrame(a, hints));
  } catch (error) {
    console.warn('⚠️ Failed to list Vimeo frames:', error?.message || error);
    return [];
  }
}

function sendMessageToFrame(tabId, frameId, message, timeoutMs = DEFAULT_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ success: false, error: 'timeout' });
    }, timeoutMs);

    try {
      chrome.tabs.sendMessage(tabId, message, { frameId }, (resp) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const err = chrome.runtime?.lastError;
        if (err) {
          resolve({ success: false, error: err.message });
          return;
        }
        resolve(resp || { success: false, error: 'no_response' });
      });
    } catch (error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ success: false, error: error?.message || String(error) });
    }
  });
}

async function fetchJsonInFrame(tabId, frameId, targetUrl) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      world: 'MAIN',
      func: async (url) => {
        try {
          const res = await fetch(url, {
            credentials: 'include',
            headers: {
              Accept: 'application/json',
              'X-Requested-With': 'XMLHttpRequest',
            },
          });
          if (!res.ok) {
            let text = null;
            try { text = await res.text(); } catch (_) {}
            return { ok: false, status: res.status, text };
          }
          const data = await res.json();
          return { ok: true, data };
        } catch (err) {
          return { ok: false, error: String(err) };
        }
      },
      args: [targetUrl],
    });
    return results && results[0] ? results[0].result : null;
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

export async function ensureVimeoPlayerFrame(tabId, frameUrl) {
  if (!tabId || !frameUrl) return;
  try {
    await sendMessageToFrame(tabId, 0, { action: 'ensurePlayerIframe', url: frameUrl }, 6000);
  } catch (_) {}
}

export async function fetchJsonFromVimeoFrames({
  tabId,
  url,
  frameUrl = null,
  videoId = null,
  strictFrameMatch = false,
} = {}) {
  if (!tabId || !url) return null;

  const frames = await listVimeoFrames(tabId, { frameUrl, videoId, strictFrameMatch });
  for (const frame of frames) {
    const resp = await sendMessageToFrame(tabId, frame.frameId, { action: 'fetchJSON', url });
    if (resp?.success && resp?.data) {
      return resp.data;
    }

    const mainWorld = await fetchJsonInFrame(tabId, frame.frameId, url);
    if (mainWorld?.ok && mainWorld?.data) {
      return mainWorld.data;
    }
  }
  return null;
}
