const formatBytes = (bytes) => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

export function populateDownloadItem(item, downloadInfo) {
  const progressPercent = Math.round(downloadInfo.progress || 0);
  const isCompleted = progressPercent >= 100 || downloadInfo.isCompleted;
  const isCancelled = downloadInfo.isCancelled ||
    downloadInfo.status?.toLowerCase().includes('cancelled') ||
    downloadInfo.status?.toLowerCase().includes('canceled');
  const isFailed = downloadInfo.status?.toLowerCase().includes('failed') ||
    downloadInfo.status?.toLowerCase().includes('error') ||
    downloadInfo.status?.toLowerCase().includes('interrupted');

  const shouldShowRemoveButton = isCompleted || isCancelled || isFailed;

  const filename = downloadInfo.filename || 'Unknown';
  const downloaded = downloadInfo.downloaded || 0;
  const total = downloadInfo.total || 0;
  const status = downloadInfo.status || 'Downloading...';

  const downloadedFormatted = formatBytes(downloaded);
  const totalFormatted = total > 0 ? formatBytes(total) : 'Unknown';
  const isSegmentDownload = downloaded === 0 && total === 0;

  item.innerHTML = `
    <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 6px;">
      <div style="flex: 1; min-width: 0;">
        <div style="font-weight: 500; color: ${shouldShowRemoveButton ? (isFailed ? '#f44336' : isCompleted ? '#4caf50' : '#ff9800') : '#fff'}; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
          ${isFailed ? '❌' : isCompleted ? '✅' : isCancelled ? '🚫' : '🎬'} ${filename}
        </div>
      </div>
${shouldShowRemoveButton ?
        `<button data-download-id="${item.id.replace('download-item-', '')}" class="remove-download-btn"
                 style="background: none; border: none; color: #ccc; font-size: 14px; cursor: pointer; padding: 2px 4px; border-radius: 2px; margin-left: 8px; flex-shrink: 0; transition: all 0.2s ease;"
                 onmouseover="this.style.background='#333'; this.style.color='#fff'"
                 onmouseout="this.style.background='none'; this.style.color='#ccc'"
                 title="Remove from list">×</button>` :
        `<button data-download-id="${item.id.replace('download-item-', '')}" class="cancel-download-btn"
                 style="background: #d32f2f; border: none; color: #fff; font-size: 10px; cursor: pointer; padding: 2px 6px; border-radius: 3px; margin-left: 8px; flex-shrink: 0; transition: all 0.2s ease; font-weight: 500;"
                 onmouseover="this.style.background='#b71c1c'"
                 onmouseout="this.style.background='#d32f2f'"
                 title="Cancel active download">STOP</button>`
      }
    </div>

    <div style="margin-bottom: 6px;">
      <div style="background: #333; border-radius: 10px; height: 4px; overflow: hidden;">
        <div style="background: ${isFailed ? '#f44336' : isCancelled ? '#ff9800' : isCompleted ? '#4caf50' : '#007acc'}; height: 100%; width: ${progressPercent}%; transition: all 0.3s ease;"></div>
      </div>
    </div>

    <div style="display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: #ccc;">
      <span>${progressPercent}%</span>
      <span style="text-align: right; flex: 1; margin-left: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
        ${isSegmentDownload ? status : `${downloadedFormatted}${total > 0 ? ` / ${totalFormatted}` : ''}`}
      </span>
    </div>
  `;
}

export function buildDownloadItemSkeleton(item, downloadId) {
  const header = document.createElement('div');
  header.style.cssText = 'display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 6px;';

  const left = document.createElement('div');
  left.style.cssText = 'flex: 1; min-width: 0;';

  const title = document.createElement('div');
  title.dataset.role = 'title';
  title.style.cssText = 'font-weight: 500; color: #fff; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
  left.appendChild(title);

  const actionBtn = document.createElement('button');
  actionBtn.dataset.role = 'action';
  actionBtn.setAttribute('data-download-id', downloadId);
  actionBtn.className = 'cancel-download-btn';
  actionBtn.textContent = 'STOP';
  actionBtn.style.cssText = 'background: #d32f2f; border: none; color: #fff; font-size: 10px; cursor: pointer; padding: 2px 6px; border-radius: 3px; margin-left: 8px; flex-shrink: 0; transition: all 0.2s ease; font-weight: 500;';
  actionBtn.onmouseover = function () { this.style.background = '#b71c1c'; };
  actionBtn.onmouseout = function () { this.style.background = '#d32f2f'; };

  header.appendChild(left);
  header.appendChild(actionBtn);

  const progressWrap = document.createElement('div');
  progressWrap.style.cssText = 'margin-bottom: 6px;';
  const progressTrack = document.createElement('div');
  progressTrack.style.cssText = 'background: #333; border-radius: 10px; height: 4px; overflow: hidden;';
  const progressFill = document.createElement('div');
  progressFill.dataset.role = 'progress-fill';
  progressFill.style.cssText = 'background: #007acc; height: 100%; width: 0%; transition: all 0.3s ease;';
  progressTrack.appendChild(progressFill);
  progressWrap.appendChild(progressTrack);

  const infoRow = document.createElement('div');
  infoRow.style.cssText = 'display: flex; justify-content: space-between; align-items: center; font-size: 11px; color: #ccc;';
  const percentSpan = document.createElement('span');
  percentSpan.dataset.role = 'percent';
  percentSpan.textContent = '0%';
  const detailsSpan = document.createElement('span');
  detailsSpan.dataset.role = 'details';
  detailsSpan.style.cssText = 'text-align: right; flex: 1; margin-left: 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
  detailsSpan.textContent = 'Starting...';
  infoRow.appendChild(percentSpan);
  infoRow.appendChild(detailsSpan);

  item.appendChild(header);
  item.appendChild(progressWrap);
  item.appendChild(infoRow);
}

export function updateDownloadItemInPlace(item, downloadInfo) {
  const progressPercent = Math.round(downloadInfo.progress || 0);
  const isCompleted = progressPercent >= 100 || downloadInfo.isCompleted;
  const isCancelled = downloadInfo.isCancelled ||
                      (downloadInfo.status?.toLowerCase?.().includes('cancelled') || downloadInfo.status?.toLowerCase?.().includes('canceled'));
  const isFailed = downloadInfo.status?.toLowerCase?.().includes('failed') ||
                   downloadInfo.status?.toLowerCase?.().includes('error') ||
                   downloadInfo.status?.toLowerCase?.().includes('interrupted');
  const shouldShowRemoveButton = isCompleted || isCancelled || isFailed;
  const filename = downloadInfo.filename || 'Unknown';
  const downloaded = downloadInfo.downloaded || 0;
  const total = downloadInfo.total || 0;
  const status = downloadInfo.status || 'Downloading...';

  const downloadedFormatted = formatBytes(downloaded);
  const totalFormatted = total > 0 ? formatBytes(total) : 'Unknown';
  const isSegmentDownload = downloaded === 0 && total === 0;

  const titleEl = item.querySelector('[data-role="title"]');
  const actionBtn = item.querySelector('[data-role="action"]');
  const fillEl = item.querySelector('[data-role="progress-fill"]');
  const percentEl = item.querySelector('[data-role="percent"]');
  const detailsEl = item.querySelector('[data-role="details"]');

  if (titleEl) {
    titleEl.style.color = shouldShowRemoveButton ? (isFailed ? '#f44336' : isCompleted ? '#4caf50' : '#ff9800') : '#fff';
    const prefix = isFailed ? '❌' : isCompleted ? '✅' : isCancelled ? '🚫' : '🎬';
    titleEl.textContent = `${prefix} ${filename}`;
  }

  if (actionBtn) {
    actionBtn.setAttribute('data-download-id', item.id.replace('download-item-', ''));
    if (shouldShowRemoveButton) {
      actionBtn.className = 'remove-download-btn';
      actionBtn.textContent = '×';
      actionBtn.title = 'Remove from list';
      actionBtn.style.background = 'none';
      actionBtn.style.color = '#ccc';
      actionBtn.style.fontSize = '14px';
      actionBtn.onmouseover = function () { this.style.background = '#333'; this.style.color = '#fff'; };
      actionBtn.onmouseout = function () { this.style.background = 'none'; this.style.color = '#ccc'; };
    } else {
      actionBtn.className = 'cancel-download-btn';
      actionBtn.textContent = 'STOP';
      actionBtn.title = 'Cancel active download';
      actionBtn.style.background = '#d32f2f';
      actionBtn.style.color = '#fff';
      actionBtn.style.fontSize = '10px';
      actionBtn.onmouseover = function () { this.style.background = '#b71c1c'; };
      actionBtn.onmouseout = function () { this.style.background = '#d32f2f'; };
    }
  }

  if (fillEl) {
    fillEl.style.width = `${progressPercent}%`;
    fillEl.style.background = isFailed ? '#f44336' : isCancelled ? '#ff9800' : isCompleted ? '#4caf50' : '#007acc';
  }

  if (percentEl) percentEl.textContent = `${progressPercent}%`;
  if (detailsEl) {
    detailsEl.textContent = isSegmentDownload ? status : `${downloadedFormatted}${total > 0 ? ` / ${totalFormatted}` : ''}`;
  }
}
