/**
 * Download Manager Integration Helper
 * 
 * This file provides a simple integration layer to use the modular download manager
 * alongside the existing legacy code without breaking changes.
 */

import { DownloadManager } from './download-manager.js';

// Configuration for the SERP Video Downloader download manager (shared across providers).
const DOWNLOAD_MANAGER_PANEL_ID = 'serp-video-download-manager';
const INTEGRATION_CONFIG = {
  ui: {
    position: 'right',
    theme: 'dark', 
    maxVisibleDownloads: 10,
    autoHideAfterComplete: 8000,
  },
  behavior: {
    autoShowOnDownload: true,
    // Auto-hide panel when no downloads remain
    autoHideWhenEmpty: true,
    maxCompletedToKeep: 3,
    enableCrossTabSync: true,
    // Background script is the single writer to chrome.storage for downloads
    storageLeader: false,
  },
  integration: {
    cssPrefix: 'serp-video',
    panelId: DOWNLOAD_MANAGER_PANEL_ID,
    zIndexBase: 2147483647,
    parentSelector: 'body',
  },
  styles: {
    primaryColor: '#007acc',
    backgroundColor: '#1b1b1b',
    textColor: '#ffffff',
    borderRadius: '8px',
    boxShadow: '0 4px 16px rgba(0,0,0,0.5)',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif',
    fontSize: '13px',
    border: '2px solid #007acc',
    headerBackground: 'linear-gradient(135deg, #333, #222)',
    headerBorder: '1px solid #444',
  },
  labels: {
    title: '📥 Downloads',
    noActiveDownloads: '(none)',
    activeDownloads: '({count} active)',
    completedDownloads: '({count} completed)',
    cancelAll: 'Cancel All',
    clearCompleted: 'Clear',
    collapse: 'Collapse',
  },
};

// Global singleton instance
let globalDownloadManagerInstance = null;
let globalCompatibilityLayer = null;

const CONTROL_EVENTS = {
  cancel: 'serpVideoDownloader:cancelDownload',
  clear: 'serpVideoDownloader:clearCompleted',
  cancelAll: 'serpVideoDownloader:cancelAll',
};

let controlEventsRegistered = false;

function requestDownloadCancel(downloadId) {
  if (!downloadId) {
    console.warn('⚠️ cancel event received without a downloadId');
    return false;
  }

  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.cancelDownload === 'function') {
    try {
      window.globalDownloadManager.cancelDownload(downloadId);
      handled = true;
    } catch (error) {
      console.error('❌ Download manager cancel failed:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'cancelDownload', downloadId })
        .catch((error) => {
          console.error('❌ Cancel request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}

function requestClearCompletedDownloads() {
  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.clearCompletedDownloads === 'function') {
    try {
      window.globalDownloadManager.clearCompletedDownloads();
      handled = true;
    } catch (error) {
      console.error('❌ Failed to clear completed downloads via manager:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'clearCompletedDownloads' })
        .catch((error) => {
          console.error('❌ clearCompletedDownloads request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}

function requestCancelAllDownloads() {
  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.cancelAllDownloads === 'function') {
    try {
      window.globalDownloadManager.cancelAllDownloads();
      handled = true;
    } catch (error) {
      console.error('❌ Download manager cancelAll failed:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'cancelAllDownloads' })
        .catch((error) => {
          console.error('❌ Cancel all request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}

function ensureControlEventsRegistered() {
  if (controlEventsRegistered) return;
  try {
    document.addEventListener(CONTROL_EVENTS.cancel, (event) => {
      try {
        requestDownloadCancel(event?.detail?.downloadId);
      } catch (error) {
        console.error('❌ Failed to process cancel event:', error);
      }
    });

    document.addEventListener(CONTROL_EVENTS.clear, () => {
      try {
        requestClearCompletedDownloads();
      } catch (error) {
        console.error('❌ Failed to process clear event:', error);
      }
    });

    document.addEventListener(CONTROL_EVENTS.cancelAll, () => {
      try {
        requestCancelAllDownloads();
      } catch (error) {
        console.error('❌ Failed to process cancel-all event:', error);
      }
    });

    controlEventsRegistered = true;
  } catch (error) {
    console.error('❌ Failed to register control event listeners:', error);
  }
}

/**
 * Clean up any duplicate download manager panels that might exist
 */
function cleanupDuplicatePanels() {
  const panels = document.querySelectorAll(`#${DOWNLOAD_MANAGER_PANEL_ID}`);
  if (panels.length > 1) {
    // Keep the first one, remove the rest
    for (let i = 1; i < panels.length; i++) {
      panels[i].remove();
    }
  }
}

/**
 * Create and initialize the modular download manager (singleton pattern)
 * @returns {DownloadManager} Initialized download manager instance
 */
export function createModularDownloadManager() {
  // Return existing instance if it exists
  if (globalDownloadManagerInstance) {
    return globalDownloadManagerInstance;
  }
  
  // Check if window already has a global download manager
  if (typeof window !== 'undefined' && window.globalDownloadManager) {
    globalDownloadManagerInstance = window.globalDownloadManager;
    return globalDownloadManagerInstance;
  }
  
  
  // Clean up any duplicate panels that might exist
  cleanupDuplicatePanels();
  
  const manager = new DownloadManager(INTEGRATION_CONFIG);
  manager.initialize();
  
  // Store globally
  globalDownloadManagerInstance = manager;
  if (typeof window !== 'undefined') {
    window.globalDownloadManager = manager;
  }
  
  return manager;
}

/**
 * Create compatibility wrapper functions for existing code
 * @param {DownloadManager} manager - The download manager instance
 * @returns {Object} Compatibility functions
 */
export function createCompatibilityLayer(manager) {
  // Legacy state sync
  const activeDownloads = new Map();
  
  // Sync state changes back to legacy map
  manager.state.on('downloadAdded', (id, info) => {
    activeDownloads.set(id, {
      filename: info.filename,
      progress: info.progress,
      status: info.status,
      downloaded: info.downloaded || 0,
      total: info.total || 0,
      lastUpdate: Date.now(),
      isCompleted: info.isCompleted,
    });
  });

  manager.state.on('downloadUpdated', (id, info) => {
    const existing = activeDownloads.get(id) || {};
    activeDownloads.set(id, {
      ...existing,
      progress: info.progress,
      status: info.status,
      downloaded: info.downloaded || existing.downloaded || 0,
      total: info.total || existing.total || 0,
      lastUpdate: Date.now(),
      isCompleted: info.isCompleted,
    });
  });

  manager.state.on('downloadRemoved', (id) => {
    activeDownloads.delete(id);
  });

  // Compatibility functions that match existing API
  return {
    // Legacy state
    activeDownloads,
    downloadManagerPanel: manager.ui.panel,
    isDownloadManagerCollapsed: manager.state.isCollapsed,
    
    // Legacy functions (now async-aware)
    showDownloadManager: () => manager.show(),
    hideDownloadManager: () => manager.hide(),
    toggleDownloadManager: () => manager.toggle(),
    showDownloadProgress: async (id, filename, downloaded, total, progress, status) => 
      await manager.showDownloadProgress(id, filename, downloaded, total, progress, status),
    hideDownloadProgress: async (id) => await manager.hideDownloadProgress(id),
    removeDownloadItem: async (id) => await manager.removeDownloadItem(id),
    cancelActiveDownload: async (id) => await manager.cancelDownload(id),
    clearCompletedDownloads: async () => await manager.clearCompletedDownloads(),
    cancelAllActiveDownloads: async () => await manager.cancelAllDownloads(),
    updateDownloadManagerHeader: () => manager.updateUI(),
    
    // Additional utilities
    formatBytes: (bytes) => {
      if (bytes === 0) return '0 B';
      const k = 1024;
      const sizes = ['B', 'KB', 'MB', 'GB'];
      const i = Math.floor(Math.log(bytes) / Math.log(k));
      return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    },
    
    // Sync external downloads (for cross-tab compatibility)
    syncDownloads: (downloads) => manager.syncDownloads(downloads),
    
    // Direct access to manager for advanced usage
    manager,
  };
}

export function ensureDownloadManagerBridge() {
  ensureControlEventsRegistered();
  const manager = createModularDownloadManager();
  if (!globalCompatibilityLayer) {
    globalCompatibilityLayer = createCompatibilityLayer(manager);
  }
  return {
    downloadManager: manager,
    compatLayer: globalCompatibilityLayer,
    panelId: DOWNLOAD_MANAGER_PANEL_ID,
    ...globalCompatibilityLayer,
  };
}

export { DOWNLOAD_MANAGER_PANEL_ID, CONTROL_EVENTS };
