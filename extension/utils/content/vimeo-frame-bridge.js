const DEFAULT_FETCH_TIMEOUT_MS = 60000;

function normalizeVimeoPlayerUrl(input) {
  if (!input) return null;
  try {
    const url = new URL(String(input), window.location.href);
    const host = url.hostname.toLowerCase();

    if (host.includes('player.vimeo.com')) {
      return url.toString();
    }

    if (host.includes('vimeo.com')) {
      const segments = url.pathname.split('/').filter(Boolean);
      let videoId = null;
      let hash = url.searchParams.get('h') || null;

      if (segments.length > 0 && /^\d+$/.test(segments[0])) {
        videoId = segments[0];
        if (!hash && segments.length >= 2 && /^[0-9a-zA-Z]{6,}$/.test(segments[1])) {
          hash = segments[1];
        }
      } else if (segments.includes('video')) {
        const idx = segments.indexOf('video');
        const candidate = segments[idx + 1];
        if (candidate && /^\d+$/.test(candidate)) {
          videoId = candidate;
        }
      }

      if (videoId) {
        return `https://player.vimeo.com/video/${videoId}${hash ? `?h=${hash}` : ''}`;
      }
    }
  } catch (_) {}
  return String(input);
}

export function ensureVimeoPlayerIframe(rawUrl) {
  return new Promise((resolve) => {
    const url = normalizeVimeoPlayerUrl(rawUrl);
    if (!url) {
      resolve({ ok: false, error: 'invalid_url' });
      return;
    }

    const existing = Array.from(document.querySelectorAll('iframe')).find((frame) => {
      const src = frame.getAttribute('src') || '';
      return src === url || src.startsWith(url);
    });
    if (existing) {
      resolve({ ok: true, created: false });
      return;
    }

    const iframe = document.createElement('iframe');
    const finalUrl = (() => {
      try {
        const parsed = new URL(url);
        if (!parsed.searchParams.has('autoplay')) parsed.searchParams.set('autoplay', '1');
        if (!parsed.searchParams.has('muted')) parsed.searchParams.set('muted', '1');
        if (!parsed.searchParams.has('playsinline')) parsed.searchParams.set('playsinline', '1');
        return parsed.toString();
      } catch (_) {
        return url;
      }
    })();

    iframe.setAttribute('src', finalUrl);
    iframe.setAttribute('title', 'vimeo-player-bridge');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('allow', 'autoplay; fullscreen; picture-in-picture; web-share');
    iframe.style.position = 'fixed';
    iframe.style.bottom = '6px';
    iframe.style.right = '6px';
    iframe.style.width = '2px';
    iframe.style.height = '2px';
    iframe.style.opacity = '0.01';
    iframe.style.pointerEvents = 'none';
    iframe.style.zIndex = '2147483647';

    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      iframe.removeEventListener('load', onLoad);
      iframe.removeEventListener('error', onError);
      resolve(payload);
    };
    const sendPlayerKick = () => {
      try {
        const targetOrigin = "*";
        const win = iframe.contentWindow;
        win?.postMessage?.({ method: "setVolume", value: 0 }, targetOrigin);
        win?.postMessage?.({ method: "play" }, targetOrigin);
        setTimeout(() => {
          try {
            win?.postMessage?.({ method: "play" }, targetOrigin);
          } catch (_) {}
        }, 500);
        setTimeout(() => {
          try {
            win?.postMessage?.({ method: "play" }, targetOrigin);
          } catch (_) {}
        }, 1500);
        setTimeout(() => {
          try {
            win?.postMessage?.({ method: "setCurrentTime", value: 1 }, targetOrigin);
          } catch (_) {}
        }, 2500);
      } catch (_) {}
    };
    const onLoad = () => {
      sendPlayerKick();
      finish({ ok: true, created: true });
    };
    const onError = () => finish({ ok: false, error: 'iframe_load_failed' });

    iframe.addEventListener('load', onLoad);
    iframe.addEventListener('error', onError);

    document.body.appendChild(iframe);

    setTimeout(() => finish({ ok: true, created: true, timeout: true }), 8000);
  });
}

export async function fetchJson(url) {
  try {
    const res = await fetch(url, {
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
    });
    if (!res.ok) return { success: false, status: res.status };
    const data = await res.json();
    return { success: true, data };
  } catch (error) {
    return { success: false, error: String(error) };
  }
}

export async function fetchBinary(url, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
    try {
      const res = await fetch(url, { credentials: 'include', signal: controller.signal });
      if (!res.ok) return { success: false, status: res.status };
      const data = await res.arrayBuffer();
      return { success: true, data };
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    return { success: false, error: String(error) };
  }
}

export async function fetchSegmentBatch(urls, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  try {
    const list = Array.isArray(urls) ? urls.slice(0, 8) : [];
    const results = [];

    for (const url of list) {
      let ok = false;
      let data = null;
      let status = 0;
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort('timeout'), timeoutMs);
        try {
          const res = await fetch(url, { credentials: 'include', signal: controller.signal });
          status = res.status;
          ok = res.ok;
          if (ok) data = await res.arrayBuffer();
        } finally {
          clearTimeout(timer);
        }
      } catch (_) {
        ok = false;
        status = 0;
        data = null;
      }
      results.push({ ok, status, data });
    }

    return { success: true, results };
  } catch (error) {
    return { success: false, error: String(error) };
  }
}

export function getPlayerConfig() {
  try {
    const config = window?.playerConfig || null;
    if (!config) return { success: false, error: 'no_player_config' };
    return { success: true, data: config };
  } catch (error) {
    return { success: false, error: String(error) };
  }
}
