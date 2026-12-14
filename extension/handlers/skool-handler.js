// =================================================================================
// SKOOL HANDLER
// =================================================================================
import './skool/skool-logger.js';
import {
  getCurrentDownloadId,
  downloadVideo
} from './skool/skool-core.js';
import {
  downloadSegmentsDirect,
  triggerContentScriptFallback,
  downloadSegmentWithRetry
} from './skool/skool-direct-download.js';
import {
  downloadAllSegmentsViaProxy,
  backgroundFetchText,
  backgroundFetchArrayBuffer,
  downloadSegmentWithRetryBackground,
  downloadAllSegmentsInBackground,
  downloadSegmentsViaProxy,
  makeProxiedRequest
} from './skool/skool-proxy-download.js';
import {
  extractBestStreamFromMaster,
  parseM3U8Manifest
} from './skool/skool-hls-utils.js';
import {
  processSegmentsInOffscreen,
  storeSegment,
  handleProgress,
  handleReadyForProcessing,
  handleDownloadFailed
} from './skool/skool-offscreen.js';
import {
  initStreamingDownload,
  streamSegmentBatch,
  finalizeStreamingDownload,
  abortStreamingDownload,
  assembleAndSaveSkoolVideo
} from './skool/skool-streaming.js';
import {
  downloadDASH,
  parseXML,
  extractSegments,
} from './skool/skool-dash-core.js';
import {
  downloadDASHSegments,
  downloadSegmentBatches,
  mergeAudioVideo
} from './skool/skool-dash-segments.js';
import {
  concatenateSegments,
  saveBlob
} from './skool/skool-save.js';
import {
  findVideo,
  getAllVideos
} from './skool/skool-find.js';

export class SkoolHandler {
  constructor(utils) {
    this.utils = utils;

    const bind = (fn) => (typeof fn === 'function' ? fn.bind(this) : fn);

    this.getCurrentDownloadId = bind(getCurrentDownloadId);
    this.downloadVideo = bind(downloadVideo);
    this.downloadSegmentsDirect = bind(downloadSegmentsDirect);
    this.triggerContentScriptFallback = bind(triggerContentScriptFallback);
    this.downloadSegmentWithRetry = bind(downloadSegmentWithRetry);
    this.downloadAllSegmentsViaProxy = bind(downloadAllSegmentsViaProxy);
    this.backgroundFetchText = bind(backgroundFetchText);
    this.backgroundFetchArrayBuffer = bind(backgroundFetchArrayBuffer);
    this.downloadSegmentWithRetryBackground = bind(downloadSegmentWithRetryBackground);
    this.downloadAllSegmentsInBackground = bind(downloadAllSegmentsInBackground);
    this.downloadSegmentsViaProxy = bind(downloadSegmentsViaProxy);
    this.makeProxiedRequest = bind(makeProxiedRequest);
    this.extractBestStreamFromMaster = bind(extractBestStreamFromMaster);
    this.parseM3U8Manifest = bind(parseM3U8Manifest);
    this.processSegmentsInOffscreen = bind(processSegmentsInOffscreen);
    this.storeSegment = bind(storeSegment);
    this.handleProgress = bind(handleProgress);
    this.handleReadyForProcessing = bind(handleReadyForProcessing);
    this.handleDownloadFailed = bind(handleDownloadFailed);
    this.initStreamingDownload = bind(initStreamingDownload);
    this.streamSegmentBatch = bind(streamSegmentBatch);
    this.finalizeStreamingDownload = bind(finalizeStreamingDownload);
    this.abortStreamingDownload = bind(abortStreamingDownload);
    this.assembleAndSaveSkoolVideo = bind(assembleAndSaveSkoolVideo);
    this.downloadDASH = bind(downloadDASH);
    this.parseXML = bind(parseXML);
    this.extractSegments = bind(extractSegments);
    this.downloadDASHSegments = bind(downloadDASHSegments);
    this.downloadSegmentBatches = bind(downloadSegmentBatches);
    this.mergeAudioVideo = bind(mergeAudioVideo);
    this.concatenateSegments = bind(concatenateSegments);
    this.saveBlob = bind(saveBlob);
    this.findVideo = bind(findVideo);
    this.getAllVideos = bind(getAllVideos);
  }
}
