/**

 * Wistia Video Detector
 * 
 * Detects and extracts Wistia video information from:
 * - Iframe embeds
 * - Source elements
 * - Data attributes
 * - Wistia-specific elements
 */
import { logDebug } from '../log.js';
import { extractSkoolPagePropsData } from './skool-detector.js';

const WISTIA_ID_FROM_URL_REGEX =
  /(?:^wistia:|https?:\/\/(?:\w+\.)?wistia\.(?:net|com)\/(?:embed\/)?(?:iframe|medias|playlists|channel)\/|https?:\/\/fast\.wistia\.(?:net|com)\/embed\/(?:iframe|medias)\/)([a-z0-9]{10})/i;
const WISTIA_ID_PARAM_REGEX = /[?&]wmediaid=([a-z0-9]{10})/i;

let lastWistiaMeta = null;

function extractWistiaIdFromUrl(url) {
  if (!url || typeof url !== 'string') return null;
  const match =
    url.match(WISTIA_ID_FROM_URL_REGEX) || url.match(WISTIA_ID_PARAM_REGEX);
  return match?.[1] || null;
}

function extractWistiaFromSkoolProps() {
  const isSkoolHost = window.location.host.includes("skool.com");
  if (!isSkoolHost) return null;

  const skoolInfo = extractSkoolPagePropsData();
  if (!skoolInfo) return null;

  const candidates = [skoolInfo.videoLink, skoolInfo.videoStream].filter(
    Boolean
  );
  for (const url of candidates) {
    if (!/wistia\.(com|net)/i.test(url)) continue;
    const id = extractWistiaIdFromUrl(url);
    if (id) {
      return {
        id,
        title: skoolInfo.title || document.title,
        source: "skool_page_props",
      };
    }
  }

  return null;
}


/**
 * Extract Wistia video ID from various sources
 * @returns {string|null} Wistia video ID or null
 */
export function findWistiaVideoId() {
  lastWistiaMeta = null;
  const currentUrl = window.location.href;

  // Method 0: Check Skool page props for Wistia link
  const skoolProps = extractWistiaFromSkoolProps();
  if (skoolProps?.id) {
    lastWistiaMeta = skoolProps;
    logDebug("✅ Found Wistia video ID from Skool props:", skoolProps.id);
    return skoolProps.id;
  }

  // Method 1: Check if this is a direct Wistia URL
  if (currentUrl.includes("wistia.com") || currentUrl.includes("wistia.net")) {
    const idFromUrl = extractWistiaIdFromUrl(currentUrl);
    if (idFromUrl) {
      logDebug("✅ Found Wistia video ID from URL:", idFromUrl);
      return idFromUrl;
    }
  }

  // Method 2: Check for Wistia iframe embeds
  const iframes = document.querySelectorAll('iframe[src*="wistia"]');
  for (const iframe of iframes) {
    const idFromUrl = extractWistiaIdFromUrl(iframe.src);
    if (idFromUrl) {
      logDebug("✅ Found Wistia video ID from iframe:", idFromUrl);
      return idFromUrl;
    }
  }

  // Method 3: Check for source elements
  const sourceElements = document.querySelectorAll(
    'source[src*="wistia"], source[src*="fast.wistia"]'
  );
  for (const source of sourceElements) {
    const idFromUrl = extractWistiaIdFromUrl(source.src);
    if (idFromUrl) {
      logDebug("✅ Found Wistia video ID from source element:", idFromUrl);
      return idFromUrl;
    }
  }

  // Method 4: Check for data attributes
  const wistiaElements = document.querySelectorAll(
    '[data-wistia-id], [data-wistia-video-id], .wistia_embed'
  );
  for (const element of wistiaElements) {
    const wistiaId = 
      element.getAttribute("data-wistia-id") ||
      element.getAttribute("data-wistia-video-id") ||
      element.className.match(/wistia_async_([a-z0-9]{10})/)?.[1];
    
    if (wistiaId && wistiaId.length === 10) {
      logDebug("✅ Found Wistia video ID from data attribute:", wistiaId);
      return wistiaId;
    }
  }

  // Method 5: Check script content
  const scripts = document.querySelectorAll("script");
  for (const script of scripts) {
    const content = script.textContent || script.innerHTML;
    if (content && content.includes("wistia")) {
      const asyncMatch = content.match(/wistia_async_([a-z0-9]{10})/i);
      if (asyncMatch?.[1]) {
        logDebug("✅ Found Wistia video ID from script:", asyncMatch[1]);
        return asyncMatch[1];
      }

      const embedMatch = content.match(
        /Wistia\.embed\(\s*['"]([a-z0-9]{10})['"]\s*\)/i
      );
      if (embedMatch?.[1]) {
        logDebug("✅ Found Wistia video ID from script:", embedMatch[1]);
        return embedMatch[1];
      }

      const urlMatch = content.match(
        /https?:\/\/[^"'\\s]*wistia\.(?:net|com)[^"'\\s]*/i
      );
      if (urlMatch?.[0]) {
        const idFromUrl = extractWistiaIdFromUrl(urlMatch[0]);
        if (idFromUrl) {
          logDebug("✅ Found Wistia video ID from script:", idFromUrl);
          return idFromUrl;
        }
      }
    }
  }

  logDebug("❌ No Wistia video ID found");
  return null;
}

/**
 * Find Wistia embed on the page
 * @returns {Object|null} Wistia video information or null if not found
 */
export function findWistiaEmbed() {
  logDebug("🔍 Searching for Wistia embeds...");

  const videoId = findWistiaVideoId();
  if (!videoId) {
    return null;
  }

  // Try to find the associated element
  let element = null;
  let source = "unknown";

  // Check for iframe first
  const iframe = document.querySelector(`iframe[src*="${videoId}"]`);
  if (iframe) {
    element = iframe;
    source = "iframe_embed";
  } else {
    // Check for other elements with the video ID
    const dataElement = document.querySelector(
      `[data-wistia-id="${videoId}"], [data-wistia-video-id="${videoId}"], .wistia_async_${videoId}`
    );
    if (dataElement) {
      element = dataElement;
      source = "data_attribute";
    } else {
      // Check for source elements
      const sourceElement = document.querySelector(`source[src*="${videoId}"]`);
      if (sourceElement) {
        element = sourceElement;
        source = "source_element";
      }
    }
  }

  // Extract additional info
  let title = `Wistia Video ${videoId}`;
  let thumbnail = null;

  if (element) {
    title = element.title || 
            element.getAttribute("aria-label") ||
            element.getAttribute("data-wistia-title") ||
            title;
  } else if (lastWistiaMeta?.title) {
    title = lastWistiaMeta.title;
  }

  // Try to construct thumbnail URL
  thumbnail = `https://embed-ssl.wistia.com/deliveries/${videoId.slice(0, 3)}/${videoId.slice(3, 6)}/${videoId.slice(6, 10)}/thumbnail.jpg`;

  logDebug("✅ Found Wistia embed:", videoId);
  return {
    id: videoId,
    title: title,
    url: `https://wistia.com/medias/${videoId}`,
    embedUrl: `https://fast.wistia.net/embed/iframe/${videoId}`,
    element: element,
    platform: "Wistia",
    source: element ? source : lastWistiaMeta?.source || source,
    pageUrl: window.location.href,
    pageTitle: document.title,
    thumbnail: thumbnail,
  };
}

/**
 * Check if current page is a Wistia domain
 * @returns {boolean}
 */
export function isWistiaDomain() {
  return window.location.href.includes("wistia.com") || 
         window.location.href.includes("wistia.net");
}

/**
 * Attach a Download button to a Wistia element (iframe/data/source)
 */
function attachWistiaButtonToElement(element, info) {
  if (!element || !info || !info.url) return;
  if (element.dataset && element.dataset.serpVideoDlBtnAttached === 'true') return;
  try { element.dataset.serpVideoDlBtnAttached = 'true'; } catch (e) {}

  const container = document.createElement('div');
  container.setAttribute('data-serp-video-dl-btn', info.id || 'wistia');
  container.style.setProperty('position', 'absolute', 'important');
  container.style.setProperty('top', '8px', 'important');
  container.style.setProperty('right', '8px', 'important');
  container.style.setProperty('left', 'auto', 'important');
  container.style.setProperty('bottom', 'auto', 'important');
  container.style.setProperty('z-index', '2147483647', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  container.style.setProperty('display', 'block', 'important');
  container.style.setProperty('width', 'max-content', 'important');

  const btn = document.createElement('button');
  btn.textContent = 'Download';
  btn.title = info.title || 'Download video';
  btn.style.setProperty('pointer-events', 'auto', 'important');
  btn.style.setProperty('position', 'relative', 'important');
  btn.style.setProperty('display', 'inline-block', 'important');
  btn.style.setProperty('margin', '0', 'important');
  btn.style.padding = '6px 10px';
  btn.style.border = 'none';
  btn.style.borderRadius = '6px';
  // Brand colors from CSS vars or fallback
  const cs = getComputedStyle(document.documentElement);
  const brandAccent = (cs.getPropertyValue('--brand-accent') || '').trim() || '#d3513e';
  const brandAccentHover = (cs.getPropertyValue('--brand-accent-hover') || '').trim() || '#0693e3';
  btn.style.background = brandAccent;
  btn.style.color = '#fff';
  btn.style.fontSize = '12px';
  btn.style.setProperty('white-space', 'nowrap', 'important');
  btn.style.cursor = 'pointer';
  btn.style.boxShadow = '0 2px 6px rgba(0,0,0,0.3)';
  btn.style.backdropFilter = 'blur(2px)';

  btn.addEventListener('mouseenter', () => { btn.style.background = brandAccentHover; });
  btn.addEventListener('mouseleave', () => { btn.style.background = brandAccent; });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      // Send only the URL; handler will extract full info
      chrome.runtime.sendMessage({
        action: 'downloadVideo',
        url: info.url,
        videoInfo: {
          ...info,
          platform: 'Wistia',
          pageUrl: window.location.href,
          referer: window.location.href,
        },
      });
    } catch (err) {
      console.error('❌ Failed to trigger Wistia download:', err);
    }
  });

  container.appendChild(btn);

  const parent = element.parentElement;
  if (!parent) return;
  const computed = window.getComputedStyle(parent);
  if (computed.position === 'static') parent.style.position = 'relative';

  if (!element.id) { try { element.id = 'serp-video-wistia-el-' + Math.random().toString(36).slice(2,9); } catch (e) {} }
  const existing = parent.querySelector(`div[data-serp-video-dl-btn][data-for-element-id="${element.id}"]`);
  if (!existing) { container.setAttribute('data-for-element-id', element.id); parent.appendChild(container); }
}

/**
 * Attach buttons to all detected Wistia embeds on the page.
 */
function attachWistiaDownloadButtons() {
  try {
    // Iframes
    document.querySelectorAll('iframe[src*="wistia"]').forEach((iframe) => {
      const match = iframe.src.match(/(?:embed\/(?:iframe|medias)\/|wmediaid=)([a-z0-9]{10})/);
      const id = match?.[1];
      if (id) {
        const info = {
          id,
          title: iframe.title || `Wistia Video ${id}`,
          url: `https://wistia.com/medias/${id}`,
          element: iframe,
          platform: 'Wistia',
          source: 'iframe_embed',
        };
        attachWistiaButtonToElement(iframe, info);
      }
    });

    // Data attributes
    document.querySelectorAll('[data-wistia-id], [data-wistia-video-id], .wistia_embed').forEach((el) => {
      const wistiaId = el.getAttribute('data-wistia-id') || el.getAttribute('data-wistia-video-id') || el.className.match(/wistia_async_([a-z0-9]{10})/)?.[1];
      if (wistiaId && wistiaId.length === 10) {
        const info = {
          id: wistiaId,
          title: el.getAttribute('title') || el.getAttribute('aria-label') || `Wistia Video ${wistiaId}`,
          url: `https://wistia.com/medias/${wistiaId}`,
          element: el,
          platform: 'Wistia',
          source: 'data_attribute',
        };
        attachWistiaButtonToElement(el, info);
      }
    });
  } catch (e) {
    console.warn('⚠️ Failed to attach Wistia buttons:', e);
  }
}

// Auto-init
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (!window.__wistiaButtonsObserverAttached) {
      window.__wistiaButtonsObserverAttached = true;
      const init = () => { try { attachWistiaDownloadButtons(); } catch (e) {} };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
      else setTimeout(init, 300);

      const obs = new MutationObserver((mutations) => {
        let shouldAttach = false;
        for (const m of mutations) {
          if (m.type === 'childList' && m.addedNodes.length) {
            for (const node of m.addedNodes) {
              if (node.nodeType === Node.ELEMENT_NODE) {
                const el = node;
                if (
                  el.matches?.('iframe[src*="wistia"], [data-wistia-id], [data-wistia-video-id], .wistia_embed') ||
                  el.querySelector?.('iframe[src*="wistia"], [data-wistia-id], [data-wistia-video-id], .wistia_embed')
                ) { shouldAttach = true; break; }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) setTimeout(() => { try { attachWistiaDownloadButtons(); } catch (e) {} }, 200);
      });
      try { obs.observe(document.body, { childList: true, subtree: true }); } catch (e) {
        document.addEventListener('DOMContentLoaded', () => { try { obs.observe(document.body, { childList: true, subtree: true }); } catch (_) {} }, { once: true });
      }
    }
  } catch (e) {}
}

