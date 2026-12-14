export function bindUIEvents(manager) {
  manager.ui.on('panelToggled', (isVisible) => {
    manager.state.setCollapsed(!isVisible);
  });

  manager.ui.on('collapseToggled', (collapsed) => {
    manager.state.setCollapsed(collapsed);
  });

  manager.ui.on('cancelDownload', (downloadId) => {
    manager.cancelDownload(downloadId);
  });

  manager.ui.on('removeDownload', (downloadId) => {
    console.log(`🎧 Download manager received removeDownload event for:`, downloadId);
    console.log(`🎧 Stack trace from event handler:`, new Error().stack);
    manager.removeDownloadItem(downloadId);
  });

  manager.ui.on('cancelAll', () => {
    console.log('📥 cancelAll event received in download manager');
    manager.cancelAllDownloads();
  });

  manager.ui.on('clearCompleted', () => {
    console.log('📥 clearCompleted event received in download manager');
    manager.clearCompletedDownloads();
  });
}
