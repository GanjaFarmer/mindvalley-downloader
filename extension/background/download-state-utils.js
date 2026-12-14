export function createDownloadStatePruner({
  getPersistedDownloadState,
  persistDownloadState,
  pruneDownloadEntries,
  logger,
}) {
  async function pruneGlobalDownloadStateNow() {
    try {
      const state = await getPersistedDownloadState();
      const prunedDownloads = pruneDownloadEntries(state.downloads);
      const changed =
        Object.keys(prunedDownloads).length !== Object.keys(state.downloads || {}).length;
      if (changed) {
        await persistDownloadState({
          ...state,
          downloads: prunedDownloads,
        });
        logger.info(
          `🧹 Pruned stale download entries from storage (kept ${Object.keys(prunedDownloads).length})`
        );
      }
    } catch (e) {
      logger.warn("⚠️ Failed to prune global download state on startup:", e?.message || e);
    }
  }

  return { pruneGlobalDownloadStateNow };
}
