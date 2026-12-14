import { logDebug, logMemory } from './skool-logger.js';

export async function downloadDASH(request, sender, sendResponse) {
  try {
    const { dashUrl, fileName, isEmbedSplit, downloadId } = request;
    logDebug(`🎓 Starting DASH download for: ${fileName}`);
    logDebug(`📄 DASH URL: ${dashUrl}`);

    this.utils.sendProgressToPopup(0, "Fetching DASH manifest...", "", downloadId);

    const manifestResponse = await fetch(dashUrl);
    if (!manifestResponse.ok) {
      throw new Error(
        `Failed to fetch DASH manifest: ${manifestResponse.status}`
      );
    }

    const manifestText = await manifestResponse.text();
    logDebug(`📄 DASH Manifest length: ${manifestText.length} characters`);

    this.utils.sendProgressToPopup(5, "Parsing DASH manifest...", "", downloadId);

    const adaptationSets = this.parseXML(manifestText);
    logDebug(`🎬 Found ${adaptationSets.length} adaptation sets`);

    if (!adaptationSets.length) {
      throw new Error("No adaptation sets found in DASH manifest");
    }

    const dashUrl_obj = new URL(dashUrl);
    const baseUrl = `${dashUrl_obj.protocol}//${
      dashUrl_obj.host
    }${dashUrl_obj.pathname.substring(
      0,
      dashUrl_obj.pathname.lastIndexOf("/") + 1
    )}`;
    const query = dashUrl_obj.search;

    logDebug(`🌐 Base URL: ${baseUrl}`);
    logDebug(`🔍 Query: ${query}`);

    let audioSegments = [];
    let videoSegments = [];

    this.utils.sendProgressToPopup(0, "Extracting segments...", "", downloadId);

    for (const adaptationSet of adaptationSets) {
      logDebug(
        `🎭 Processing ${adaptationSet.contentType} adaptation set with ${adaptationSet.representations.length} representations`
      );

      const bestRepresentation = adaptationSet.representations.reduce(
        (best, current) =>
          current.bandwidth > best.bandwidth ? current : best
      );

      logDebug(
        `👑 Selected best ${adaptationSet.contentType} representation: ${bestRepresentation.bandwidth} bps`
      );

      const segments = this.extractSegments(
        bestRepresentation,
        baseUrl,
        query
      );
      logDebug(
        `📦 Extracted ${segments.length} ${adaptationSet.contentType} segments`
      );

      if (adaptationSet.contentType === "audio") {
        audioSegments = segments;
      } else if (adaptationSet.contentType === "video") {
        videoSegments = segments;
      }
    }

    logDebug(`🎵 Audio segments: ${audioSegments.length}`);
    logDebug(`🎬 Video segments: ${videoSegments.length}`);

    if (audioSegments.length === 0 && videoSegments.length === 0) {
      throw new Error("No segments found in DASH manifest");
    }

    this.utils.sendProgressToPopup(15, "Starting segment downloads...", "", downloadId);

    await this.downloadDASHSegments(
      audioSegments,
      videoSegments,
      fileName,
      isEmbedSplit,
      downloadId
    );

    if (sendResponse) {
      sendResponse({ success: true });
    }
  } catch (error) {
    console.error("❌ DASH download failed:", error);
    this.utils.sendDownloadError(`DASH Download Failed: ${error.message}`);
    const globalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      activeDownloads: Math.max(0, globalState.activeDownloads - 1),
    });
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

export function parseXML(xmlString) {
  const adaptationSetRegex =
    /<AdaptationSet[^>]*?contentType="(audio|video)"[^>]*?>(.*?)<\/AdaptationSet>/gs;
  const matches = [...xmlString.matchAll(adaptationSetRegex)];

  const adaptationSets = matches.map((match) => {
    const contentType = match[1];
    const content = match[2];

    const representationRegex =
      /<Representation[^>]*?bandwidth="(\d+)"[^>]*?>(.*?)<\/Representation>/gs;
    const representationMatches = [...content.matchAll(representationRegex)];

    const representations = representationMatches.map((repMatch) => ({
      bandwidth: parseInt(repMatch[1], 10),
      innerHTML: repMatch[2],
    }));

    return {
      contentType,
      representations,
    };
  });

  logDebug(`📋 Parsed ${adaptationSets.length} adaptation sets:`);
  adaptationSets.forEach((as, i) => {
    logDebug(
      `   ${i + 1}. ${as.contentType}: ${
        as.representations.length
      } representations`
    );
    as.representations.forEach((rep, j) => {
      logDebug(`      ${j + 1}. Bandwidth: ${rep.bandwidth}`);
    });
  });

  return adaptationSets;
}

export function extractSegments(representation, baseUrl, query) {
  const segments = [];

  const segmentTemplateRegex =
    /<SegmentTemplate[^>]*initialization="([^"]+)"[^>]*media="([^"]+)"(?:[^>]*startNumber="(\d+)")?/;
  const templateMatch = segmentTemplateRegex.exec(representation.innerHTML);

  if (templateMatch) {
    const initialization = templateMatch[1];
    const media = templateMatch[2];
    const startNumber = templateMatch[3] ? parseInt(templateMatch[3], 10) : 1;

    logDebug(
      `🔧 Template - Init: ${initialization}, Media: ${media}, Start: ${startNumber}`
    );

    const initUrl = new URL(initialization, baseUrl);
    initUrl.search = query;
    segments.push({ uri: initUrl.href });
    logDebug(`🚀 Init segment: ${initUrl.href}`);

    const segmentTimelineRegex =
      /<SegmentTimeline[^>]*>(.*?)<\/SegmentTimeline>/s;
    const timelineMatch =
      representation.innerHTML.match(segmentTimelineRegex);

    if (timelineMatch) {
      const timelineContent = timelineMatch[1];
      const sTagRegex = /<S\s*([^>]*)\/>/g;
      const sTagMatches = [...timelineContent.matchAll(sTagRegex)];

      logDebug(`⏰ Found ${sTagMatches.length} timeline entries`);

      let segmentIndex = startNumber;
      for (const sMatch of sTagMatches) {
        const attrs = sMatch[1] || "";
        const rMatch = attrs.match(/r="(\d+)"/);
        const repeatCount = rMatch ? parseInt(rMatch[1], 10) : 0;

        let segmentUrl = new URL(
          media.replace(/\$Number\$/, segmentIndex),
          baseUrl
        );
        segmentUrl.search = query;
        segments.push({ uri: segmentUrl.href });
        segmentIndex++;

        for (let i = 0; i < repeatCount; i++) {
          segmentUrl = new URL(
            media.replace(/\$Number\$/, segmentIndex),
            baseUrl
          );
          segmentUrl.search = query;
          segments.push({ uri: segmentUrl.href });
          segmentIndex++;
        }
      }
    }
  } else {
    logDebug("📦 Using SegmentURL fallback");
    const segmentRegex = /<SegmentURL[^>]*media="([^"]+)"/g;
    let match;
    while ((match = segmentRegex.exec(representation.innerHTML)) !== null) {
      const segmentUrl = new URL(match[1], baseUrl);
      segmentUrl.search = query;
      segments.push({ uri: segmentUrl.href });
    }
  }

  logDebug(`📦 Extracted ${segments.length} segments`);
  return segments;
}

