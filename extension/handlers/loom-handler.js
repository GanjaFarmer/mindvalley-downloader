// =================================================================================
// LOOM HANDLER
// =================================================================================
import {
  extractInfo,
  downloadVideo,
  downloadHLS,
  downloadDASH
} from './loom/loom-core.js';
import {
  downloadDASHSegments,
  handleSimpleDashFallback,
  downloadSegmentBatches
} from './loom/loom-dash-segments.js';
import { downloadHLSSegments } from './loom/loom-hls-segments.js';
import { findEmbed, extractVideoInfo } from './loom/loom-find.js';

export class LoomHandler {
  constructor(utils) {
    this.utils = utils;

    const bind = (fn) => (typeof fn === 'function' ? fn.bind(this) : fn);

    this.extractInfo = bind(extractInfo);
    this.downloadVideo = bind(downloadVideo);
    this.downloadHLS = bind(downloadHLS);
    this.downloadDASH = bind(downloadDASH);
    this.downloadDASHSegments = bind(downloadDASHSegments);
    this.handleSimpleDashFallback = bind(handleSimpleDashFallback);
    this.downloadSegmentBatches = bind(downloadSegmentBatches);
    this.downloadHLSSegments = bind(downloadHLSSegments);
    this.findEmbed = bind(findEmbed);
    this.extractVideoInfo = bind(extractVideoInfo);
  }
}
