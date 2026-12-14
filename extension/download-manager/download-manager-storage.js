export async function initStorageSync(state) {
  await loadFromStorage(state);

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && changes[state.storageKey] && !state.syncInProgress) {
        loadFromStorage(state, true);
      }
    });
  }
}

export async function loadFromStorage(state, emitEvents = true) {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage) {
      return;
    }

    const result = await chrome.storage.local.get([state.storageKey]);
    const storedState = result[state.storageKey];

    if (storedState && storedState.downloads) {
      const prevMap = new Map(state.activeDownloads);

      const filteredDownloads = {};
      const now = Date.now();
      const lingerMs = (state.config?.behavior?.lingerAfterCompleteMs ?? 2000);
      const lingerIds = new Set();
      try {
        for (const [id, info] of Object.entries(storedState.downloads || {})) {
          const statusStr = String(info?.status || '').toLowerCase();
          const isTerminated = (info?.isCompleted === true) || (info?.isCancelled === true) || (typeof info?.progress === 'number' && info.progress >= 100) || /failed|error|interrupted/.test(statusStr);
          if (!isTerminated) continue;
          const until = typeof info?.lingerUntil === 'number' ? info.lingerUntil : 0;
          if (until && now < until) {
            lingerIds.add(id);
          }
        }
      } catch (_) {}

      Object.entries(storedState.downloads).forEach(([id, info]) => {
        const statusStr = (info.status || '').toLowerCase();
        const isCancelled = info.isCancelled || statusStr.includes('cancelled') || statusStr.includes('canceled');
        const isFailed = statusStr.includes('failed') || statusStr.includes('error') || statusStr.includes('interrupted');
        const isCompleted = !!info.isCompleted || (info.progress >= 100);
        if (isCancelled || isFailed || isCompleted) {
          return;
        }

        const prev = prevMap.get(id);
        const isFresher = !prev ||
          (typeof info.lastUpdate === 'number' && typeof prev.lastUpdate === 'number' && info.lastUpdate >= prev.lastUpdate) ||
          ((info.progress || 0) >= (prev.progress || 0));

        if (!prev) {
          state.activeDownloads.set(id, info);
          filteredDownloads[id] = info;
          if (emitEvents) state.emit('downloadAdded', id, info);
        } else if (isFresher) {
          state.activeDownloads.set(id, { ...prev, ...info });
          filteredDownloads[id] = { ...prev, ...info };
          if (emitEvents) state.emit('downloadUpdated', id, state.activeDownloads.get(id), prev);
        } else {
          filteredDownloads[id] = prev;
        }
      });

      const newIds = new Set(Object.keys(filteredDownloads));
      for (const [prevId, prevInfo] of prevMap.entries()) {
        if (!newIds.has(prevId)) {
          if (lingerIds.has(prevId)) {
            continue;
          }
          state.activeDownloads.delete(prevId);
          if (emitEvents) state.emit('downloadRemoved', prevId, prevInfo);
        }
      }

      state.isCollapsed = storedState.isCollapsed || false;

      if (emitEvents) state.emit('stateChanged');
    }
  } catch (error) {
    console.error('Failed to load state from storage:', error);
  }
}

export async function saveToStorage(state) {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage) {
      return;
    }
    if (!state.isStorageLeader) {
      return;
    }

    state.syncInProgress = true;

    const downloadsObj = {};
    state.activeDownloads.forEach((info, id) => {
      downloadsObj[id] = info;
    });

    const stateToStore = {
      downloads: downloadsObj,
      isCollapsed: state.isCollapsed,
      lastUpdate: Date.now()
    };

    await chrome.storage.local.set({ [state.storageKey]: stateToStore });

    setTimeout(() => {
      state.syncInProgress = false;
    }, 100);

  } catch (error) {
    console.error('Failed to save state to storage:', error);
    state.syncInProgress = false;
  }
}

export async function persistCollapsedOnly(state) {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage) return;
    state.syncInProgress = true;
    const result = await chrome.storage.local.get([state.storageKey]);
    const current = result[state.storageKey] || { downloads: {} };
    await chrome.storage.local.set({ [state.storageKey]: {
      downloads: current.downloads || {},
      isCollapsed: state.isCollapsed,
      lastUpdate: Date.now()
    }});
    setTimeout(() => { state.syncInProgress = false; }, 100);
  } catch (e) {
    console.error('Failed to persist collapsed state:', e);
    state.syncInProgress = false;
  }
}
