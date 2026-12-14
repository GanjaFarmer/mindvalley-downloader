import { logDebug } from '../../log.js';
import { findSkoolNativeVideo } from './skool-native.js';

function getFreshSkoolStreamUrlFromElement(element, fallbackUrl) {
  try {
    const tag = String(element?.tagName || '').toLowerCase();
    if (tag === 'mux-video') {
      return element.getAttribute('src') || element.getAttribute('cast-src') || element.src || fallbackUrl;
    }
    if (tag === 'mux-player') {
      const direct = element.getAttribute('src');
      if (direct) return direct;
      const pid = element.getAttribute('playback-id');
      if (pid) {
        const cd = element.getAttribute('custom-domain') || 'stream.video.skool.com';
        return `https://${cd}/${pid}.m3u8`;
      }
      const mv = element.shadowRoot?.querySelector?.('mux-video');
      if (mv) return mv.getAttribute('src') || mv.getAttribute('cast-src') || mv.src || fallbackUrl;
    }
    const mp = element?.querySelector?.('mux-player');
    if (mp) return getFreshSkoolStreamUrlFromElement(mp, fallbackUrl);
    const mv = element?.querySelector?.('mux-video');
    if (mv) return getFreshSkoolStreamUrlFromElement(mv, fallbackUrl);
  } catch (_) {}
  return fallbackUrl;
}

function attachSkoolButtonToElement(element, info) {
  if (!element || !info) return;
  if (element.dataset && element.dataset.skoolDlBtnAttached === 'true') return;
  try { element.dataset.skoolDlBtnAttached = 'true'; } catch (_) {}

  const container = document.createElement('div');
  container.setAttribute('data-skool-dl-btn', info.id || 'skool');
  container.style.setProperty('z-index', '2147483647', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  container.style.setProperty('position', 'absolute', 'important');
  container.style.setProperty('top', '8px', 'important');
  container.style.setProperty('right', '8px', 'important');
  container.style.setProperty('left', 'auto', 'important');
  container.style.setProperty('bottom', 'auto', 'important');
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
      const fallbackUrl = info.url || info.m3u8Url || window.location.href;
      const freshUrl = getFreshSkoolStreamUrlFromElement(element, fallbackUrl);
      const freshInfo = {
        ...info,
        platform: 'Skool',
        url: freshUrl,
        m3u8Url: freshUrl,
      };
      try {
        logDebug('[Skool Overlay] Download click', {
          playbackId: freshInfo.playbackId || freshInfo.id || null,
          source: freshInfo.source,
          url: String(freshUrl || '').slice(0, 140),
        });
      } catch (_) {}
      chrome.runtime.sendMessage({
        action: 'downloadVideo',
        url: freshUrl,
        videoInfo: freshInfo,
      });
    } catch (_) {}
  });

  container.appendChild(btn);

  const isShadow = element.getRootNode && element.getRootNode() instanceof ShadowRoot;
  const isMuxPlayerHost = String(element.tagName).toLowerCase() === 'mux-player';

  if (isShadow || isMuxPlayerHost) {
    attachFloatingOverlay(element, container);
    return;
  }

  const parent = element.parentElement;
  if (!parent) return;
  const computed = window.getComputedStyle(parent);
  if (computed.position === 'static') parent.style.position = 'relative';

  if (!element.id) {
    try { element.id = 'skool-native-el-' + Math.random().toString(36).slice(2, 9); } catch (_) {}
  }
  const existing = parent.querySelector(`div[data-skool-dl-btn][data-for-element-id="${element.id}"]`);
  if (!existing) {
    container.setAttribute('data-for-element-id', element.id);
    parent.appendChild(container);
  }
}

function attachFloatingOverlay(targetEl, container) {
  if (!document.body) return;

  if (targetEl.dataset && targetEl.dataset.skoolFloatingAttached === 'true') return;
  try { targetEl.dataset.skoolFloatingAttached = 'true'; } catch (_) {}

  container.style.setProperty('position', 'fixed', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  container.style.setProperty('display', 'block', 'important');
  container.style.setProperty('width', 'max-content', 'important');
  const btn = container.querySelector('button');
  if (btn) btn.style.pointerEvents = 'auto';

  document.body.appendChild(container);

  const position = () => {
    try {
      const rect = targetEl.getBoundingClientRect();
      const offscreen = rect.width === 0 || rect.height === 0 || rect.bottom < 0 || rect.top > window.innerHeight;
      container.style.display = offscreen ? 'none' : 'block';
      const top = Math.max(8, rect.top + 8);
      const left = Math.min(window.innerWidth - 8, rect.right - 8);
      container.style.setProperty('top', `${top}px`, 'important');
      const width = container.offsetWidth || 0;
      container.style.setProperty('left', `${Math.max(8, left - width)}px`, 'important');
    } catch (_) {}
  };

  position();
  const onScroll = () => position();
  const onResize = () => position();
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onResize, { passive: true });

  let ro;
  try {
    ro = new ResizeObserver(() => position());
    ro.observe(targetEl);
  } catch (_) {}

  try {
    targetEl.__skoolFloatingCleanup = () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
      if (ro) {
        try { ro.disconnect(); } catch (_) {}
      }
      try { container.remove(); } catch (_) {}
      try { delete targetEl.__skoolFloatingCleanup; } catch (_) {}
      try { delete targetEl.dataset.skoolFloatingAttached; } catch (_) {}
    };
  } catch (_) {}
}

export function attachSkoolDownloadButtons() {
  try {
    let info = null;
    try { info = findSkoolNativeVideo(); } catch (_) {}
    if (!info || !info.element) return;
    attachSkoolButtonToElement(info.element, info);
  } catch (_) {}
}

export function initSkoolOverlay() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;

  try {
    if (!window.__skoolButtonsObserverAttached) {
      window.__skoolButtonsObserverAttached = true;
      const init = () => {
        try {
          logDebug('[Skool Overlay] Initializing overlay attachment');
          attachSkoolDownloadButtons();
        } catch (_) {}
      };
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
                  el.matches?.('mux-player, mux-video, video[src^="blob:"], [class*="ReactPlayer"], [class*="ReactPlayer-sc-"]') ||
                  el.querySelector?.('mux-player, mux-video, video[src^="blob:"], [class*="ReactPlayer"], [class*="ReactPlayer-sc-"]')
                ) {
                  shouldAttach = true;
                  break;
                }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach)
          setTimeout(() => {
            try {
              logDebug('[Skool Overlay] Mutation detected, attempting reattach');
              attachSkoolDownloadButtons();
            } catch (_) {}
          }, 200);
      });
      try {
        obs.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['playback-id'],
        });
      } catch (_) {
        document.addEventListener(
          'DOMContentLoaded',
          () => {
            try {
              obs.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['playback-id'],
              });
            } catch (_) {}
          },
          { once: true }
        );
      }
    }
  } catch (_) {}
}
