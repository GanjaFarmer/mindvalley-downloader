import { cleanDownloadUrl, sanitizeFilename } from '../../modules/youtube/utils.js';
import { YouTubeSignatureDecryptor } from '../../modules/youtube/signature.js';
import { SABRDownloadManager } from '../../modules/youtube/sabr.js';
import { logDebug } from '../../log.js';

export async function downloadVideo(url, videoInfo = null, selectedQualityIndex = null) {
  const downloadId = this.utils.currentDownloadId || `youtube_${Date.now()}`;
  this.utils.sendProgressToPopup(5, 'Preparing YouTube download...', '', downloadId);
  let info = videoInfo;
  if (!info || !info.formats) {
    this.utils.sendProgressToPopup(8, 'Extracting formats...', '', downloadId);
    info = await this.client.extract(url);
  }
  logDebug('[YT] Handler: formats available:', Array.isArray(info.formats) ? info.formats.length : 0);
  if (Array.isArray(info.formats)) {
    const counts = info.formats.reduce((acc, f) => {
      if (f.hasVideo && f.hasAudio) acc.av++;
      else if (f.hasVideo) acc.v++;
      else if (f.hasAudio) acc.a++;
      return acc;
    }, { av:0, v:0, a:0 });
    logDebug('[YT] Handler: format counts', counts);
  }
  // Pick format
  let format;
  const explicitFormat = videoInfo?.selectedFormat || null;
  if (explicitFormat && (explicitFormat.url || explicitFormat.itag)) {
    const match = info.formats.find(
      (fmt) => fmt?.url === explicitFormat.url || (explicitFormat.itag && fmt?.itag === explicitFormat.itag)
    );
    format = match || explicitFormat;
  } else if (selectedQualityIndex != null && info.formats[selectedQualityIndex]) {
    format = info.formats[selectedQualityIndex];
    logDebug('[YT] Handler: selected quality index', selectedQualityIndex, {
      itag: format?.itag, av: `${format?.hasVideo?'V':''}${format?.hasAudio?'A':''}`, c: format?.container, q: format?.qualityLabel
    });
  } else {
    // Prefer combined AV
    format = info.formats.find(f => f.hasVideo && f.hasAudio) || null;
  }

  const baseName = sanitizeFilename(info.title);

  const hasVideo = format?.hasVideo ?? true;
  const hasAudio = format?.hasAudio ?? (format?.format_type === 'mp4');
  if (format && hasVideo && hasAudio) {
    // Direct file download via chrome.downloads (DNR adds Origin/Referer).
    const dlUrl = cleanDownloadUrl(format.url);
    let transformedUrl = dlUrl;
    try {
      const sig = new YouTubeSignatureDecryptor();
      transformedUrl = await sig.transformNUrl(dlUrl, this.client?.lastJsUrl || '');
    } catch (_) {}

    try {
      await this.utils.downloadFile(
        transformedUrl,
        `${baseName}.${format.container || 'mp4'}`,
        downloadId
      );
      return;
    } catch (e) {
      console.warn('[YT] Direct download failed', e?.message);
      // Prefer HLS/SABR fallback over raw browser download to avoid .txt/403
      if (info.hlsManifestUrl) {
        logDebug('[YT] Falling back to HLS after direct download failure');
        await this.downloadViaHls(info, downloadId, baseName);
        return;
      }
      if (info.sabrStreamingUrl) {
        logDebug('[YT] Falling back to SABR after direct download failure');
        const sabr = new SABRDownloadManager(this.utils);
        await sabr.download(info.id, info.sabrStreamingUrl, baseName, { visitorData: info.visitorData }, downloadId);
        return;
      }
      // Last resort: progressive fetch
      await this.downloadProgressiveViaFetch(
        transformedUrl,
        `${baseName}.${format.container || 'mp4'}`,
        downloadId
      );
      return;
    }
  }

  // Separate A/V: pick best mp4 video + m4a audio
  let pickVideo = info.formats.find(f => f.hasVideo && !f.hasAudio && (f.container||'').includes('mp4'))
    || info.formats.find(f => f.hasVideo && !f.hasAudio);
  let pickAudio = info.formats.find(f => !f.hasVideo && f.hasAudio && ((f.container||'').includes('m4a') || (f.mimeType||'').includes('audio/mp4')))
    || info.formats.find(f => !f.hasVideo && f.hasAudio);
  logDebug('[YT] Handler: picked V/A', {
    v: pickVideo ? { itag: pickVideo.itag, q: pickVideo.qualityLabel, c: pickVideo.container } : null,
    a: pickAudio ? { itag: pickAudio.itag, c: pickAudio.container } : null
  });
  if (!pickVideo || !pickAudio) {
    // Fallback: Prefer HLS if available
    if (info.hlsManifestUrl) {
      logDebug('[YT] Handler: Falling back to HLS manifest');
      await this.downloadViaHls(info, downloadId, baseName);
      return;
    }
    // Try SABR URL as regular if present
    if (info.sabrStreamingUrl) {
      logDebug('[YT] Handler: Using SABR UMP pipeline');
      try {
        const sabr = new SABRDownloadManager(this.utils);
        await sabr.download(info.id, info.sabrStreamingUrl, baseName, { visitorData: info.visitorData }, downloadId);
        return;
      } catch (e) {
        console.warn('[YT] SABR UMP pipeline failed', e?.message);
      }
    }
    // Broader fallback: take any first video-only and audio-only
    pickVideo = pickVideo || info.formats.find(f => f.hasVideo && !f.hasAudio);
    pickAudio = pickAudio || info.formats.find(f => !f.hasVideo && f.hasAudio);
    if (!pickVideo || !pickAudio) {
      console.error('[YT] Handler: No suitable A/V formats and no HLS. Formats sample:', (info.formats||[]).slice(0,5));
      throw new Error('Could not find suitable A/V formats');
    }
  }

  await this.downloadAndMergeAV(downloadId, baseName, pickVideo, pickAudio, info);
}

export async function downloadAndMergeAV(downloadId, baseName, videoFmt, audioFmt, info) {
  const segmentsKey = `${downloadId}_segments`;
  const CHUNK = 8 * 1024 * 1024; // 8MB
  this.utils.sendProgressToPopup(20, `Fetching video stream (${videoFmt.qualityLabel||videoFmt.height||''})...`, '', downloadId);

  const videoMeta = await this.downloadStreamAsChunks(videoFmt.url, segmentsKey, 0, 'video', videoFmt.mimeType || 'video/mp4', CHUNK, downloadId, 20, 55);
  this.utils.sendProgressToPopup(60, `Fetching audio stream...`, '', downloadId);
  const audioMeta = await this.downloadStreamAsChunks(audioFmt.url, segmentsKey, videoMeta.count, 'audio', audioFmt.mimeType || 'audio/mp4', CHUNK, downloadId, 60, 90);

  // Merge via offscreen FastStream
  const totalSegments = videoMeta.count + audioMeta.count;
  const requestId = `${downloadId}_merge`;
  const fileName = `${baseName}.mp4`;
  await this.utils.queueOffscreenProcessing(async () => {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { cleanup(); reject(new Error('Offscreen timeout')); }, 300000);
      const cleanup = () => {
        clearTimeout(timeout);
        try { chrome.runtime.onMessage.removeListener(listener); } catch {}
      };
      const listener = (msg) => {
        if (msg?.type === 'MERGE_SEGMENTS_RESPONSE' && msg.requestId === requestId) {
          cleanup();
          if (msg.success) resolve(msg); else reject(new Error(msg.error?.message||'merge failed'));
        }
      };
      chrome.runtime.onMessage.addListener(listener);
      chrome.runtime.sendMessage({
        type: 'MERGE_SEPARATE_AV_FASTSTREAM',
        requestId,
        segmentsKey,
        fileName,
        totalSegments,
        videoCount: videoMeta.count,
        audioCount: audioMeta.count,
        totalDuration: info.duration,
        isDashStream: true,
        streamFormat: 'fmp4',
        sourceUrl: videoFmt.url,
        manifestContent: null,
      }).catch(() => {});
    });
  });
  this.utils.sendProgressToPopup(95, 'Finalizing...', '', downloadId);
  this.utils.sendProgressToPopup(100, 'Download ready in browser', '', downloadId);
}

export async function downloadProgressiveViaFetch(url, fileName, downloadId) {
  // Transform n param just in case
  try {
    const sig = new YouTubeSignatureDecryptor();
    url = await sig.transformNUrl(url, this.client?.lastJsUrl || '');
  } catch {}

  // Probe length
  let total = 0;
  try {
    const head = await fetch(url, { method: 'HEAD', cache: 'no-store' });
    if (head.ok) total = parseInt(head.headers.get('content-length') || '0');
  } catch {}

  const CHUNK = 8 * 1024 * 1024;
  let start = 0;
  const parts = [];
  while (total === 0 || start < total) {
    const end = total ? Math.min(start + CHUNK - 1, total - 1) : start + CHUNK - 1;
    const resp = await fetch(url, { headers: { Range: `bytes=${start}-${end}` }, cache: 'no-store' });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const buf = new Uint8Array(await resp.arrayBuffer());
    parts.push(buf);
    start = end + 1;
    const downloaded = total ? Math.min(start, total) : start;
    const pct = total ? Math.round((downloaded / total) * 80) + 15 : 50;
    this.utils.sendProgressToPopup(Math.min(pct, 95), `Downloading ${((downloaded/1024/1024)|0)}MB...`, '', downloadId);
    if (total === 0 && buf.byteLength < CHUNK) break;
  }
  const blob = new Blob(parts, { type: 'video/mp4' });
  const blobUrl = URL.createObjectURL(blob);
  this.utils.sendProgressToPopup(98, 'Saving file...', '', downloadId);
  const saveAs = (await this.utils.getDownloadSaveAs?.()) ?? true;
  await new Promise((resolve, reject) => {
    chrome.downloads.download({ url: blobUrl, filename: fileName, saveAs }, (id) => {
      const err = chrome.runtime.lastError;
      if (err || !id) {
        reject(new Error(err?.message || 'Download failed to start'));
        return;
      }
      setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch {} }, 10000);
      resolve();
    });
  });
  this.utils.sendProgressToPopup(100, 'Download started in browser', '', downloadId);
}

export async function downloadViaHls(info, downloadId, baseName) {
  try {
    this.utils.sendProgressToPopup(20, 'Fetching HLS manifest...', '', downloadId);
    const masterUrl = info.hlsManifestUrl;

    // Prepare n-parameter transformer (fixes intermittent 403s on googlevideo segments)
    const nTransformer = new YouTubeSignatureDecryptor();
    const playerJsUrl = this.client?.lastJsUrl || info.playerUrl || '';
    const nCache = new Map();
    const fixN = async (url) => {
      try {
        const u = new URL(url);
        const n = u.searchParams.get('n');
        if (!n) return u.toString();
        if (nCache.has(n)) {
          u.searchParams.set('n', nCache.get(n));
          return u.toString();
        }
        const t = await nTransformer.decryptNParam(n, playerJsUrl);
        if (t) {
          nCache.set(n, t);
          u.searchParams.set('n', t);
        }
        return u.toString();
      } catch {
        return url;
      }
    };

    // Fetch master (no special headers required in extension context)
    const masterRes = await fetch(await fixN(masterUrl));
    const master = await masterRes.text();
    // Parse master playlist variants and audio renditions
    const lines = master.split(/\r?\n/);
    const variants = [];
    const audioGroups = new Map();
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i];
      if (l.startsWith('#EXT-X-MEDIA')) {
        const typeMatch = l.match(/TYPE=([^,]+)/);
        const groupMatch = l.match(/GROUP-ID="([^"]+)"/);
        const uriMatch = l.match(/URI="([^"]+)"/);
        if (typeMatch && typeMatch[1] === 'AUDIO' && groupMatch && uriMatch) {
          const gid = groupMatch[1];
          audioGroups.set(gid, new URL(uriMatch[1], masterUrl).toString());
        }
      }
      if (l.startsWith('#EXT-X-STREAM-INF')) {
        const bw = parseInt((l.match(/BANDWIDTH=(\d+)/) || [])[1] || '0');
        const codecs = (l.match(/CODECS="([^"]+)"/) || [])[1] || '';
        const audioGroup = (l.match(/AUDIO="([^"]+)"/) || [])[1] || null;
        const hasVideoCodec = /avc1|vp9|h264|av01/i.test(codecs);
        const hasAudioCodec = /mp4a|opus|vorbis|ec-3|ac-3/i.test(codecs);
        const uri = (i + 1 < lines.length && !lines[i+1].startsWith('#')) ? new URL(lines[i+1], masterUrl).toString() : null;
        if (uri) variants.push({ uri, bw, codecs, audioGroup, hasVideoCodec, hasAudioCodec });
      }
    }
    logDebug('[HLS] variants parsed:', variants.length, 'audioGroups:', Array.from(audioGroups.keys()));
    // Pick best variant: prefer AV combined; else best video with audio group
    let selected = variants.filter(v => v.hasVideoCodec && v.hasAudioCodec).sort((a,b)=>b.bw-a.bw)[0];
    let selectedAudioUri = null;
    if (!selected) {
      selected = variants.filter(v => v.hasVideoCodec).sort((a,b)=>b.bw-a.bw)[0] || variants.sort((a,b)=>b.bw-a.bw)[0];
    }
    // Always prefer explicit audio group if present (YouTube often separates audio even if CODECS lists audio)
    if (!selectedAudioUri && selected?.audioGroup && audioGroups.has(selected.audioGroup)) {
      selectedAudioUri = audioGroups.get(selected.audioGroup);
    }
    logDebug('[HLS] selected variant details:', selected ? { bw: selected.bw, codecs: selected.codecs, audioGroup: selected.audioGroup, hasV: selected.hasVideoCodec, hasA: selected.hasAudioCodec } : null);
    logDebug('[HLS] selected audio URI:', selectedAudioUri || 'none');
    let variantUrl = selected ? selected.uri : masterUrl;
    variantUrl = await fixN(variantUrl);

    const fetchPlaylist = async (url) => {
      const fixed = await fixN(url);
      const res = await fetch(fixed);
      return await res.text();
    };
    const media = await fetchPlaylist(variantUrl);
    const mapLine = media.match(/#EXT-X-MAP:.*URI/);
    logDebug('[HLS] video playlist EXT-X-MAP present:', !!mapLine);
    const extractSegs = async (playlistText, base) => {
      const raw = [];
      const arr = playlistText.split(/\r?\n/);
      for (let i = 0; i < arr.length; i++) {
        const t = arr[i].trim();
        if (!t || t.startsWith('#')) continue;
        raw.push(new URL(t, base).toString());
      }
      const fixed = [];
      for (const u of raw) fixed.push(await fixN(u));
      return fixed;
    };
    const videoSegUrls = await extractSegs(media, variantUrl);
    logDebug('[HLS] video seg count:', videoSegUrls.length);
    if (!videoSegUrls.length) throw new Error('No HLS video segments found');
    let audioSegUrls = [];
    if (selectedAudioUri) {
      const aPl = await fetchPlaylist(selectedAudioUri);
      const aMapLine = aPl.match(/#EXT-X-MAP:.*URI/);
      logDebug('[HLS] audio playlist EXT-X-MAP present:', !!aMapLine);
      audioSegUrls = await extractSegs(aPl, await fixN(selectedAudioUri));
      // Heuristic: if variant claims combined A/V but an audio group is provided, prefer separate A/V path
      if (audioSegUrls.length === 0) {
        logDebug('[HLS] audio group provided but no audio segments found; will proceed with video-only stream');
      }
      logDebug('[HLS] audio seg count:', audioSegUrls.length);
    }
    const segmentsKey = `${downloadId}_segments`;
    const CONC = 6;
    const fetchSegs = async (urls, type, offset = 0) => {
      let done = 0; const total = urls.length; let cursor = 0;
      const worker = async () => {
        while (cursor < total) {
          const i = cursor++;
          const resp = await fetch(urls[i]);
          if (!resp.ok) throw new Error(`HLS ${type} seg HTTP ${resp.status}`);
          const buf = new Uint8Array(await resp.arrayBuffer());
          const mtype = type==='audio' ? 'audio/mp4' : (mapLine ? 'video/mp4' : 'video/mp2t');
          await this.utils.set(`${segmentsKey}_${offset + i}`, { data: buf, segmentType: type, segmentIndex: i, mimeType: mtype });
          done++;
          const totalAll = videoSegUrls.length + audioSegUrls.length;
          const curAll = type==='video' ? done : (videoSegUrls.length + done);
          const pct = 20 + Math.round((curAll/Math.max(1,totalAll))*60);
          this.utils.sendProgressToPopup(Math.min(pct, 84), `Downloading HLS ${type} ${done}/${total}...`, '', downloadId);
        }
      };
      await Promise.all(new Array(Math.min(CONC, total)).fill(0).map(worker));
      return total;
    };
    const vCount = await fetchSegs(videoSegUrls, 'video', 0);
    let aCount = 0; if (audioSegUrls.length) aCount = await fetchSegs(audioSegUrls, 'audio', vCount);
    this.utils.sendProgressToPopup(85, 'Merging HLS segments...', '', downloadId);
    const requestId = `${downloadId}_merge_hls`; const fileName = `${baseName}.mp4`;
    await this.utils.queueOffscreenProcessing(async () => new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { cleanup(); reject(new Error('Offscreen timeout')); }, 300000);
      const cleanup = () => { clearTimeout(timeout); try { chrome.runtime.onMessage.removeListener(listener); } catch {} };
      const listener = (msg) => { if (msg?.type === 'MERGE_SEGMENTS_RESPONSE' && msg.requestId === requestId) { cleanup(); return msg.success ? resolve(msg) : reject(new Error(msg.error?.message||'merge failed')); } };
      chrome.runtime.onMessage.addListener(listener);
      const totalSegs = vCount + aCount;
      logDebug('[HLS] sending merge message:', { totalSegs, vCount, aCount, requestId, fileName });
      const streamFormat = mapLine ? 'hls_fmp4' : 'hls_ts';
      chrome.runtime.sendMessage({ type: audioSegUrls.length ? 'MERGE_SEPARATE_AV_FASTSTREAM' : 'MERGE_SEGMENTS_FASTSTREAM', requestId, segmentsKey, fileName, totalSegments: totalSegs, videoCount: vCount, audioCount: aCount, totalDuration: info.duration, isDashStream: false, streamFormat, sourceUrl: variantUrl, manifestContent: media }).catch(() => {});
    }));
    this.utils.sendProgressToPopup(100, 'Download ready in browser', '', downloadId);
  } catch (e) {
    this.utils.sendDownloadError(`HLS fallback failed: ${e?.message}`);
    throw e;
  }
}

export async function downloadStreamAsChunks(url, segmentsKey, startIndex, segmentType, mimeType, chunkSize, downloadId, pStart, pEnd) {
  let total = 0;
  try {
    const head = await fetch(url, { method: 'HEAD' });
    if (head.ok) {
      total = parseInt(head.headers.get('content-length') || '0');
    } else {
      console.warn('[YT] HEAD not ok for', segmentType, head.status);
    }
    if (!total) {
      // Fallback: GET 0-0 to read content-range
      const probe = await fetch(url, { headers: { Range: 'bytes=0-0' } });
      const cr = probe.headers.get('content-range');
      const m = cr && cr.match(/\/(\d+)$/);
      if (m) total = parseInt(m[1]);
    }
  } catch (e) {
    console.warn('[YT] HEAD/Range probe failed for', segmentType, e?.message);
  }
  logDebug('[YT] Range meta', { segmentType, total });
  let start = 0, idx = startIndex, bytes = 0;
  const update = () => {
    const pct = pStart + Math.round(((bytes / Math.max(1,total)) * (pEnd - pStart)));
    this.utils.sendProgressToPopup(pct, `Downloading ${segmentType}...`, '', downloadId);
  };
  update();
  while (total === 0 || start < total) {
    const end = total ? Math.min(start + chunkSize - 1, total - 1) : start + chunkSize - 1;
    const resp = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
    if (!resp.ok) throw new Error(`${segmentType} chunk HTTP ${resp.status}`);
    const buf = new Uint8Array(await resp.arrayBuffer());
    await this.utils.set(`${segmentsKey}_${idx}`, { data: buf, segmentType, segmentIndex: idx - startIndex, mimeType });
    bytes += buf.byteLength;
    start = end + 1;
    idx++;
    update();
    if (total === 0 && buf.byteLength < chunkSize) break; // unknown length but stream ended
  }
  return { count: idx - startIndex };
}
