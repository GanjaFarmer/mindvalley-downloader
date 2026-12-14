import { logDebug } from '../log.js';
import { LoomHandler } from './loom-handler.js';
import { getBestThumbnail, isAuthenticated, getOAuthToken } from './vimeo/vimeo-auth.js';
import {
  extractVideoInfoFromPage,
  extractVideoInfoFromPageHtml,
  extractVideoInfoFromOnDemandPage,
  extractVideoInfoFromReviewPage,
  extractVideoInfoFromEventPage
} from './vimeo/vimeo-extract-page.js';
import {
  extractVideoInfoFromAPI,
  extractVideoInfoFromConfig,
  extractVideoInfoFromThirdPartyEmbed
} from './vimeo/vimeo-extract-api.js';
import { extractInfo } from './vimeo/vimeo-extract-info.js';
import {
  downloadVideo,
  downloadFromAPI,
  downloadFromConfig,
  downloadFromVideoElement,
  downloadFromThirdPartyEmbed,
  downloadFromPlaylistJson
} from './vimeo/vimeo-download.js';
import {
  downloadHLSVideoWithSeparateAudio,
  parseM3U8,
  downloadHLSVideo
} from './vimeo/vimeo-hls-core.js';
import { downloadHLSSegments } from './vimeo/vimeo-hls-segments.js';
import {
  getVideoInfo,
  getAuthStatus,
  findEmbed,
  extractVideoInfo
} from './vimeo/vimeo-messages.js';

// =================================================================================
// VIMEO HANDLER - COMPLETE IMPLEMENTATION
// =================================================================================

// Global debug log that should always show when file is loaded

logDebug("VIMEO HANDLER FILE LOADED WITH FMP4 TESTING CODE");

export class VimeoHandler {
  constructor(utils) {
    this.utils = utils;
    this.loomHandler = new LoomHandler(utils);

    // Testing configuration for format forcing - SINGLE SOURCE OF TRUTH
    this.TESTING_CONFIG = {
      FORCE_FMP4_FORMAT: false, // Set to true to force sf=fmp4 for testing
    };

    // Debug: Always log when handler is created
    logDebug(
      `VIMEO HANDLER CREATED - FORCE_FMP4_FORMAT: ${this.TESTING_CONFIG.FORCE_FMP4_FORMAT}`
    );

    this.CLIENT_CONFIG = {
      CACHE_KEY: null,
      CACHE_ONLY: false,
      VIEWER_JWT: true,
      REQUIRES_AUTH: true,
      USER_AGENT: null,
      VIDEOS_FIELDS: [
        "config_url",
        "created_time",
        "description",
        "license",
        "metadata.connections.comments.total",
        "metadata.connections.likes.total",
        "release_time",
        "stats.plays",
      ],
    };
    this.CLIENT_HEADERS = {
      Accept: "application/vnd.vimeo.*+json; version=3.4.10",
      "Accept-Language": "en",
    };

    const bind = (fn) => (typeof fn === 'function' ? fn.bind(this) : fn);

    this.getBestThumbnail = bind(getBestThumbnail);
    this.isAuthenticated = bind(isAuthenticated);
    this.getOAuthToken = bind(getOAuthToken);
    this.extractVideoInfoFromPage = bind(extractVideoInfoFromPage);
    this.extractVideoInfoFromPageHtml = bind(extractVideoInfoFromPageHtml);
    this.extractVideoInfoFromOnDemandPage = bind(extractVideoInfoFromOnDemandPage);
    this.extractVideoInfoFromReviewPage = bind(extractVideoInfoFromReviewPage);
    this.extractVideoInfoFromEventPage = bind(extractVideoInfoFromEventPage);
    this.extractVideoInfoFromAPI = bind(extractVideoInfoFromAPI);
    this.extractVideoInfoFromConfig = bind(extractVideoInfoFromConfig);
    this.extractVideoInfoFromThirdPartyEmbed = bind(extractVideoInfoFromThirdPartyEmbed);
    this.extractInfo = bind(extractInfo);
    this.downloadVideo = bind(downloadVideo);
    this.downloadFromAPI = bind(downloadFromAPI);
    this.downloadFromConfig = bind(downloadFromConfig);
    this.downloadFromVideoElement = bind(downloadFromVideoElement);
    this.downloadFromThirdPartyEmbed = bind(downloadFromThirdPartyEmbed);
    this.downloadFromPlaylistJson = bind(downloadFromPlaylistJson);
    this.downloadHLSVideoWithSeparateAudio = bind(downloadHLSVideoWithSeparateAudio);
    this.parseM3U8 = bind(parseM3U8);
    this.downloadHLSVideo = bind(downloadHLSVideo);
    this.downloadHLSSegments = bind(downloadHLSSegments);
    this.getVideoInfo = bind(getVideoInfo);
    this.getAuthStatus = bind(getAuthStatus);
    this.findEmbed = bind(findEmbed);
    this.extractVideoInfo = bind(extractVideoInfo);
  }
}
