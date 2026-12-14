import { findLoomEmbed, isLoomDomain } from './loom-detect.js';
import { scanForLibraryCards, removeCardButtons } from './loom-cards.js';

const OVERLAY_BUTTON_ID = 'loom-download-overlay-btn';

let loomIsActivated = false;
let loomEnforceTimer = null;
const overlayInjected = new WeakSet();

function readActivationState(triggerScan = false) {
  try {
    if (!chrome?.storage?.local) return;
    chrome.storage.local.get(['isActivated'], (data) => {
      loomIsActivated = !!(data && data.isActivated);
      if (triggerScan && loomIsActivated) {
        try { scanForOverlayButtons(document); } catch (_) {}
        try { scanForLibraryCards(document, loomIsActivated); } catch (_) {}
      }
      if (!loomIsActivated) {
        try { removeOverlayButtons(document); } catch (_) {}
        try { removeCardButtons(document); } catch (_) {}
      }
    });
  } catch (_) {}
}

function getBrandAccent() {
  try {
    const css = getComputedStyle(document.documentElement);
    return (css.getPropertyValue('--brand-accent') || '').trim() || '#625df5';
  } catch (_) {
    return '#625df5';
  }
}

function findOverlayContainers(root = document) {
  const selectors = [
    '.video-container',
    '[data-testid="video-container"]',
    '.loom-video-container',
    '.loom-player-container',
    '.loomVideoPlayer',
    '[data-loom-player]',
  ];
  const results = new Set();

  try {
    selectors.forEach((selector) => {
      try {
        root.querySelectorAll(selector).forEach((el) => {
          if (el instanceof Element) results.add(el);
        });
      } catch (_) {}
    });

    const iframeList = root.querySelectorAll("iframe[src*='loom.com/embed/']");
    iframeList.forEach((iframe) => {
      if (!(iframe instanceof Element)) return;
      const container =
        iframe.closest(
          '.video-container, [data-testid="video-container"], .loom-video-container, .loom-player-container, .loomVideoPlayer, [data-loom-player]'
        ) || iframe.parentElement || iframe;
      if (container instanceof Element) results.add(container);
    });

    root.querySelectorAll('video[data-loom-video-id]').forEach((videoEl) => {
      if (!(videoEl instanceof Element)) return;
      const parent = videoEl.closest('.video-container') || videoEl.parentElement;
      if (parent instanceof Element) results.add(parent);
    });
  } catch (_) {}

  return Array.from(results);
}

function ensureOverlayPositioning(container) {
  try {
    const style = getComputedStyle(container);
    if (!style.position || style.position === 'static') {
      container.style.position = 'relative';
    }
  } catch (_) {}
}

function resolveVideoUrlFromContainer(container) {
  if (!container) return null;

  const attrUrl =
    container.getAttribute('data-share-url') || (container.dataset ? container.dataset.shareUrl : null);
  if (attrUrl) return attrUrl;

  const iframe = container.querySelector("iframe[src*='loom.com']");
  if (iframe && iframe.src) {
    const match = iframe.src.match(/([a-f0-9]{32})/i);
    if (match && match[1]) return `https://www.loom.com/share/${match[1]}`;
  }

  const video = container.querySelector('video[data-loom-video-id]');
  if (video) {
    const videoId = video.getAttribute('data-loom-video-id');
    if (videoId) return `https://www.loom.com/share/${videoId}`;
  }

  const dataVideoId =
    container.getAttribute('data-video-id') || (container.dataset ? container.dataset.videoId : null);
  if (dataVideoId) return `https://www.loom.com/share/${dataVideoId}`;

  return null;
}

function createOverlayButton() {
  const btn = document.createElement('button');
  const accent = getBrandAccent();
  btn.type = 'button';
  btn.id = `${OVERLAY_BUTTON_ID}-${Math.random().toString(36).slice(2, 7)}`;
  btn.textContent = 'Download';
  btn.title = 'Download this Loom video';
  btn.style.cssText = [
    'position:absolute',
    'top:12px',
    'right:12px',
    'z-index:2147483647',
    'padding:7px 12px',
    'font-size:12px',
    'font-weight:600',
    `background:${accent}`,
    'color:#fff',
    'border:none',
    'border-radius:8px',
    'box-shadow:0 2px 10px rgba(0,0,0,0.35)',
    'cursor:pointer',
    'opacity:0.94',
    'transition:opacity .2s ease, transform .1s ease',
    'user-select:none',
    'pointer-events:auto',
  ].join(';');
  btn.onmouseenter = () => (btn.style.opacity = '1');
  btn.onmouseleave = () => (btn.style.opacity = '0.94');
  btn.onmousedown = () => (btn.style.transform = 'scale(0.97)');
  btn.onmouseup = () => (btn.style.transform = 'scale(1)');
  return btn;
}

function attachOverlayButton(container) {
  if (!loomIsActivated) return;
  if (!container || overlayInjected.has(container)) return;

  if (container.querySelector(`[id^='${OVERLAY_BUTTON_ID}']`)) {
    overlayInjected.add(container);
    return;
  }

  ensureOverlayPositioning(container);
  const btn = createOverlayButton();

  btn.addEventListener(
    'click',
    async (event) => {
      event.preventDefault();
      event.stopPropagation();

      const previousLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Starting...';

      try {
        try {
          if (globalThis.globalDownloadManager) {
            globalThis.globalDownloadManager.show();
          } else {
            chrome.runtime.sendMessage({ action: 'openDownloadManager' });
          }
        } catch (_) {}

        let videoInfo = null;
        try { videoInfo = findLoomEmbed(); } catch (_) {}

        const fallbackUrl = resolveVideoUrlFromContainer(container);
        const targetUrl = (videoInfo && videoInfo.url) || fallbackUrl || window.location.href;

        try {
          const resp = await chrome.runtime.sendMessage({ action: 'extractVideoInfo', url: targetUrl });
          if (resp && resp.success) {
            await chrome.runtime.sendMessage({
              action: 'downloadVideo',
              url: targetUrl,
              videoInfo: videoInfo || resp.videoInfo || undefined,
              selectedQualityIndex: null,
            });
          } else if (resp && /password|protected|unauthorized/i.test(String(resp.error || ''))) {
            try {
              await chrome.runtime.sendMessage({
                action: 'openPopupForPassword',
                url: targetUrl,
                source: 'overlay',
              });
            } catch (_) {}
          } else {
            await chrome.runtime.sendMessage({
              action: 'downloadVideo',
              url: targetUrl,
              videoInfo: videoInfo || undefined,
              selectedQualityIndex: null,
            });
          }
        } catch (_) {
          await chrome.runtime.sendMessage({
            action: 'downloadVideo',
            url: targetUrl,
            videoInfo: videoInfo || undefined,
            selectedQualityIndex: null,
          });
        }
      } catch (_) {
        // noop
      } finally {
        btn.disabled = false;
        btn.textContent = previousLabel;
      }
    },
    { capture: true }
  );

  container.appendChild(btn);
  overlayInjected.add(container);
}

function scanForOverlayButtons(root = document) {
  if (!loomIsActivated) return;
  try {
    const containers = findOverlayContainers(root);
    containers.forEach((container) => attachOverlayButton(container));
  } catch (_) {}
}

function removeOverlayButtons(root = document) {
  try {
    root.querySelectorAll(`[id^='${OVERLAY_BUTTON_ID}']`).forEach((el) => {
      try { el.remove(); } catch (_) {}
    });
  } catch (_) {}
}

function checkForNewEmbeds() {
  const videoInfo = findLoomEmbed();
  if (!videoInfo) return;
  try {
    if (chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ action: 'loomEmbedDetected', videoInfo }).catch?.(() => {});
    }
  } catch (_) {}
}

export function attachLoomDownloadButtons() {
  try {
    scanForOverlayButtons(document);
  } catch (_) {}
}

export function initLoomOverlay() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (!isLoomDomain()) return;

  try {
    removeOverlayButtons(document);
    removeCardButtons(document);
    readActivationState(true);

    if (!loomEnforceTimer) {
      loomEnforceTimer = setInterval(() => {
        if (loomIsActivated) {
          clearInterval(loomEnforceTimer);
          loomEnforceTimer = null;
          return;
        }
        try { removeOverlayButtons(document); } catch (_) {}
        try { removeCardButtons(document); } catch (_) {}
      }, 800);
    }
  } catch (_) {}

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      setTimeout(checkForNewEmbeds, 1000);
      setTimeout(() => scanForOverlayButtons(document), 1100);
      setTimeout(() => scanForLibraryCards(document, loomIsActivated), 1200);
    });
  } else {
    setTimeout(checkForNewEmbeds, 1000);
    setTimeout(() => scanForOverlayButtons(document), 1100);
    setTimeout(() => scanForLibraryCards(document, loomIsActivated), 1200);
  }

  let lastEmbedCheck = Date.now();
  let lastOverlayScan = Date.now();
  let lastLibraryScan = Date.now();
  const observer = new MutationObserver(() => {
    const now = Date.now();
    if (now - lastEmbedCheck > 2000) {
      lastEmbedCheck = now;
      setTimeout(checkForNewEmbeds, 500);
    }
    if (now - lastOverlayScan > 800) {
      lastOverlayScan = now;
      requestAnimationFrame(() => scanForOverlayButtons(document));
    }
    if (now - lastLibraryScan > 800) {
      lastLibraryScan = now;
      requestAnimationFrame(() => scanForLibraryCards(document, loomIsActivated));
    }
  });

  try {
    observer.observe(document.body, { childList: true, subtree: true });
  } catch (_) {}

  window.addEventListener('beforeunload', () => {
    observer.disconnect();
  });

  try {
    if (chrome?.storage?.onChanged) {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && Object.prototype.hasOwnProperty.call(changes, 'isActivated')) {
          loomIsActivated = !!changes.isActivated.newValue;
          if (loomIsActivated) {
            try { scanForOverlayButtons(document); } catch (_) {}
            try { scanForLibraryCards(document, loomIsActivated); } catch (_) {}
          } else {
            try { removeOverlayButtons(document); } catch (_) {}
            try { removeCardButtons(document); } catch (_) {}
          }
        }
      });
    }
  } catch (_) {}
}
