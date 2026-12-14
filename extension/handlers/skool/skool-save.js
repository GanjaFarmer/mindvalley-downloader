import { logDebug, logMemory } from './skool-logger.js';

export function concatenateSegments(segments) {
  if (!segments || segments.length === 0) {
    throw new Error("No segments to concatenate");
  }

  const totalSize = segments.reduce(
    (sum, segment) => sum + segment.byteLength,
    0
  );
  const concatenated = new Uint8Array(totalSize);

  let offset = 0;
  for (const segment of segments) {
    concatenated.set(segment, offset);
    offset += segment.byteLength;
  }

  return new Blob([concatenated]);
}

export async function saveBlob(blob, fileName, originalDownloadId = null) {
  try {
    // Route progress to the original download ID if known
    const routeId = originalDownloadId || this.getCurrentDownloadId();
    this.utils.sendProgressToPopup(95, "Saving file...", "", routeId);
    logDebug('💾 saveBlob:start', { fileName, size: blob?.size || 0, routeId });
    logMemory('saveBlob:start');

    const arrayBuffer = await blob.arrayBuffer();
    logMemory('saveBlob:after-arrayBuffer');
    const uint8Array = new Uint8Array(arrayBuffer);

    let base64String = "";
    const chunkSize = 8192;

    for (let i = 0; i < uint8Array.length; i += chunkSize) {
      const chunk = uint8Array.slice(i, i + chunkSize);
      base64String += btoa(String.fromCharCode.apply(null, chunk));

      if (i % (chunkSize * 10) === 0) {
        const progress = Math.round((i / uint8Array.length) * 100);
        this.utils.sendProgressToPopup(
          95 + progress * 0.03,
          `Converting... ${progress}%`
        );
        logMemory(`saveBlob:base64-progress:${progress}%`);
      }
    }

    const dataUrl = `data:video/mp4;base64,${base64String}`;

    const saveAs = (await this.utils.getDownloadSaveAs?.()) ?? true;
    const chromeDownloadId = await chrome.downloads.download({
      url: dataUrl,
      filename: fileName,
      saveAs,
    });

    logDebug(`✅ File download initiated with ID: ${chromeDownloadId} for file: ${fileName}`);
    logMemory('saveBlob:download-dispatched');
    
    // Register the download ID so completion can be tracked
    await chrome.runtime.sendMessage({
      action: "registerSkoolDownload", 
      downloadId: chromeDownloadId,
      parentDownloadId: originalDownloadId || this.getCurrentDownloadId()
    });
    
    logDebug(`✅ Download ${chromeDownloadId} registered for completion tracking`);
    
    // Send final progress update - download is now complete and handed off to browser
    const progressDownloadId = originalDownloadId || `dash_${fileName}`;
    this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", progressDownloadId);
    
    // Send completion notification to properly update UI and decrement active downloads
    chrome.runtime.sendMessage({
      type: "DOWNLOAD_COMPLETE_NOTIFICATION",
      fileName: fileName,
    });
  } catch (error) {
    console.error("❌ Save failed:", error?.stack || error);
    throw error;
  }
}

