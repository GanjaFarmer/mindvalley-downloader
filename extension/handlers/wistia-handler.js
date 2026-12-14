// =================================================================================
// WISTIA HANDLER
// =================================================================================
import {
  enforceHttps,
  getWistiaFetchHeaders,
  getActiveTabUrl,
  fetchEmbedConfigFromPage,
  fetchEmbedConfig,
  extractInfo
} from './wistia/wistia-core.js';
import {
  downloadWithProgressTracking,
  downloadProgressiveViaFetch,
  downloadVideo
} from './wistia/wistia-download.js';
import { findEmbed, extractVideoInfo } from './wistia/wistia-find.js';

export class WistiaHandler {
  constructor(utils) {
    this.utils = utils;

    const bind = (fn) => (typeof fn === 'function' ? fn.bind(this) : fn);

    this.enforceHttps = bind(enforceHttps);
    this.getWistiaFetchHeaders = bind(getWistiaFetchHeaders);
    this.getActiveTabUrl = bind(getActiveTabUrl);
    this.fetchEmbedConfigFromPage = bind(fetchEmbedConfigFromPage);
    this.fetchEmbedConfig = bind(fetchEmbedConfig);
    this.extractInfo = bind(extractInfo);
    this.downloadWithProgressTracking = bind(downloadWithProgressTracking);
    this.downloadProgressiveViaFetch = bind(downloadProgressiveViaFetch);
    this.downloadVideo = bind(downloadVideo);
    this.findEmbed = bind(findEmbed);
    this.extractVideoInfo = bind(extractVideoInfo);
  }
}
