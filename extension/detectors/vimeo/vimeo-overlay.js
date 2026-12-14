import { findVimeoEmbed } from './vimeo-detect.js';

function attachVimeoButtonToElement(element, info) {
  if (!element || !info || !info.url) return;
  if (element.dataset && element.dataset.serpVideoDlBtnAttached === 'true') return;
  try { element.dataset.serpVideoDlBtnAttached = 'true'; } catch (_) {}

  const container = document.createElement('div');
  container.setAttribute('data-serp-video-dl-btn', info.id || 'vimeo');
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
      chrome.runtime.sendMessage({ action: 'findVimeoEmbed' }, (response) => {
        if (chrome.runtime.lastError) {
          chrome.runtime.sendMessage({ action: 'downloadVideo', url: info.url });
          return;
        }

        if (response && response.success && (response.videoInfo || response.embedInfo)) {
          const url = response.embedInfo?.iframeSrc || info.url;
          chrome.runtime.sendMessage({
            action: 'downloadVideo',
            url,
            videoInfo: response.videoInfo || undefined,
            embedInfo: response.embedInfo || undefined,
          });
        } else {
          chrome.runtime.sendMessage({ action: 'downloadVideo', url: info.url });
        }
      });
    } catch (_) {}
  });

  container.appendChild(btn);

  const parent = element.parentElement;
  if (!parent) return;
  const computed = window.getComputedStyle(parent);
  if (computed.position === 'static') parent.style.position = 'relative';

  if (!element.id) {
    try { element.id = 'serp-video-vimeo-el-' + Math.random().toString(36).slice(2, 9); } catch (_) {}
  }
  const existing = parent.querySelector(`div[data-serp-video-dl-btn][data-for-element-id="${element.id}"]`);
  if (!existing) {
    container.setAttribute('data-for-element-id', element.id);
    parent.appendChild(container);
  }
}

export function attachVimeoDownloadButtons() {
  try {
    document
      .querySelectorAll('iframe[src*="player.vimeo.com"], iframe[src*="vimeo.com"]')
      .forEach((iframe) => {
        const id = iframe.src.match(/video\/(\d+)/)?.[1];
        if (id) {
          const info = {
            id,
            title: iframe.title || `Vimeo Video ${id}`,
            url: `https://vimeo.com/${id}`,
            element: iframe,
            platform: 'Vimeo',
            source: 'iframe_embed',
          };
          attachVimeoButtonToElement(iframe, info);
        }
      });

    document
      .querySelectorAll('[data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player')
      .forEach((el) => {
        const vimeoId = el.dataset.vimeoId || el.dataset.videoId;
        if (vimeoId && /^\d+$/.test(vimeoId)) {
          const info = {
            id: String(vimeoId),
            title:
              el.getAttribute('title') ||
              el.getAttribute('aria-label') ||
              `Vimeo Video ${vimeoId}`,
            url: `https://vimeo.com/${vimeoId}`,
            element: el,
            platform: 'Vimeo',
            source: 'data_attribute',
          };
          attachVimeoButtonToElement(el, info);
        }
      });
  } catch (_) {}
}

export function initVimeoOverlay() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  try {
    if (!window.__vimeoButtonsObserverAttached) {
      window.__vimeoButtonsObserverAttached = true;
      const init = () => { try { attachVimeoDownloadButtons(); } catch (_) {} };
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
                  el.matches?.('iframe[src*="player.vimeo.com"], iframe[src*="vimeo.com"], [data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player') ||
                  el.querySelector?.('iframe[src*="player.vimeo.com"], iframe[src*="vimeo.com"], [data-vimeo-id], [data-video-id*="vimeo"], .vimeo-player')
                ) {
                  shouldAttach = true;
                  break;
                }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) setTimeout(() => { try { attachVimeoDownloadButtons(); } catch (_) {} }, 200);
      });
      try { obs.observe(document.body, { childList: true, subtree: true }); } catch (_) {
        document.addEventListener(
          'DOMContentLoaded',
          () => {
            try { obs.observe(document.body, { childList: true, subtree: true }); } catch (_) {}
          },
          { once: true }
        );
      }
    }
  } catch (_) {}

  try { findVimeoEmbed(); } catch (_) {}
}
