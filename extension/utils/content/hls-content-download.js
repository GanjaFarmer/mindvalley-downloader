import { authenticatedFetch } from './authenticated-fetch.js';

const DB_NAME = "SerpVideoDownloaderDB";
const STORE_NAME = "fileStore";
const DB_VERSION = 1;

function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = (event) => {
      resolve(event.target.result);
    };

    request.onerror = (event) => {
      reject(event.target.error);
    };
  });
}

async function setSegment(key, value) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readwrite");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.put(value, key);

    transaction.oncomplete = () => {
      resolve(true);
    };

    transaction.onerror = (event) => {
      reject(event.target.error);
    };

    request.onerror = (event) => {
      reject(event.target.error);
    };
  });
}

async function getSegment(key) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE_NAME, "readonly");
    const store = transaction.objectStore(STORE_NAME);
    const request = store.get(key);
    request.onsuccess = (event) => resolve(event.target.result);
    request.onerror = (event) => reject(event.target.error);
  });
}

async function verifyAllSegments(downloadId, totalSegments, segmentKeyPrefix) {
  console.error(
    `🔍🔍 VERIFY FUNCTION CALLED: ${totalSegments} segments, downloadId: ${downloadId}`
  );

  for (let i = 0; i < totalSegments; i++) {
    const segmentKey = `${segmentKeyPrefix}_${downloadId}_${i}`;

    if (i < 5) {
      console.error(`🔍 Checking segment ${i} with key: ${segmentKey}`);
    }

    const segmentData = await getSegment(segmentKey);

    if (!segmentData) {
      console.error(
        `❌ MISSING SEGMENT ${i}: key=${segmentKey}, data=${segmentData}`
      );
      throw new Error(
        `Segment ${i} not found in storage after download (key: ${segmentKey})`
      );
    }

    if (i < 5) {
      console.error(
        `✅ Segment ${i} found: ${segmentData ? "YES" : "NO"}, size: ${
          segmentData ? segmentData.byteLength || segmentData.length : "N/A"
        }`
      );
    }
  }

  console.error(`✅ All ${totalSegments} segments verified successfully!`);
  return true;
}

class ConcurrencyLimiter {
  constructor(maxConcurrent = 20) {
    this.maxConcurrent = maxConcurrent;
    this.running = 0;
    this.queue = [];
  }

  async add(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({
        task,
        resolve,
        reject,
      });
      this.process();
    });
  }

  async process() {
    if (this.running >= this.maxConcurrent || this.queue.length === 0) {
      return;
    }

    this.running++;
    const { task, resolve, reject } = this.queue.shift();

    try {
      const result = await task();
      resolve(result);
    } catch (error) {
      reject(error);
    } finally {
      this.running--;
      this.process();
    }
  }
}

export function createHlsContentDownloader(options = {}) {
  const {
    maxConcurrent = 20,
    segmentKeyPrefix = 'hls_segment'
  } = options;
  const activeDownloads = new Map();
  const downloadLimiter = new ConcurrencyLimiter(maxConcurrent);

  async function downloadHlsVideoFromContentScript(m3u8Url, fileName) {
    console.log("🎬 Starting HLS download:", { m3u8Url: m3u8Url.substring(0, 100) + "...", fileName });

    const downloadId = `hls_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    console.log("📥 Download ID:", downloadId);

    const abortController = new AbortController();
    activeDownloads.set(downloadId, {
      status: 'starting',
      progress: 0,
      fileName: fileName,
      startTime: Date.now(),
      abortController
    });

    try {
      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: 0,
        progress: 0,
        status: "Starting download..."
      });

      console.log("📋 Step 1: Fetching M3U8 manifest...");
      const manifestResponse = await authenticatedFetch(m3u8Url, { signal: abortController.signal });
      const manifestText = await manifestResponse.text();
      console.log("✅ Manifest fetched successfully");
      console.log("📋 Manifest preview:", manifestText.substring(0, 200) + "...");

      const segmentLines = manifestText.split('\n').filter(line =>
        line && !line.startsWith('#') && line.trim().length > 0
      );

      if (segmentLines.length === 0) {
        throw new Error("No video segments found in M3U8 manifest");
      }

      console.log(`📊 Found ${segmentLines.length} video segments`);
      const totalSegments = segmentLines.length;

      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: totalSegments,
        progress: 0,
        status: `Found ${totalSegments} segments`
      });

      console.log("🎬 Step 2: Downloading video segments...");
      let completedSegments = 0;

      const segmentPromises = segmentLines.map((segmentUrl, index) => {
        return downloadLimiter.add(async () => {
          try {
            const fullSegmentUrl = segmentUrl.startsWith('http') ?
              segmentUrl :
              new URL(segmentUrl, m3u8Url).href;

            const segmentResponse = await authenticatedFetch(fullSegmentUrl, { signal: abortController.signal });
            const segmentData = await segmentResponse.arrayBuffer();

            const segmentKey = `${segmentKeyPrefix}_${downloadId}_${index}`;
            await setSegment(segmentKey, segmentData);

            completedSegments++;
            const progress = Math.round((completedSegments / totalSegments) * 100);

            console.log(`✅ Segment ${index + 1}/${totalSegments} downloaded (${progress}%)`);

            chrome.runtime.sendMessage({
              type: "showDownloadProgress",
              downloadId: downloadId,
              filename: fileName,
              downloaded: completedSegments,
              total: totalSegments,
              progress: progress,
              status: `Downloaded ${completedSegments}/${totalSegments} segments`
            });

            return segmentData;
          } catch (error) {
            console.error(`❌ Failed to download segment ${index}:`, error);
            throw error;
          }
        });
      });

      await Promise.all(segmentPromises);

      console.log("✅ All segments downloaded successfully");

      console.log("🔍 Step 3: Verifying all segments...");
      await verifyAllSegments(downloadId, totalSegments, segmentKeyPrefix);

      console.log("🔗 Step 4: Combining segments and triggering download...");

      const allSegments = [];
      for (let i = 0; i < totalSegments; i++) {
        const segmentKey = `${segmentKeyPrefix}_${downloadId}_${i}`;
        const segmentData = await getSegment(segmentKey);
        if (segmentData) {
          allSegments.push(new Uint8Array(segmentData));
        }
      }

      const totalLength = allSegments.reduce((sum, segment) => sum + segment.length, 0);
      const combinedVideo = new Uint8Array(totalLength);
      let offset = 0;

      for (const segment of allSegments) {
        combinedVideo.set(segment, offset);
        offset += segment.length;
      }

      console.log(`📁 Combined video file size: ${(combinedVideo.length / 1024 / 1024).toFixed(2)} MB`);

      const videoBlob = new Blob([combinedVideo], { type: 'video/mp4' });
      const downloadUrl = URL.createObjectURL(videoBlob);

      const downloadLink = document.createElement('a');
      downloadLink.href = downloadUrl;
      downloadLink.download = fileName || 'video.mp4';
      document.body.appendChild(downloadLink);
      downloadLink.click();
      document.body.removeChild(downloadLink);

      setTimeout(() => URL.revokeObjectURL(downloadUrl), 60000);

      console.log("🧹 Cleaning up temporary segments...");
      for (let i = 0; i < totalSegments; i++) {
        const segmentKey = `${segmentKeyPrefix}_${downloadId}_${i}`;
        try {
          const db = await openDB();
          const transaction = db.transaction(STORE_NAME, "readwrite");
          const store = transaction.objectStore(STORE_NAME);
          store.delete(segmentKey);
        } catch (error) {
          console.warn(`Warning: Could not clean up segment ${i}:`, error);
        }
      }

      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: totalSegments,
        total: totalSegments,
        progress: 100,
        status: "Download completed!"
      });

      activeDownloads.delete(downloadId);
      console.log("🎉 HLS download completed successfully!");
    } catch (error) {
      console.error("❌ HLS download failed:", error);

      const statusMsg = (error && error.name === 'AbortError') ? 'Download cancelled' : `Download failed: ${error.message}`;
      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: 0,
        progress: 0,
        status: statusMsg
      });

      activeDownloads.delete(downloadId);
      throw error;
    }
  }

  function cancelDownload(downloadId) {
    if (!downloadId) return;
    if (activeDownloads.has(downloadId)) {
      try {
        const d = activeDownloads.get(downloadId);
        d?.abortController?.abort();
      } catch (_) {}
      activeDownloads.delete(downloadId);
    }
  }

  function hasDownload(downloadId) {
    return !!downloadId && activeDownloads.has(downloadId);
  }

  return {
    startDownload: downloadHlsVideoFromContentScript,
    cancelDownload,
    hasDownload
  };
}
