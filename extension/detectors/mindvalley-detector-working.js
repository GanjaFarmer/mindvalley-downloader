import {
  findMindvalleyNativeVideo,
  findAllMindvalleyNativeVideos,
  isMindvalleyDomain
} from "./mindvalley-detector.js";
import {
  initMindvalleyOverlay,
  attachMindvalleyDownloadButtons
} from "./mindvalley/mindvalley-overlay.js";

initMindvalleyOverlay();

export {
  findMindvalleyNativeVideo,
  attachMindvalleyDownloadButtons,
  findAllMindvalleyNativeVideos,
  isMindvalleyDomain
};

