import { logDebug } from '../../log.js';

/**
 * Ensures URL uses HTTPS protocol for security
 */
export function enforceHttps(url) {
  if (!url) return url;
  return url.replace(/^http:\/\//i, 'https://');
}

export function getWistiaFetchHeaders(referer = null) {
  const headers = {
    Accept: 'application/json',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
  };

  if (referer && /^https?:\/\//i.test(referer)) {
    headers.Referer = referer;
    try {
      headers.Origin = new URL(referer).origin;
    } catch (_) {}
  }

  return headers;
}

export async function getActiveTabUrl() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab?.url || null;
  } catch (_) {
    return null;
  }
}

export async function fetchEmbedConfigFromPage(wistiaId, apiPath = 'medias') {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return null;

    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: 'MAIN',
      func: async (id, path) => {
        const jsonUrl = `https://fast.wistia.com/embed/${path}/${id}.json`;
        try {
          const res = await fetch(jsonUrl, { credentials: 'include' });
          if (res.ok) {
            const data = await res.json();
            if (data?.media && !(data?.error === true || data?.error === 'true')) {
              return data;
            }
          }
        } catch (_) {}

        const jsonpUrl = `https://fast.wistia.com/embed/${path}/${id}.jsonp`;
        const key = `wistiajsonp-/embed/${path}/${id}.jsonp`;

        return await new Promise((resolve) => {
          let settled = false;
          const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value || null);
          };

          const script = document.createElement('script');
          const timer = setTimeout(() => {
            try { script.remove(); } catch (_) {}
            finish(null);
          }, 7000);

          script.async = true;
          script.src = `${jsonpUrl}${jsonpUrl.includes('?') ? '&' : '?'}cb=${Date.now()}`;
          script.onload = () => {
            clearTimeout(timer);
            const data = window[key] || null;
            try { script.remove(); } catch (_) {}
            finish(data);
          };
          script.onerror = () => {
            clearTimeout(timer);
            try { script.remove(); } catch (_) {}
            finish(null);
          };

          (document.head || document.documentElement || document.body).appendChild(script);
        });
      },
      args: [wistiaId, apiPath],
    });

    return results?.[0]?.result || null;
  } catch (error) {
    console.warn('Wistia page-context config fetch failed:', error?.message || error);
    return null;
  }
}

export async function fetchEmbedConfig(wistiaId, apiPath = 'medias', referer = null) {
  const hosts = ['fast.wistia.com', 'fast.wistia.net'];
  const headerCandidates = referer
    ? [this.getWistiaFetchHeaders(referer), this.getWistiaFetchHeaders(null)]
    : [this.getWistiaFetchHeaders(null)];

  let lastError = null;

  for (const host of hosts) {
    const embedUrl = `https://${host}/embed/${apiPath}/${wistiaId}.json`;
    for (const headers of headerCandidates) {
      try {
        const response = await fetch(embedUrl, { headers, cache: 'no-store' });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}: ${response.statusText}`);
        }

        const embedConfig = await response.json();
        if (embedConfig?.media && !(embedConfig?.error === true || embedConfig?.error === 'true')) {
          return embedConfig;
        }

        const reason =
          embedConfig?.message ||
          embedConfig?.error_message ||
          embedConfig?.reason ||
          embedConfig?.error;
        throw new Error(`Wistia API error: ${reason || 'Unknown API response'}`);
      } catch (error) {
        lastError = error;
        console.warn('Wistia embed config fetch attempt failed:', {
          host,
          wistiaId,
          referer: headers.Referer || null,
          error: error?.message || String(error),
        });
      }
    }
  }

  const pageConfig = await this.fetchEmbedConfigFromPage(wistiaId, apiPath);
  if (pageConfig?.media && !(pageConfig?.error === true || pageConfig?.error === 'true')) {
    return pageConfig;
  }

  throw lastError || new Error('Unable to fetch Wistia embed config');
}

export async function extractInfo(url, context = {}) {
  logDebug('extractWistiaInfo called with URL:', url);

  const match = url.match(
    /(?:wistia:|https?:\/\/(?:\w+\.)?wistia\.(?:net|com)\/(?:embed\/)?(?:iframe|medias|playlists|channel)\/)([a-z0-9]{10})/
  );
  const wistiaId = match ? match[1] : null;

  if (!wistiaId) {
    console.error('Could not extract Wistia video ID from URL:', url);
    return null;
  }

  logDebug('Extracted Wistia video ID:', wistiaId);

  try {
    const contentType = url.includes('/playlists/')
      ? 'playlist'
      : url.includes('/channel/')
      ? 'channel'
      : 'video';
    const apiPath =
      contentType === 'playlist'
        ? 'playlists'
        : contentType === 'channel'
        ? 'channel'
        : 'medias';

    const referer = context?.referer || context?.pageUrl || null;
    logDebug('Fetching embed config for:', wistiaId, 'referer:', referer || 'none');
    const embedConfig = await this.fetchEmbedConfig(wistiaId, apiPath, referer);
    logDebug('Got embed config for:', wistiaId);

    if (contentType === 'video' && embedConfig.media) {
      const media = embedConfig.media;

      const isPasswordProtected =
        media.embed_options?.plugin?.passwordProtectedVideo?.on === 'true' ||
        media.embedOptions?.plugin?.passwordProtectedVideo?.on === 'true';

      if (isPasswordProtected) {
        throw new Error('This Wistia video is password-protected and cannot be downloaded');
      }

      let thumbnail = null;
      const files = [];

      if (media.assets) {
        for (const asset of media.assets) {
          if (asset.type === 'still' || asset.type === 'still_image') {
            if (asset.url) {
              let thumbUrl = asset.url.endsWith('bin')
                ? asset.url.replace(/\.?bin$/, '.jpg')
                : asset.url;
              thumbnail = this.enforceHttps(thumbUrl);
              break;
            }
          }
        }
      }

      if (media.assets) {
        for (const asset of media.assets) {
          if (
            asset.url &&
            asset.status === 2 &&
            !['preview', 'storyboard', 'still', 'still_image'].includes(asset.type) &&
            asset.ext !== 'bin'
          ) {
            files.push({
              quality: asset.height ? `${asset.height}p` : asset.type,
              ext: asset.ext || 'mp4',
              url: asset.url,
              width: asset.width || null,
              height: asset.height || null,
              filesize: asset.size || null,
              isOriginal: asset.type === 'original',
            });
          }
        }
      }

      files.sort((a, b) => {
        if (a.isOriginal && !b.isOriginal) return -1;
        if (!a.isOriginal && b.isOriginal) return 1;
        return (b.height || 0) - (a.height || 0);
      });

      return {
        platform: 'Wistia',
        url,
        id: wistiaId,
        title: media.name || `Wistia Video ${wistiaId}`,
        description: media.seoDescription || null,
        duration: media.duration || null,
        thumbnail,
        files,
        contentType,
      };
    }

    return {
      platform: 'Wistia',
      url,
      id: wistiaId,
      title: `Wistia ${contentType} ${wistiaId}`,
      contentType,
      files: [],
    };
  } catch (error) {
    console.error('Wistia extraction failed:', error);
    return null;
  }
}
