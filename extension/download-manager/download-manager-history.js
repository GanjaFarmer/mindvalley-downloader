export function markRecentlyCompleted(state, downloadId) {
  pruneCompletedHistory(state);
  state.completedHistory.set(downloadId, Date.now());
}

export function wasRecentlyCompleted(state, downloadId) {
  pruneCompletedHistory(state);
  return state.completedHistory.has(downloadId);
}

export function pruneCompletedHistory(state) {
  const now = Date.now();
  const ttl = 60 * 1000; // 1 minute
  for (const [id, ts] of state.completedHistory.entries()) {
    if (now - ts > ttl) {
      state.completedHistory.delete(id);
    }
  }
}
