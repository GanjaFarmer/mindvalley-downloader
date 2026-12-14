import { findSkoolNativeVideo } from './skool/skool-native.js';
import { initSkoolOverlay, attachSkoolDownloadButtons } from './skool/skool-overlay.js';

initSkoolOverlay();

export { findSkoolNativeVideo, attachSkoolDownloadButtons };
export {
  extractSkoolPagePropsData,
  parseSkoolPropsForVideo,
  findAllSkoolNativeVideos,
  isSkoolDomain,
} from './skool-detector.js';
