import {
  buildPlaylistSegments,
  extractPlaylistTracks,
  pickBestPlaylistTrack,
  safeJsonParse,
  selectPlaylistTrack,
} from '../../background/playlist-json.js';
import { fetchJsonFromVimeoFrames } from './vimeo-frame-utils.js';

const PLAYLIST_JSON_REGEX = /(playlist|master)\.json/i;

export function isPlaylistJsonUrl(url) {
  if (!url) return false;
  return PLAYLIST_JSON_REGEX.test(String(url));
}

export async function downloadFromPlaylistJson({
  playlistUrl,
  videoInfo = {},
  selectedFormat = null,
  utils,
  loomHandler,
  downloadHLSSegments,
  downloadId = null,
} = {}) {
  if (!playlistUrl) {
    throw new Error('No playlist JSON URL provided');
  }
  if (!utils || typeof downloadHLSSegments !== 'function' || !loomHandler) {
    throw new Error('Missing dependencies for playlist JSON download');
  }

  const effectiveDownloadId = downloadId || utils.currentDownloadId;
  utils.sendProgressToPopup(5, 'Preparing Vimeo playlist...', '', effectiveDownloadId);

  let data = null;
  const tabId = videoInfo?._tabId ?? null;
  if (tabId != null) {
    try {
      data = await fetchJsonFromVimeoFrames({
        tabId,
        url: playlistUrl,
        frameUrl: videoInfo.embedUrl || null,
        videoId: videoInfo.id || null,
      });
    } catch (_) {}
  }

  if (!data) {
    const response = await fetch(playlistUrl, { credentials: 'omit' });
    if (!response.ok) {
      throw new Error(`Failed to fetch playlist JSON: ${response.status}`);
    }
    const text = await response.text();
    data = safeJsonParse(text);
  }

  if (!data) {
    throw new Error('Unable to parse playlist JSON');
  }

  const { videoTracks, audioTracks, playlistBase } = extractPlaylistTracks(data, playlistUrl);
  if (!Array.isArray(videoTracks) || videoTracks.length === 0) {
    throw new Error('Playlist JSON did not include video tracks');
  }

  const videoTrack = selectPlaylistTrack(videoTracks, selectedFormat);
  const audioTrack = pickBestPlaylistTrack(audioTracks);

  const videoSegments = buildPlaylistSegments(videoTrack, 'video', playlistBase);
  const audioSegments = audioTrack ? buildPlaylistSegments(audioTrack, 'audio', playlistBase) : [];

  if (videoTrack?.duration && !videoInfo.duration) {
    videoInfo.duration = Number(videoTrack.duration) || videoInfo.duration;
  }

  const fileName = `${utils.sanitizeFileName(videoInfo.title || 'video')}.mp4`;

  if (audioSegments.length > 0) {
    await loomHandler.downloadDASHSegments(
      audioSegments,
      videoSegments,
      fileName,
      false,
      videoInfo,
      null,
      playlistUrl,
      effectiveDownloadId
    );
    return;
  }

  await downloadHLSSegments(videoSegments, fileName);
}
