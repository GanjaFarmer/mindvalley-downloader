function deepClone(value) {
  if (value === undefined || value === null) {
    return value;
  }
  try {
    if (typeof structuredClone === 'function') {
      return structuredClone(value);
    }
  } catch (_) {
    // Fallback to JSON copy
  }
  return JSON.parse(JSON.stringify(value));
}

function sanitizeDownloadState(raw) {
  const base = (raw && typeof raw === 'object') ? raw : {};
  const downloads = {};
  if (base.downloads && typeof base.downloads === 'object') {
    for (const [id, info] of Object.entries(base.downloads)) {
      if (info && typeof info === 'object') {
        downloads[id] = { ...info };
      }
    }
  }

  return {
    downloads,
    isCollapsed: !!base.isCollapsed,
    lastUpdate: typeof base.lastUpdate === 'number' ? base.lastUpdate : Date.now(),
  };
}

function isStaleDownloadEntry(info) {
  if (!info || typeof info !== 'object') return true;
  const status = String(info.status || '').toLowerCase();
  if (typeof info.lingerUntil === 'number' && Date.now() < info.lingerUntil) {
    return false;
  }
  return (
    info.isCompleted === true ||
    info.isCancelled === true ||
    (info.progress >= 100) ||
    status.includes('cancelled') ||
    status.includes('canceled') ||
    status.includes('failed') ||
    status.includes('error') ||
    status.includes('interrupted')
  );
}

function looksExplicitCancelOrFail(statusLower) {
  const s = String(statusLower || '').toLowerCase();
  return (
    s.includes('cancelled') ||
    s.includes('canceled') ||
    s.includes('failed') ||
    s.includes('error') ||
    s.includes('interrupted')
  );
}

function pruneDownloadEntries(downloads, retainIds = new Set()) {
  const pruned = {};
  for (const [id, info] of Object.entries(downloads || {})) {
    if (retainIds.has(id) || !isStaleDownloadEntry(info)) {
      pruned[id] = info;
    }
  }
  return pruned;
}

function createDownloadStateStore({
  downloadTaskRegistry,
  defaultLingerMs = 2000,
  storageKey = 'downloadManagerGlobalState',
  logger = console,
} = {}) {
  let downloadStateCache = null;

  async function getPersistedDownloadState() {
    if (!downloadStateCache) {
      const result = await chrome.storage.local.get([storageKey]);
      downloadStateCache = sanitizeDownloadState(result[storageKey]);
    }
    return deepClone(downloadStateCache);
  }

  async function persistDownloadState(nextState) {
    try {
      const current = await chrome.storage.local.get([storageKey]);
      const prev = sanitizeDownloadState(current[storageKey]);
      const merged = {
        downloads: nextState && nextState.downloads ? nextState.downloads : prev.downloads,
        isCollapsed: prev.isCollapsed,
        lastUpdate: Date.now(),
      };
      downloadStateCache = merged;
      await chrome.storage.local.set({ [storageKey]: merged });
      return deepClone(merged);
    } catch (error) {
      const sanitized = sanitizeDownloadState({ ...nextState, lastUpdate: Date.now() });
      downloadStateCache = sanitized;
      await chrome.storage.local.set({ [storageKey]: sanitized });
      return deepClone(sanitized);
    }
  }

  async function updateGlobalDownloadState(downloadId, updates) {
    try {
      const state = await getPersistedDownloadState();
      const downloads = pruneDownloadEntries(state.downloads);

      const entry = downloadTaskRegistry?.get?.(downloadId);
      const downloadInfo = entry ? entry.videoInfo : null;

      const existing = downloads[downloadId] || {};
      const candidate = {
        id: downloadId,
        filename: existing.filename || downloadInfo?.title || 'Unknown',
        progress: 0,
        status: 'Starting...',
        startTime: existing.startTime || Date.now(),
        isCompleted: false,
        isCancelled: false,
        downloaded: 0,
        total: 0,
        speed: '',
        ...existing,
        ...updates,
        lastUpdate: Date.now(),
      };

      if (typeof updates?.lingerMs === 'number' && updates.lingerMs > 0) {
        candidate.lingerUntil = Date.now() + updates.lingerMs;
      }

      if (isStaleDownloadEntry(candidate)) {
        if (looksExplicitCancelOrFail(candidate.status)) {
          delete downloads[downloadId];
          await persistDownloadState({ ...state, downloads });
          return;
        }

        const lingerMs = (typeof updates?.lingerMs === 'number' && updates.lingerMs > 0)
          ? updates.lingerMs
          : defaultLingerMs;
        candidate.isCompleted = true;
        candidate.lingerUntil = Date.now() + lingerMs;
        downloads[downloadId] = candidate;
        await persistDownloadState({ ...state, downloads });
        return;
      }

      downloads[downloadId] = candidate;
      await persistDownloadState({ ...state, downloads });
    } catch (error) {
      logger?.error?.('Failed to update global download state:', error);
    }
  }

  async function removeFromGlobalDownloadState(downloadId) {
    try {
      const state = await getPersistedDownloadState();
      const downloads = pruneDownloadEntries(state.downloads);
      if (downloads && downloads[downloadId]) {
        delete downloads[downloadId];
        await persistDownloadState({ ...state, downloads });
        logger?.info?.(`🌐 Removed from global state: ${downloadId}`);
      }
    } catch (error) {
      logger?.error?.('Failed to remove from global download state:', error);
    }
  }

  return {
    getPersistedDownloadState,
    persistDownloadState,
    updateGlobalDownloadState,
    removeFromGlobalDownloadState,
    pruneDownloadEntries,
  };
}

export { createDownloadStateStore };
