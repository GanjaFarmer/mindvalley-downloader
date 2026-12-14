import {
  findVimeoEmbed,
  extractVimeoPageInfo,
  isVimeoDomain,
  extractVimeoEmbedInfo,
} from './vimeo/vimeo-detect.js';
import { initVimeoOverlay, attachVimeoDownloadButtons } from './vimeo/vimeo-overlay.js';

initVimeoOverlay();

export {
  findVimeoEmbed,
  extractVimeoPageInfo,
  isVimeoDomain,
  extractVimeoEmbedInfo,
  attachVimeoDownloadButtons,
};
