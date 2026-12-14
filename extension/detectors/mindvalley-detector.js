/**
 * Mindvalley Video Detector
 *
 * Detects Mindvalley HLS playback by watching for `main.m3u8` requests in the
 * Performance Resource Timing buffer.
 */

import {
  findMindvalleyNativeVideo,
  findAllMindvalleyNativeVideos,
  isMindvalleyDomain
} from "./mindvalley/mindvalley-native.js";

export { findMindvalleyNativeVideo, findAllMindvalleyNativeVideos, isMindvalleyDomain };

