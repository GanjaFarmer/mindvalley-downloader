import { logDebug } from '../../log.js';

export function parseLoomDashXml(xmlString) {
  logDebug('🔍 Parsing XML content:', xmlString.substring(0, 200) + '...');

  const adaptationSetRegex =
    /<AdaptationSet[^>]*?contentType="(audio|video)"[^>]*?>(.*?)<\/AdaptationSet>/gs;
  const matches = [...xmlString.matchAll(adaptationSetRegex)];

  const adaptationSets = matches.map((match) => {
    const contentType = match[1];
    const content = match[2];

    const representationRegex =
      /<Representation[^>]*?bandwidth="(\d+)"[^>]*?>(.*?)<\/Representation>/gs;
    const repMatches = [...content.matchAll(representationRegex)];

    const representations = repMatches.map((repMatch) => ({
      bandwidth: parseInt(repMatch[1], 10),
      innerHTML: repMatch[2],
    }));

    representations.sort((a, b) => b.bandwidth - a.bandwidth);

    return {
      getAttribute: (attr) => (attr === 'contentType' ? contentType : null),
      representations,
    };
  });

  const audioAdaptationSet = adaptationSets.find(
    (set) => set.getAttribute('contentType') === 'audio'
  );
  const videoAdaptationSet = adaptationSets.find(
    (set) => set.getAttribute('contentType') === 'video'
  );

  logDebug(
    '✅ Parsed XML - Audio sets:',
    !!audioAdaptationSet,
    'Video sets:',
    !!videoAdaptationSet
  );

  return {
    MPD: {
      Period: [
        {
          AdaptationSet: [audioAdaptationSet, videoAdaptationSet].filter(Boolean),
        },
      ],
    },
  };
}

export function extractLoomDashSegments(
  representation,
  baseUrl,
  query,
  contentType = 'unknown'
) {
  const segments = [];
  if (!representation || !representation.innerHTML) return segments;

  const segmentTemplateRegex =
    /<SegmentTemplate[^>]*initialization="([^"]+)"[^>]*media="([^"]+)"(?:[^>]*startNumber="(\d+)")?/;
  const templateMatch = segmentTemplateRegex.exec(representation.innerHTML);

  if (templateMatch) {
    const initialization = templateMatch[1];
    const media = templateMatch[2];
    const startNumber = templateMatch[3] ? parseInt(templateMatch[3], 10) : 1;

    const initUrl = new URL(initialization, baseUrl);
    initUrl.search = query;
    segments.push({
      uri: initUrl.href,
      isInitSegment: true,
      segmentType: contentType,
      segmentIndex: -1,
    });

    const segmentTimelineRegex =
      /<SegmentTimeline[^>]*>(.*?)<\/SegmentTimeline>/s;
    const timelineMatch = representation.innerHTML.match(segmentTimelineRegex);

    if (timelineMatch) {
      const timelineContent = timelineMatch[1];
      const sTagRegex = /<S\s*([^>]*?)(?:\s*\/>|>[^<]*<\/S>)/g;
      const sTagMatches = [...timelineContent.matchAll(sTagRegex)];

      let segmentIndex = startNumber;
      for (const sMatch of sTagMatches) {
        const attrs = sMatch[1] || '';
        const rMatch = attrs.match(/r="(\d+)"/);
        const repeatCount = rMatch ? parseInt(rMatch[1], 10) : 0;

        let segmentUrl = new URL(
          media.replace(/\$Number\$/, segmentIndex),
          baseUrl
        );
        segmentUrl.search = query;
        segments.push({
          uri: segmentUrl.href,
          isInitSegment: false,
          segmentType: contentType,
          segmentIndex: segmentIndex - startNumber,
        });
        segmentIndex += 1;

        for (let i = 0; i < repeatCount; i += 1) {
          segmentUrl = new URL(
            media.replace(/\$Number\$/, segmentIndex),
            baseUrl
          );
          segmentUrl.search = query;
          segments.push({
            uri: segmentUrl.href,
            isInitSegment: false,
            segmentType: contentType,
            segmentIndex: segmentIndex - startNumber,
          });
          segmentIndex += 1;
        }
      }
    }
  } else {
    const segmentRegex = /<SegmentURL[^>]*media="([^"]+)"/g;
    let match;
    while ((match = segmentRegex.exec(representation.innerHTML)) !== null) {
      const segmentUrl = new URL(match[1], baseUrl);
      segmentUrl.search = query;
      segments.push({ uri: segmentUrl.href });
    }
  }

  return segments;
}

export async function downloadLoomDash({
  dashUrl,
  fileName,
  isEmbedUrl,
  videoInfo,
  downloadId,
  utils,
  downloadDASHSegments,
}) {
  logDebug('📺 DASH stream detected. Processing manifest...');

  const response = await fetch(dashUrl);
  if (!response.ok) {
    throw new Error(`Failed to fetch DASH manifest: ${response.statusText}`);
  }

  const mpdContent = await response.text();
  logDebug('📋 MPD Manifest Content:', mpdContent);

  const manifest = parseLoomDashXml(mpdContent);
  logDebug('✅ Parsed MPD object:', manifest);

  const periods = manifest.MPD.Period;
  const masterUrl = new URL(dashUrl);
  const query = masterUrl.search;
  const baseUrl = dashUrl.substring(0, dashUrl.lastIndexOf('/') + 1);

  const audioAdaptationSet = periods[0].AdaptationSet.find(
    (aset) => aset && aset.getAttribute('contentType') === 'audio'
  );
  const videoAdaptationSet = periods[0].AdaptationSet.find(
    (aset) => aset && aset.getAttribute('contentType') === 'video'
  );

  if (!videoAdaptationSet || !videoAdaptationSet.representations.length) {
    throw new Error(
      'Could not find video adaptation set or representations in DASH manifest'
    );
  }

  const videoRepresentation = videoAdaptationSet.representations[0];
  const audioRepresentation =
    audioAdaptationSet && audioAdaptationSet.representations?.[0];

  const audioSegments = [];
  const videoSegments = [];

  logDebug('🔍 Extracting DASH segments from representations...');

  if (audioRepresentation) {
    audioSegments.push(
      ...extractLoomDashSegments(
        audioRepresentation,
        baseUrl,
        query,
        'audio'
      )
    );
    logDebug(`🎵 Found ${audioSegments.length} audio segments`);
  }

  if (videoRepresentation) {
    videoSegments.push(
      ...extractLoomDashSegments(
        videoRepresentation,
        baseUrl,
        query,
        'video'
      )
    );
    logDebug(`🎬 Found ${videoSegments.length} video segments`);
  }

  if (videoSegments.length > 0) {
    logDebug(
      `📦 Processing ${audioSegments.length} audio + ${videoSegments.length} video DASH segments`
    );
    await downloadDASHSegments(
      audioSegments,
      videoSegments,
      fileName,
      isEmbedUrl,
      videoInfo,
      mpdContent,
      dashUrl,
      downloadId
    );
  } else {
    console.error('❌ No DASH segments found, falling back to direct download...');
    utils.sendProgressToPopup(50, 'Starting fallback download...', '', downloadId);
    await utils.downloadFile(dashUrl, fileName, downloadId);
    utils.sendProgressToPopup(
      100,
      'Download complete! Check your downloads folder.',
      '',
      downloadId
    );
  }
}
