export const U = (() => {
  const toStr = (v) => (v == null ? '' : String(v));
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const isObj = (v) => v && typeof v === 'object';
  const first = (arr) => (Array.isArray(arr) && arr.length ? arr[0] : null);
  const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
  const safeJson = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return null;
    }
  };
  const pick = (obj, keys) => keys.reduce((o, k) => ((o[k] = obj?.[k] ?? null), o), {});
  const qs = (sel, root = document) => root.querySelector(sel);
  const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);
  const once = (fn) => {
    let ran = false;
    let val;
    return (...a) => (ran ? val : ((ran = true), (val = fn(...a))));
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const parseUrl = (u, base) => {
    try {
      return new URL(u, base || document.location.origin);
    } catch {
      return null;
    }
  };
  const cleanAmp = (u) => toStr(u).replace(/&amp;/g, '&');
  const chooseFromCdns = (cdnsObj = {}, preferred) => {
    if (!isObj(cdnsObj)) return null;
    const pref = preferred && cdnsObj[preferred];
    const items = pref ? [pref] : Object.values(cdnsObj || {});
    for (const c of items) {
      if (c?.url) return c.url;
      if (c?.avc_url) return c.avc_url;
    }
    return null;
  };
  const mapProgressive = (arr) =>
    (Array.isArray(arr) ? arr : [])
      .map((s) => ({
        url: s?.url || null,
        quality: s?.quality || null,
        width: s?.width || null,
        height: s?.height || null,
        mime: s?.mime || null,
        fps: s?.fps || null,
        profile: s?.profile || null,
      }))
      .filter((x) => x.url);

  return {
    toStr,
    isNum,
    isObj,
    first,
    clamp,
    safeJson,
    pick,
    qs,
    qsa,
    has,
    once,
    sleep,
    parseUrl,
    cleanAmp,
    chooseFromCdns,
    mapProgressive,
  };
})();

export function debugDOMContents() {
  const allEls = U.qsa('*');
  const elementsWithData = allEls.filter((el) => [...el.attributes].some((a) => a.name.startsWith('data-')));
  console.log('[vimeo] data attribute elements:', elementsWithData.length);

  const scripts = U.qsa('script');
  scripts.forEach((s, idx) => {
    const t = s.textContent || '';
    if (t.includes('video') && idx < 5) console.log('[vimeo] script sample:', t.substring(0, 200));
  });

  console.log('[vimeo] window.vimeo:', window.vimeo);
  console.log('[vimeo] window.playerConfig:', window.playerConfig);
  console.log('[vimeo] window.bootstrap_data:', window.bootstrap_data);
  console.log('[vimeo] url:', window.location.href);
  console.log('[vimeo] title:', document.title);
}

export function parseDuration(duration) {
  if (!duration) return null;
  if (typeof duration === 'number') return duration;
  if (typeof duration === 'string' && duration.startsWith('PT')) {
    const m = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?/);
    if (m) {
      const h = parseInt(m[1]) || 0;
      const mi = parseInt(m[2]) || 0;
      const s = parseFloat(m[3]) || 0;
      return Math.floor(h * 3600 + mi * 60 + s);
    }
  }
  return null;
}
