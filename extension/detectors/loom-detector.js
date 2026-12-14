import { findLoomEmbed, findAllLoomEmbeds, isLoomDomain } from './loom/loom-detect.js';
import { initLoomOverlay, attachLoomDownloadButtons } from './loom/loom-overlay.js';

initLoomOverlay();

export { findLoomEmbed, findAllLoomEmbeds, isLoomDomain, attachLoomDownloadButtons };
