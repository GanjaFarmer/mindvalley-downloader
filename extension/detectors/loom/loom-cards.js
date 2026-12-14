const CARD_BUTTON_CLASS = 'loom-download-card-button';
let cardButtonStyleInjected = false;

function getBrandAccent() {
  try {
    const css = getComputedStyle(document.documentElement);
    return (css.getPropertyValue('--brand-accent') || '').trim() || '#625df5';
  } catch (_) {
    return '#625df5';
  }
}

function ensureOverlayPositioning(container) {
  try {
    const style = getComputedStyle(container);
    if (!style.position || style.position === 'static') {
      container.style.position = 'relative';
    }
  } catch (_) {}
}

function ensureCardButtonStyles() {
  if (cardButtonStyleInjected) return;
  try {
    const head = document.head || document.documentElement;
    if (!head) return;
    const existing = head.querySelector("style[data-loom-button='card']");
    if (existing) {
      cardButtonStyleInjected = true;
      return;
    }
    const style = document.createElement('style');
    style.type = 'text/css';
    style.setAttribute('data-loom-button', 'card');
    style.textContent = `
.${CARD_BUTTON_CLASS} {
  position: absolute;
  bottom: 12px;
  right: 12px;
  width: 40px;
  height: 40px;
  border-radius: 9999px;
  background: ${getBrandAccent()};
  color: #fff;
  border: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.28);
  cursor: pointer;
  opacity: 0.94;
  transition: opacity 0.2s ease, transform 0.15s ease, box-shadow 0.15s ease;
  z-index: 2147483646;
  padding: 0;
}
.${CARD_BUTTON_CLASS}:hover {
  opacity: 1;
  transform: translateY(-1px);
  box-shadow: 0 10px 20px rgba(0, 0, 0, 0.35);
}
.${CARD_BUTTON_CLASS}:active {
  transform: scale(0.94);
}
.${CARD_BUTTON_CLASS}:disabled {
  opacity: 0.6;
  cursor: progress;
  box-shadow: 0 4px 10px rgba(0, 0, 0, 0.2);
}
.${CARD_BUTTON_CLASS} svg {
  width: 18px;
  height: 18px;
  pointer-events: none;
}
`;
    head.appendChild(style);
    cardButtonStyleInjected = true;
  } catch (_) {}
}

function resolveLibraryCardUrl(article, fallbackContainer) {
  const explicitId = article?.getAttribute('data-videoid');
  if (explicitId && explicitId.length >= 16) {
    return `https://www.loom.com/share/${explicitId}`;
  }

  const dataShare =
    article?.getAttribute('data-share-url') ||
    article?.dataset?.shareUrl ||
    fallbackContainer?.getAttribute('data-share-url') ||
    fallbackContainer?.dataset?.shareUrl;
  if (dataShare) return dataShare;

  const videoEl = article?.querySelector('video[data-loom-video-id]');
  const embeddedId = videoEl?.getAttribute('data-loom-video-id');
  if (embeddedId) return `https://www.loom.com/share/${embeddedId}`;

  if (videoEl?.src) {
    const match = videoEl.src.match(/([a-f0-9]{32})/i);
    if (match && match[1]) return `https://www.loom.com/share/${match[1]}`;
  }

  return null;
}

function attachCardDownloadButton(article, isActivated) {
  if (!isActivated) return;
  if (!(article instanceof HTMLElement)) return;
  if (article.querySelector(`.${CARD_BUTTON_CLASS}`)) return;

  const videoEl = article.querySelector('video');
  if (!videoEl) return;

  const anchorCandidate =
    videoEl.closest("[class*='relative']") ||
    videoEl.closest("[class*='ThumbnailWrapper']") ||
    videoEl.parentElement ||
    article;

  if (!(anchorCandidate instanceof HTMLElement)) return;

  ensureOverlayPositioning(anchorCandidate);
  ensureCardButtonStyles();

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = CARD_BUTTON_CLASS;
  btn.title = 'Download this Loom video';
  btn.setAttribute('aria-label', 'Download this Loom video');
  btn.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v10"/><path d="M7.5 10.5 12 15l4.5-4.5"/><path d="M6 18h12"/></svg>';

  const videoTitle =
    article.querySelector("h3, [data-testid='video-title'], [data-loom-title]")?.textContent?.trim() || null;

  btn.addEventListener(
    'click',
    async (event) => {
      event.preventDefault();
      event.stopPropagation();

      const targetUrl = resolveLibraryCardUrl(article, anchorCandidate) || window.location.href;
      if (!targetUrl) return;

      btn.disabled = true;

      try {
        try {
          if (globalThis.globalDownloadManager) {
            globalThis.globalDownloadManager.show();
          } else {
            chrome.runtime.sendMessage({ action: 'openDownloadManager' });
          }
        } catch (_) {}

        const matchedId = targetUrl.match(/([a-f0-9]{32})/i)?.[1] || null;
        const videoInfo = matchedId
          ? { id: matchedId, title: videoTitle || undefined, url: targetUrl, isLoomVideo: true, source: 'library-card' }
          : undefined;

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
              await chrome.runtime.sendMessage({ action: 'openPopupForPassword', url: targetUrl, source: 'library-card' });
            } catch (_) {}
          } else {
            await chrome.runtime.sendMessage({
              action: 'downloadVideo',
              url: targetUrl,
              videoInfo,
              selectedQualityIndex: null,
            });
          }
        } catch (_) {
          await chrome.runtime.sendMessage({
            action: 'downloadVideo',
            url: targetUrl,
            videoInfo,
            selectedQualityIndex: null,
          });
        }
      } catch (_) {
        // noop
      } finally {
        btn.disabled = false;
      }
    },
    { capture: true }
  );

  anchorCandidate.appendChild(btn);
}

export function scanForLibraryCards(root = document, isActivated = false) {
  if (!isActivated) return;
  try {
    root
      .querySelectorAll('article[data-videoid], [data-loom-video-card]')
      .forEach((article) => attachCardDownloadButton(article, isActivated));
  } catch (_) {}
}

export function removeCardButtons(root = document) {
  try {
    root.querySelectorAll(`.${CARD_BUTTON_CLASS}`).forEach((el) => {
      try { el.remove(); } catch (_) {}
    });
  } catch (_) {}
}
