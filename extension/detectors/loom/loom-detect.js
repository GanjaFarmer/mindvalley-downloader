import { logDebug } from '../../log.js';

const LOOM_ID_RE = /[a-f0-9]{32}/i;

function extractLoomId(value) {
  if (!value) return null;
  const match = String(value).match(LOOM_ID_RE);
  return match ? match[0] : null;
}

function findApolloVideo(videoId) {
  try {
    const apolloState = window.__APOLLO_STATE__;
    if (!apolloState || typeof apolloState !== 'object') return null;
    const key = Object.keys(apolloState).find((k) => k.includes(videoId));
    return key ? apolloState[key] : null;
  } catch (_) {
    return null;
  }
}

function findThumbnailInScripts(videoId) {
  try {
    const scripts = document.querySelectorAll('script');
    for (const script of scripts) {
      const content = script.textContent || script.innerHTML;
      if (!content) continue;

      const thumbnailRegex =
        /https?:\/\/[^"'\s]*loom[^"'\s]*thumbnail[^"'\s]*\.(gif|jpg|jpeg|png|webp)/gi;
      const thumbnailMatches = content.match(thumbnailRegex);
      if (thumbnailMatches && thumbnailMatches.length > 0) {
        const matchWithVideoId = thumbnailMatches.find((url) => url.includes(videoId));
        return matchWithVideoId || thumbnailMatches[0];
      }

      const cdnRegex = /https?:\/\/cdn\.loom\.com\/[^"'\s]+\.(gif|jpg|jpeg|png|webp)/gi;
      const cdnMatches = content.match(cdnRegex);
      if (cdnMatches && cdnMatches.length > 0) {
        const matchWithVideoId = cdnMatches.find((url) => url.includes(videoId));
        return matchWithVideoId || cdnMatches[0];
      }

      if (content.includes(videoId) && content.includes('loom.com')) {
        const imageRegex = /https?:\/\/[^"'\s]*\.(gif|jpg|jpeg|png|webp)/gi;
        const imageMatches = content.match(imageRegex);
        if (imageMatches) {
          const loomImage = imageMatches.find((url) => url.includes('loom.com'));
          if (loomImage) return loomImage;
        }
      }
    }
  } catch (_) {}
  return null;
}

function findThumbnailInDom(videoId) {
  try {
    const images = document.querySelectorAll('img');
    for (const img of images) {
      if (img.src && img.src.includes('loom.com') && (!videoId || img.src.includes(videoId))) {
        return img.src;
      }
    }
  } catch (_) {}
  return null;
}

function resolveLoomThumbnail(videoId) {
  const apollo = videoId ? findApolloVideo(videoId) : null;
  const fromApollo =
    apollo?.signedThumbnails?.default ||
    apollo?.signedThumbnails?.defaultGif ||
    apollo?.signedThumbnails?.animatedPreview ||
    apollo?.thumbnails?.default ||
    null;
  if (fromApollo) return fromApollo;

  const fromScripts = findThumbnailInScripts(videoId);
  if (fromScripts) return fromScripts;

  const ogImage = document.querySelector('meta[property="og:image"]');
  if (ogImage?.content) return ogImage.content;

  return findThumbnailInDom(videoId);
}

function buildLoomInfo({ id, title, url, source, element, embedSrc, thumbnail }) {
  return {
    id,
    title: title || `Loom Video ${id}`,
    url,
    embedSrc,
    element,
    platform: 'Loom',
    source,
    pageUrl: window.location.href,
    pageTitle: document.title,
    thumbnail,
  };
}

function findDirectLoomPage() {
  const directMatch = window.location.href.match(/loom\.com\/(?:embed|share)\/([a-f0-9]{32})/i);
  if (!directMatch || !directMatch[1]) return null;

  const videoId = directMatch[1];
  const apollo = findApolloVideo(videoId);
  const title = apollo?.name || document.title || `Loom Video ${videoId}`;
  const thumbnail = resolveLoomThumbnail(videoId);

  logDebug('Loom direct page found:', videoId);
  return buildLoomInfo({
    id: videoId,
    title,
    url: `https://www.loom.com/share/${videoId}`,
    source: 'direct_url',
    thumbnail,
  });
}

function findIframeEmbed() {
  const iframe = document.querySelector('iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]');
  if (!iframe || !iframe.src) return null;
  const videoId = extractLoomId(iframe.src);
  if (!videoId) return null;

  const thumbnail = resolveLoomThumbnail(videoId);
  logDebug('Loom iframe embed found:', videoId);
  return buildLoomInfo({
    id: videoId,
    title: iframe.title || iframe.getAttribute('aria-label') || `Loom Video ${videoId}`,
    url: `https://www.loom.com/share/${videoId}`,
    embedSrc: iframe.src,
    element: iframe,
    source: 'iframe_embed',
    thumbnail,
  });
}

function findDataAttributeVideo() {
  const videoElement = document.querySelector('video[data-loom-video-id]');
  if (!videoElement) return null;
  const videoId = videoElement.getAttribute('data-loom-video-id');
  if (!videoId || videoId.length !== 32) return null;

  logDebug('Loom data attribute video found:', videoId);
  return buildLoomInfo({
    id: videoId,
    title:
      videoElement.getAttribute('title') ||
      videoElement.getAttribute('aria-label') ||
      `Loom Video ${videoId}`,
    url: `https://www.loom.com/share/${videoId}`,
    element: videoElement,
    source: 'video_element',
    thumbnail: videoElement.poster || null,
  });
}

function findClassVideo() {
  const loomVideos = document.querySelectorAll('video[id*="Loom"], video[class*="loom"], video[class*="Loom"]');
  for (const video of loomVideos) {
    const src = video.src || video.getAttribute('src');
    if (!src || !src.includes('loom.com')) continue;
    const videoId = extractLoomId(src);
    if (!videoId) continue;
    logDebug('Loom class/id video found:', videoId);
    return buildLoomInfo({
      id: videoId,
      title: video.getAttribute('title') || video.getAttribute('aria-label') || `Loom Video ${videoId}`,
      url: `https://www.loom.com/share/${videoId}`,
      element: video,
      source: 'video_src',
      thumbnail: video.poster || null,
    });
  }
  return null;
}

function findLoomLink() {
  const loomLink = document.querySelector('a[href*="loom.com/share/"]');
  if (!loomLink || !loomLink.href) return null;
  const videoId = extractLoomId(loomLink.href);
  if (!videoId) return null;

  logDebug('Loom share link found:', videoId);
  return buildLoomInfo({
    id: videoId,
    title:
      loomLink.textContent.trim() || loomLink.getAttribute('aria-label') || `Loom Video ${videoId}`,
    url: loomLink.href,
    element: loomLink,
    source: 'link',
  });
}

function findLoomInScripts() {
  const scripts = document.querySelectorAll('script');
  for (const script of scripts) {
    const content = script.textContent || script.innerHTML;
    if (!content || !content.includes('loom.com')) continue;
    const match = content.match(/loom\.com\/(?:embed|share)\/([a-f0-9]{32})/i);
    if (!match || !match[1]) continue;
    const videoId = match[1];
    logDebug('Loom script embed found:', videoId);
    return buildLoomInfo({
      id: videoId,
      title: `Loom Video ${videoId}`,
      url: `https://www.loom.com/share/${videoId}`,
      source: 'script',
    });
  }
  return null;
}

export function findLoomEmbed() {
  logDebug('Searching for Loom embeds...');

  const direct = findDirectLoomPage();
  if (direct) return direct;

  const iframe = findIframeEmbed();
  if (iframe) return iframe;

  const dataAttr = findDataAttributeVideo();
  if (dataAttr) return dataAttr;

  const classVideo = findClassVideo();
  if (classVideo) return classVideo;

  const link = findLoomLink();
  if (link) return link;

  return findLoomInScripts();
}

export function findAllLoomEmbeds() {
  const embeds = [];
  const foundIds = new Set();

  const direct = findDirectLoomPage();
  if (direct && direct.id && !foundIds.has(direct.id)) {
    embeds.push(direct);
    foundIds.add(direct.id);
  }

  document
    .querySelectorAll('iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]')
    .forEach((iframe) => {
      const videoId = extractLoomId(iframe.src);
      if (!videoId || foundIds.has(videoId)) return;
      embeds.push(
        buildLoomInfo({
          id: videoId,
          title: iframe.title || iframe.getAttribute('aria-label') || `Loom Video ${videoId}`,
          url: `https://www.loom.com/share/${videoId}`,
          embedSrc: iframe.src,
          element: iframe,
          source: 'iframe_embed',
        })
      );
      foundIds.add(videoId);
    });

  document.querySelectorAll('video[data-loom-video-id]').forEach((video) => {
    const videoId = video.getAttribute('data-loom-video-id');
    if (!videoId || videoId.length !== 32 || foundIds.has(videoId)) return;
    embeds.push(
      buildLoomInfo({
        id: videoId,
        title:
          video.getAttribute('title') ||
          video.getAttribute('aria-label') ||
          `Loom Video ${videoId}`,
        url: `https://www.loom.com/share/${videoId}`,
        element: video,
        source: 'video_element',
        thumbnail: video.poster || null,
      })
    );
    foundIds.add(videoId);
  });

  document.querySelectorAll('a[href*="loom.com/share/"]').forEach((link) => {
    const videoId = extractLoomId(link.href);
    if (!videoId || foundIds.has(videoId)) return;
    embeds.push(
      buildLoomInfo({
        id: videoId,
        title:
          link.textContent.trim() || link.getAttribute('aria-label') || `Loom Video ${videoId}`,
        url: link.href,
        element: link,
        source: 'link',
      })
    );
    foundIds.add(videoId);
  });

  return embeds;
}

export function isLoomDomain() {
  return window.location.href.includes('loom.com');
}
