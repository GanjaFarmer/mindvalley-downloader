export function generatePanelStyles(config = {}) {
  const isSmallScreen = typeof window !== 'undefined' && window.innerWidth < 500;
  const panelWidth = isSmallScreen ? Math.min(window.innerWidth - 40, 340) : 380;
  const maxHeight = typeof window !== 'undefined' ? Math.min(window.innerHeight - 80, 500) : 500;

  return `
    position: fixed;
    top: 20px;
    right: 20px;
    width: ${panelWidth}px;
    max-height: ${maxHeight}px;
    background: #1b1b1b;
    border: 2px solid #007acc;
    border-radius: 8px;
    box-shadow: 0 4px 16px rgba(0,0,0,0.5);
    z-index: 2147483647;
    isolation: isolate;
    pointer-events: auto;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif;
    font-size: 13px;
    color: #fff;
    overflow: hidden;
    transform: translateX(100%);
    opacity: 0;
    transition: all 0.3s cubic-bezier(0.4, 0, 0.2, 1);
  `;
}

export function generatePanelHTML(config = {}) {
  const cssPrefix = config.integration?.cssPrefix || 'dm';

  const maxHeight = typeof window !== 'undefined' ? Math.min(window.innerHeight - 80, 500) : 500;

  return `
    <div id="${cssPrefix}-download-manager-header" style="
      background: linear-gradient(135deg, #333, #222);
      color: white;
      padding: 8px 12px;
      display: flex;
      justify-content: space-between;
      align-items: center;
      font-weight: bold;
      cursor: pointer;
      user-select: none;
      border-bottom: 1px solid #444;
    ">
      <div id="${cssPrefix}-download-manager-title">📥 Downloads (0 active)</div>
      <div style="display: flex; gap: 8px; align-items: center;">
        <button id="${cssPrefix}-download-manager-cancel-all" title="Cancel all active downloads" style="
          background: #d32f2f;
          border: none;
          color: white;
          padding: 4px 8px;
          border-radius: 4px;
          cursor: pointer;
          font-size: 11px;
          transition: background 0.2s ease;
          display: none;
        " onmouseover="this.style.background='#b71c1c'" onmouseout="this.style.background='#d32f2f'">Cancel All</button>
        <button id="${cssPrefix}-download-manager-clear" title="Clear completed" style="
          background: #007acc;
          border: none;
          color: white;
          padding: 4px 8px;
          border-radius: 4px;
          cursor: pointer;
          font-size: 11px;
          transition: background 0.2s ease;
        " onmouseover="this.style.background='#005a99'" onmouseout="this.style.background='#007acc'">Clear</button>
        <button id="${cssPrefix}-download-manager-collapse" title="Collapse" style="
          background: rgba(255,255,255,0.1);
          border: none;
          color: white;
          font-size: 16px;
          cursor: pointer;
          padding: 0;
          width: 20px;
          height: 20px;
          border-radius: 3px;
          transition: background 0.2s ease;
        " onmouseover="this.style.background='rgba(255,255,255,0.2)'" onmouseout="this.style.background='rgba(255,255,255,0.1)'">−</button>
      </div>
    </div>
    <div id="${cssPrefix}-download-manager-content" style="
      max-height: ${maxHeight - 50}px;
      overflow-y: auto;
      scrollbar-width: thin;
      scrollbar-color: #666 transparent;
      background: #1b1b1b;
    "></div>
    <style>
      #${cssPrefix}-download-manager-content::-webkit-scrollbar {
        width: 6px;
      }
      #${cssPrefix}-download-manager-content::-webkit-scrollbar-track {
        background: #1b1b1b;
      }
      #${cssPrefix}-download-manager-content::-webkit-scrollbar-thumb {
        background: #666;
        border-radius: 3px;
      }
      #${cssPrefix}-download-manager-content::-webkit-scrollbar-thumb:hover {
        background: #888;
      }
    </style>
  `;
}

export function generateContentStyles() {
  return '';
}
