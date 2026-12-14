import {
  extractFromPlayerConfigLike,
  extractFromVimeoConfig,
  parseInlinePlayerConfigFromScripts,
  parseOtherEmbeddedDataFromScripts,
  extractFromJsonLd,
  extractFromDom,
} from './vimeo-extract.js';
import { extractSkoolPagePropsData } from '../skool-detector.js';

function buildBaseInfo(url, source) {
  return {
    id: null,
    title: null,
    url,
    platform: 'Vimeo',
    source,
    pageUrl: window.location.href,
    pageTitle: document.title,
  };
}

function extractVimeoInfo(url, source) {
  const base = buildBaseInfo(url, source);

  if (window.playerConfig?.video) {
    const info = extractFromPlayerConfigLike(window.playerConfig, base);
    if (info?.id) return info;
  }

  if (window.vimeo?.config) {
    const info = extractFromVimeoConfig(window.vimeo.config, base);
    if (info?.id) return info;
  }

  const inlinePC = parseInlinePlayerConfigFromScripts();
  if (inlinePC?.video?.id) {
    const info = extractFromPlayerConfigLike(inlinePC, {
      ...base,
      method: 'script_player_config_extraction',
    });
    if (info?.id) return info;
  }

  const other = parseOtherEmbeddedDataFromScripts();
  if (other?.id) return { ...base, ...other };

  const jsonLd = extractFromJsonLd();
  if (jsonLd?.id) return { ...base, ...jsonLd };

  const domInfo = extractFromDom(url, base);
  if (domInfo) return domInfo;

  return null;
}

function extractVimeoFromSkoolProps() {
  try {
    if (!window.location.hostname.includes('skool.com')) return null;
    const skoolInfo = extractSkoolPagePropsData();
    const videoLink = skoolInfo?.videoLink || '';
    if (!videoLink || !videoLink.includes('vimeo.com')) return null;

    const match = videoLink.match(/vimeo\.com\/(?:video\/)?(\d+)/);
    const videoId = match?.[1] || null;
    return {
      ...buildBaseInfo(videoId ? `https://vimeo.com/${videoId}` : videoLink, 'skool_props'),
      id: videoId,
      title: skoolInfo?.title || document.title || (videoId ? `Vimeo Video ${videoId}` : null),
      embedSrc: videoLink,
      videoLink,
      thumbnail: skoolInfo?.thumbnail || null,
      duration: skoolInfo?.duration || null,
    };
  } catch (_) {
    return null;
  }
}

export function findVimeoEmbed() {
  if (window.location.href.includes('vimeo.com')) {
    const direct = extractVimeoInfo(window.location.href, 'embed_page');
    if (direct) return direct;
  }

  const skoolEmbed = extractVimeoFromSkoolProps();
  if (skoolEmbed) return skoolEmbed;

  const iframe = document.querySelector(
    'iframe[src*="player.vimeo.com"], iframe[src*="vimeo.com"]'
  );
  if (iframe && iframe.src) {
    const videoId = iframe.src.match(/video\/(\d+)/)?.[1];
    if (videoId) {
      let thumbnail = null;
      const ogImage = document.querySelector('meta[property="og:image"]');
      if (ogImage?.content) thumbnail = ogImage.content;
      return {
        ...buildBaseInfo(`https://vimeo.com/${videoId}`, 'iframe_embed'),
        id: String(videoId),
        title: iframe.title || `Vimeo Video ${videoId}`,
        embedSrc: iframe.src,
        element: iframe,
        thumbnail,
      };
    }
  }

  const vimeoElements = document.querySelectorAll(
    '[data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player'
  );
  for (const element of vimeoElements) {
    const vimeoId = element.dataset.vimeoId || element.dataset.videoId;
    if (vimeoId && /^\d+$/.test(vimeoId)) {
      return {
        ...buildBaseInfo(`https://vimeo.com/${vimeoId}`, 'data_attribute'),
        id: String(vimeoId),
        title:
          element.getAttribute('title') ||
          element.getAttribute('aria-label') ||
          `Vimeo Video ${vimeoId}`,
        element,
      };
    }
  }

  return null;
}

export function extractVimeoPageInfo() {
  const url = window.location.href;
  if (!url.includes('vimeo.com')) return null;
  return extractVimeoInfo(url, 'vimeo_page');
}

export function isVimeoDomain() {
  return window.location.href.includes('vimeo.com');
}

export async function extractVimeoEmbedInfo(embedInfo) {
  if (!embedInfo || embedInfo.platform !== 'Vimeo') return embedInfo;

  try {
    const response = await fetch(
      `https://vimeo.com/api/oembed.json?url=https://vimeo.com/${embedInfo.id}`
    );

    if (response.ok) {
      const data = await response.json();
      return {
        ...embedInfo,
        title: data.title || embedInfo.title,
        description: data.description || embedInfo.description,
        thumbnail: data.thumbnail_url || embedInfo.thumbnail,
        duration: data.duration || embedInfo.duration,
        width: data.width,
        height: data.height,
        author_name: data.author_name,
        author_url: data.author_url,
      };
    }
  } catch (_) {}

  return embedInfo;
}
