import { buildDownloadItemSkeleton, updateDownloadItemInPlace } from './download-manager-ui-items.js';
import { generatePanelHTML, generatePanelStyles } from './download-manager-ui-template.js';

/**
 * Download Manager UI
 * 
 * Handles all DOM manipulation, styling, and visual aspects of the download manager.
 * This module is framework-agnostic and can work in any web environment.
 */

export class DownloadManagerUI {
  constructor(config = {}) {
    this.config = config;
    this.panel = null;
    this.elements = {}; // Cache for frequently accessed elements
    
  }

  /**
   * Create and initialize the download manager panel
   * @returns {HTMLElement} The created panel element
   */
  createPanel() {
    if (this.panel) return this.panel;

    const cssPrefix = this.config.integration?.cssPrefix || 'dm';
    const panelId = this.config.integration?.panelId || `${cssPrefix}-download-manager`;

    // Check if a panel with this ID already exists in the DOM
    const existingPanel = document.getElementById(panelId);
    if (existingPanel) {
      this.panel = existingPanel;
      // Cache elements and rebind events for the existing panel
      this.cacheElements();
      this.bindEvents();
      return this.panel;
    }

    this.panel = document.createElement('div');
    this.panel.id = panelId;
    
    this.panel.style.cssText = generatePanelStyles(this.config);
    this.panel.innerHTML = generatePanelHTML(this.config);

    // Append to configured parent
    const parent = document.querySelector(this.config.integration?.parentSelector || 'body');
    parent.appendChild(this.panel);

    // Cache important elements
    this.cacheElements();
    
    // Bind event handlers
    this.bindEvents();

    return this.panel;
  }

  /**
   * Cache frequently accessed DOM elements
   */
  cacheElements() {
    const cssPrefix = this.config.integration?.cssPrefix || 'dm';
    
    this.elements = {
      header: this.panel.querySelector(`#${cssPrefix}-download-manager-header`),
      title: this.panel.querySelector(`#${cssPrefix}-download-manager-title`),
      content: this.panel.querySelector(`#${cssPrefix}-download-manager-content`),
      downloadsList: this.panel.querySelector(`#${cssPrefix}-download-manager-content`), // Content is the downloads list
      collapseBtn: this.panel.querySelector(`#${cssPrefix}-download-manager-collapse`),
      clearBtn: this.panel.querySelector(`#${cssPrefix}-download-manager-clear`),
      cancelAllBtn: this.panel.querySelector(`#${cssPrefix}-download-manager-cancel-all`),
    };
  }

  /**
   * Bind event handlers to UI elements
   */
  bindEvents() {

    // Header click to toggle collapse (do not hide the panel)
    if (this.elements.header) {
      this.elements.header.addEventListener('click', (e) => {
        // Don't toggle if clicking on buttons
        if (e.target.tagName !== 'BUTTON') {
          this.toggleCollapsed();
        }
      });
    } else {
      console.error('❌ Header not found!');
    }

    // Collapse button (toggles content only)
    if (this.elements.collapseBtn) {
      this.elements.collapseBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggleCollapsed();
      });
    } else {
      console.error('❌ Collapse button not found!');
    }

    // Clear completed button
    const cssPrefix = this.config.integration?.cssPrefix || 'dm';
    const expectedClearId = `${cssPrefix}-download-manager-clear`;
    const expectedCancelAllId = `${cssPrefix}-download-manager-cancel-all`;
    
    if (this.elements.clearBtn) {
      this.elements.clearBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.emit('clearCompleted');
      });
    } else {
      console.error('❌ Clear button not found!');
      console.error('❌ Tried selector:', `#${expectedClearId}`);
      const actualElement = document.querySelector(`#${expectedClearId}`);
      console.error('❌ Element exists in DOM:', !!actualElement);
    }

    // Cancel all button
    if (this.elements.cancelAllBtn) {
      this.elements.cancelAllBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.emit('cancelAll');
      });
    } else {
      console.error('❌ Cancel all button not found!');
      console.error('❌ Tried selector:', `#${expectedCancelAllId}`);
      const actualElement = document.querySelector(`#${expectedCancelAllId}`);
      console.error('❌ Element exists in DOM:', !!actualElement);
    }

    // Add event delegation for dynamically created buttons
    if (this.elements.content) {
      this.elements.content.addEventListener('click', (e) => {
        const target = e.target;
        
        // Handle cancel download button
        if (target.classList.contains('cancel-download-btn')) {
          const downloadId = target.getAttribute('data-download-id');
          e.stopPropagation();
          this.emit('cancelDownload', downloadId);
        }
        
        // Handle remove download button  
        if (target.classList.contains('remove-download-btn')) {
          const downloadId = target.getAttribute('data-download-id');
          e.stopPropagation();
          e.preventDefault();
          this.emit('removeDownload', downloadId);
        }
      });
    } else {
      console.error('❌ Content element not found for event delegation!');
    }
    
  }

  /**
   * Show the download manager panel (make container visible)
   */
  showPanel() {
    if (!this.panel) this.createPanel();
    
    const position = this.config.ui?.position || 'right';
    this.panel.style.transform = 'translateX(0)';
    this.panel.style.opacity = '1';
    
    this.emit('panelShown');
  }

  /**
   * Hide the download manager panel
   */
  hidePanel() {
    if (!this.panel) return;
    
    const position = this.config.ui?.position || 'right';
    const transform = position === 'right' ? 'translateX(100%)' : 
                     position === 'left' ? 'translateX(-100%)' : 
                     'translateY(-100%)';
    
    this.panel.style.transform = transform;
    this.panel.style.opacity = '0';
    
    this.emit('panelHidden');
  }

  /**
   * Toggle collapsed state (content only)
   */
  toggleCollapsed() {
    const collapsed = !this._isCollapsed;
    this.setCollapsed(collapsed);
    this.emit('collapseToggled', collapsed);
    return collapsed;
  }

  /**
   * Apply collapsed/expanded UI (header stays, content hides)
   */
  setCollapsed(collapsed) {
    this._isCollapsed = !!collapsed;
    if (!this.elements.content) return;

    if (this._isCollapsed) {
      // Hide downloads list, keep header visible
      this.elements.content.style.display = 'none';
    } else {
      this.elements.content.style.display = 'block';
    }

    // Update collapse button icon/title
    if (this.elements.collapseBtn) {
      this.elements.collapseBtn.textContent = this._isCollapsed ? '+' : '−';
      this.elements.collapseBtn.title = this._isCollapsed ? 'Expand' : 'Collapse';
    }
  }

  /**
   * Update the panel header with current stats
   * @param {Object} stats - Download statistics
   */
  updateHeader(stats) {
    if (!this.elements.title) return;

    const labels = this.config.labels || {};
    const title = labels.title || '📥 Downloads';
    const statusText = stats.active > 0 
      ? (labels.activeDownloads || '({count} active)').replace('{count}', stats.active)
      : (labels.noActiveDownloads || '(0 active)');

    this.elements.title.textContent = `${title} ${statusText}`;

    // Update collapse button icon according to current collapsed state
    if (this.elements.collapseBtn) {
      this.elements.collapseBtn.textContent = this._isCollapsed ? '+' : '−';
      this.elements.collapseBtn.title = this._isCollapsed ? 'Expand' : 'Collapse';
    }

    // Show/hide action buttons based on state
    if (this.elements.clearBtn) {
      const hasClearable = (stats.completed > 0) || (stats.cancelled > 0) || (stats.failed > 0);
      this.elements.clearBtn.style.display = hasClearable ? 'block' : 'none';
    }

    if (this.elements.cancelAllBtn) {
      this.elements.cancelAllBtn.style.display = stats.active > 0 ? 'block' : 'none';
    }
  }

  /**
   * Create or update a download item in the UI
   * @param {string} downloadId - Download identifier
   * @param {Object} downloadInfo - Download information
   */
  updateDownloadItem(downloadId, downloadInfo) {
    if (!this.elements.downloadsList) return;

    // Use exact original logic
    let item = document.getElementById(`download-item-${downloadId}`);
    const isNewItem = !item;

    if (!item) {
      item = document.createElement('div');
      item.id = `download-item-${downloadId}`;
      item.style.cssText = `
        padding: 8px 12px;
        border-bottom: 1px solid #333;
        background: #1b1b1b;
        transition: all 0.3s ease;
        opacity: 0;
        transform: translateY(-10px);
      `;
      this.elements.downloadsList.appendChild(item);

      // Build static skeleton (prevents flicker by avoiding innerHTML replacement)
      buildDownloadItemSkeleton(item, downloadId);

      // Animate in
      requestAnimationFrame(() => {
        item.style.opacity = '1';
        item.style.transform = 'translateY(0)';
      });
    }

    // In-place update to avoid flicker
    updateDownloadItemInPlace(item, downloadInfo);
  }

  // createDownloadItem method removed - using exact original logic instead

  /**
   * Remove a download item from the UI
   * @param {string} downloadId - Download identifier
   */
  removeDownloadItem(downloadId) {
    if (!this.elements.downloadsList) return;

    
    // Check if this downloadId is already being processed to prevent double removal
    if (!this.removalInProgress) {
      this.removalInProgress = new Set();
    }
    
    if (this.removalInProgress.has(downloadId)) {
      return;
    }
    
    this.removalInProgress.add(downloadId);
    
    try {
      // Find the actual download card by its ID, not by the button's data attribute
      const item = this.elements.downloadsList.querySelector(`#download-item-${downloadId}`);
      if (item) {
        item.remove();
      } else {
      }
    } finally {
      // Clean up the tracking after a short delay to allow for any pending operations
      setTimeout(() => {
        this.removalInProgress.delete(downloadId);
      }, 100);
    }
  }

  /**
   * Truncate filename for display
   * @param {string} filename - Original filename
   * @returns {string} Truncated filename
   */
  truncateFilename(filename, maxLength = 35) {
    if (!filename || filename.length <= maxLength) return filename;
    
    const extension = filename.substring(filename.lastIndexOf('.'));
    const nameWithoutExt = filename.substring(0, filename.lastIndexOf('.'));
    const truncatedName = nameWithoutExt.substring(0, maxLength - extension.length - 3) + '...';
    
    return truncatedName + extension;
  }

  /**
   * Event system for UI interactions
   */
  on(event, callback) {
    if (!this._listeners) this._listeners = new Map();
    
    if (!this._listeners.has(event)) {
      this._listeners.set(event, new Set());
    }
    this._listeners.get(event).add(callback);
  }

  emit(event, ...args) {
    if (!this._listeners) return;
    
    const eventListeners = this._listeners.get(event);
    if (eventListeners) {
      eventListeners.forEach(callback => {
        try {
          callback(...args);
        } catch (error) {
          console.error(`🎨 Error in UI event listener for ${event}:`, error);
        }
      });
    }
  }

  /**
   * Clean up resources and remove panel
   */
  destroy() {
    if (this.panel) {
      this.panel.remove();
      this.panel = null;
    }
    
    this.elements = {};
    if (this._listeners) this._listeners.clear();
    
  }
}
