import { U, parseDuration } from './vimeo-utils.js';

export function extractFromFiles(files = {}) {
  const out = {};
  if (files.hls && files.hls.cdns) {
    const hlsUrl = U.chooseFromCdns(files.hls.cdns, files.hls.default_cdn);
    if (hlsUrl) {
      out.hlsUrl = hlsUrl;
      out.hlsConfig = {
        defaultCdn: files.hls.default_cdn || null,
        separateAV: !!files.hls.separate_av,
        cdns: files.hls.cdns,
      };
    }
  }

  if (Array.isArray(files.progressive)) {
    out.progressiveUrls = U.mapProgressive(files.progressive);
  }

  if (files.dash && files.dash.cdns) {
    const dashUrl = U.chooseFromCdns(files.dash.cdns, files.dash.default_cdn);
    if (dashUrl) out.dashUrl = dashUrl;
  }

  return out;
}

export function extractFromPlayerConfigLike(playerConfig, base = {}) {
  if (!playerConfig?.video) return null;

  const v = playerConfig.video;
  const info = {
    ...base,
    id: v.id ? String(v.id) : null,
    title: v.title || null,
    duration: v.duration || null,
    thumbnail: v.thumbnail_url || playerConfig.request?.thumb_preview?.url || null,
    owner: v.owner ? v.owner.name : null,
    method: base.method || 'player_config_extraction',
  };

  if (playerConfig.request?.thumb_preview) {
    const tp = playerConfig.request.thumb_preview;
    info.thumbPreview = {
      url: tp.url,
      height: tp.height,
      width: tp.width,
      frameHeight: tp.frame_height,
      frameWidth: tp.frame_width,
      columns: tp.columns,
      frames: tp.frames,
    };
  }

  if (playerConfig.request?.files) {
    const add = extractFromFiles(playerConfig.request.files);
    Object.assign(info, add);
  }

  return info.id ? info : null;
}

export function extractFromVimeoConfig(vimeoConfig, base = {}) {
  if (!vimeoConfig?.video) return null;
  const v = vimeoConfig.video;
  const info = {
    ...base,
    id: v.id ? String(v.id) : null,
    title: v.title || null,
    duration: v.duration || null,
    thumbnail: v.thumbnail_url || null,
    owner: v.owner ? v.owner.name : null,
    method: 'vimeo_config_extraction',
  };
  return info.id ? info : null;
}

export function parseInlinePlayerConfigFromScripts() {
  const scripts = U.qsa('script');
  for (const script of scripts) {
    const t = script.textContent || '';
    const m = t.match(/window\.playerConfig\s*=\s*({.+?});/s);
    if (m) {
      const parsed = U.safeJson(m[1]);
      if (parsed?.video?.id) return parsed;
    }
  }
  return null;
}

export function parseOtherEmbeddedDataFromScripts() {
  const patterns = [
    /window\.vimeo\s*=\s*({.+?});/s,
    /vimeo\.config\s*=\s*({.+?});/s,
    /bootstrap_data\s*=\s*({.+?});/s,
    /"video":\s*({[^}]+})/s,
    /"clip":\s*({[^}]+})/s,
  ];
  const scripts = U.qsa('script');
  for (const script of scripts) {
    const t = script.textContent || '';
    for (const p of patterns) {
      const m = t.match(p);
      if (!m) continue;
      const data = U.safeJson(m[1]);
      if (!data) continue;
      const videoData = data.video || data.clip || data;
      if (videoData?.id) {
        return {
          id: String(videoData.id),
          title: videoData.title || videoData.name || null,
          duration: videoData.duration || null,
          thumbnail: videoData.thumbnail_url || videoData.thumbnail || null,
          owner: videoData.owner ? videoData.owner.name : null,
          method: 'bootstrap_data_extraction',
        };
      }
    }
  }
  return null;
}

export function extractFromJsonLd() {
  const tags = U.qsa('script[type="application/ld+json"]');
  const coerceVideo = (obj) => {
    if (!obj || typeof obj !== 'object') return null;
    const type = obj['@type'];
    const isVideo = (Array.isArray(type) ? type : [type]).some(
      (t) => String(t || '').toLowerCase() === 'videoobject'
    );
    const v = isVideo ? obj : obj.video && typeof obj.video === 'object' ? obj.video : null;
    if (!v) return null;
    const url = v.url || v.embedUrl || null;
    const idMatch = (url || '').match(/(\d{5,})/);
    const id = idMatch ? String(idMatch[1]) : null;
    if (!id) return null;
    const thumb = v.thumbnailUrl || (v.thumbnail && v.thumbnail.url) || null;
    const duration = v.duration ? parseDuration(v.duration) : null;
    return {
      id,
      title: v.name || v.title || null,
      duration,
      thumbnail: thumb,
      description: v.description || null,
      embedUrl: v.embedUrl || null,
      url: v.url || null,
      method: 'json_ld_extraction',
    };
  };

  for (const script of tags) {
    const raw = script.textContent || '';
    const data = U.safeJson(raw);
    if (!data) continue;
    const candidates = [];
    if (Array.isArray(data)) candidates.push(...data);
    else candidates.push(data);
    const graph = candidates.find((o) => o && Array.isArray(o['@graph']));
    if (graph) candidates.push(...graph['@graph']);
    for (const obj of candidates) {
      const info = coerceVideo(obj);
      if (info && info.id) return info;
    }
    const fallback = coerceVideo(data);
    if (fallback && fallback.id) return fallback;
  }
  return null;
}

export function extractFromDom(url, base = {}) {
  const info = {
    ...base,
    method: base.method || 'page_extraction',
  };

  const videoId = (url.match(/(?:video\/)?(\d+)/) || [])[1];
  if (videoId) info.id = videoId;

  const dataSelectors = [
    '[data-video-id]',
    '[data-clip-id]',
    '[data-vimeo-id]',
    info.id ? `[data-id*="${info.id}"]` : null,
  ].filter(Boolean);

  for (const sel of dataSelectors) {
    const el = U.qs(sel);
    if (!el) continue;
    info.id ||= el.dataset.videoId || el.dataset.clipId || el.dataset.vimeoId || el.dataset.id || null;
    if (el.dataset.title) info.title = el.dataset.title;
    if (el.dataset.duration) info.duration = parseInt(el.dataset.duration) || info.duration || null;
    info.thumbnail ||= el.dataset.thumb || el.dataset.thumbnail || null;
    info.owner ||= el.dataset.owner || el.dataset.uploader || null;
  }

  if (!info.title) {
    const titleSelectors = [
      'h1[class*="title"]',
      '.video-title',
      '.clip-title',
      '[data-testid="title"]',
      'h1',
      '.title',
    ];
    for (const sel of titleSelectors) {
      const el = U.qs(sel);
      if (el?.textContent?.trim()) {
        info.title = el.textContent.trim();
        break;
      }
    }
  }

  if (!info.owner) {
    const ownerSelectors = [
      '[data-testid="owner"]',
      '.video-owner',
      '.uploader',
      'a[href^="/"][class*="owner"]',
      'a[href^="/"][class*="user"]',
    ];
    for (const sel of ownerSelectors) {
      const el = U.qs(sel);
      if (el?.textContent?.trim()) {
        info.owner = el.textContent.trim();
        break;
      }
    }
  }

  if (!info.description) {
    const descSelectors = [
      '[data-testid="description"]',
      '.video-description',
      '.clip-description',
      '.description',
    ];
    for (const sel of descSelectors) {
      const el = U.qs(sel);
      if (el?.textContent?.trim()) {
        info.description = el.textContent.trim();
        break;
      }
    }
  }

  if (!info.title) {
    const ogT = U.qs('meta[property="og:title"]');
    if (ogT?.content) info.title = ogT.content;
  }
  if (!info.description) {
    const ogD = U.qs('meta[property="og:description"]');
    if (ogD?.content) info.description = ogD.content;
  }
  if (!info.title) {
    info.title = (document.title || '').replace(' on Vimeo', '').trim() ||
      (info.id ? `Vimeo Video ${info.id}` : 'Vimeo Video');
  }

  const thumbSelectors = [
    'meta[property="og:image"]',
    'meta[name="twitter:image"]',
    '.ContentAreaBackground_module_img__5e37c38e',
    '.ContentAreaBackground_module_img',
    '[data-thumb]',
    '[data-thumbnail]',
    '[data-preview]',
    '[data-background-image]',
    '.vp-preview[data-thumb]',
    '.VideoThumbnail_module_videoThumbnail__d1b35579[data-thumb]',
    '.video-thumbnail[data-thumb]',
    'img[alt*="thumbnail"]',
    'img[alt*="video"]',
    '.video-thumbnail img',
    '.thumbnail img',
    'video[poster]',
  ];
  const extractThumb = () => {
    for (const sel of thumbSelectors) {
      const el = U.qs(sel);
      if (!el) continue;
      let u = el.content || el.poster || el.src || el.getAttribute?.('src');
      u ||= el.dataset?.thumb || el.dataset?.thumbnail || el.dataset?.preview || el.dataset?.backgroundImage;
      if (!u && el.attributes) {
        for (const a of el.attributes) {
          if (!a.name.startsWith('data-')) continue;
          if (/thumb|image|preview/i.test(a.name)) {
            u = a.value;
            break;
          }
        }
      }
      if (!u && el.style?.backgroundImage) {
        const m = el.style.backgroundImage.match(/url\(["']?([^"')]+)["']?\)/);
        if (m) u = m[1];
      }
      if (u) {
        info.thumbnail = U.cleanAmp(u);
        return true;
      }
    }
    return false;
  };
  if (!extractThumb()) {
    setTimeout(() => {
      if (!info.thumbnail) extractThumb();
    }, 1000);
  }

  const ve = U.qs('video');
  if (ve?.duration) info.duration = Math.floor(ve.duration);

  if (!info.owner) {
    const a = U.qs('a[href^="/"]');
    if (a?.textContent) info.owner = a.textContent.trim();
  }

  return info.id ? info : null;
}
