const logger = globalThis.sLogger || console;

const state = {
  activated: false,
  tabId: null,
  videoInfo: null,
  formats: [],
  selectedFormatIndex: -1,
};

const els = {
  bootSplash: document.getElementById("bootSplash"),
  activationSection: document.getElementById("activationSection"),
  mainContent: document.getElementById("mainContent"),
  loading: document.getElementById("loading"),
  error: document.getElementById("error"),
  errorMessage: document.querySelector(".error-message"),
  videoInfo: document.getElementById("video-info"),
  thumbnail: document.getElementById("thumbnail"),
  thumbnailPlaceholder: document.getElementById("thumbnail-placeholder"),
  durationBadge: document.getElementById("duration-badge"),
  title: document.getElementById("video-title"),
  duration: document.getElementById("video-duration"),
  qualitySelect: document.getElementById("quality-select"),
  downloadBtn: document.getElementById("download-btn"),
};

function isSupportedMindvalleyUrl(url) {
  return /^https:\/\/(?:[a-z0-9-]+\.)?mindvalley\.com\//i.test(String(url || ""));
}

function isVisible(element) {
  if (!element) return false;
  const style = getComputedStyle(element);
  return !element.classList.contains("hidden") && style.display !== "none" && style.visibility !== "hidden";
}

function setActivationVisible(visible) {
  const body = document.body;
  if (visible) {
    els.bootSplash?.classList.add("hidden");
    body?.setAttribute("data-auth-screen", "visible");
    els.activationSection?.setAttribute("data-serp-auth-ui", "1");
    els.activationSection?.classList.remove("hidden");
    els.activationSection?.style.removeProperty("display");
  } else {
    body?.removeAttribute("data-auth-screen");
    els.activationSection?.classList.add("hidden");
    if (els.activationSection) els.activationSection.style.display = "none";
  }
}

function setMainVisible(visible) {
  if (!els.mainContent) return;
  if (visible) {
    els.bootSplash?.classList.add("hidden");
    els.mainContent.classList.remove("hidden");
    els.mainContent.style.removeProperty("display");
  } else {
    els.mainContent.classList.add("hidden");
    els.mainContent.style.display = "none";
  }
}

function hideError() {
  els.error?.classList.add("hidden");
  if (els.error) els.error.style.display = "none";
  if (els.errorMessage) els.errorMessage.textContent = "";
}

function showError(message) {
  logger.error("[Mindvalley Popup]", message);
  els.bootSplash?.classList.add("hidden");
  if (els.loading) els.loading.classList.add("hidden");
  if (els.videoInfo) els.videoInfo.classList.add("hidden");
  if (els.errorMessage) els.errorMessage.textContent = String(message || "Unknown error");
  els.error?.classList.remove("hidden");
  if (els.error) els.error.style.removeProperty("display");
}

function showLoading(message = "Detecting video...") {
  els.bootSplash?.classList.add("hidden");
  hideError();
  els.videoInfo?.classList.add("hidden");
  els.loading?.classList.remove("hidden");
  const label = els.loading?.querySelector("p");
  if (label) label.textContent = message;
}

function formatDuration(seconds) {
  const value = Number(seconds || 0);
  if (!Number.isFinite(value) || value <= 0) return "";
  const hrs = Math.floor(value / 3600);
  const mins = Math.floor((value % 3600) / 60);
  const secs = Math.floor(value % 60);
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function normalizeThumbnail(url) {
  const value = String(url || "").trim();
  if (!value || value.startsWith("data:")) return "";
  if (value.startsWith("//")) return `https:${value}`;
  return value;
}

function formatLabel(format) {
  const height = Number(format?.height || 0);
  const formatType = String(format?.format_type || format?.ext || "").toUpperCase() || "UNKNOWN";
  if (height > 0) return `${height}p - ${formatType}`;
  return `Unknown - ${formatType}`;
}

function pickDefaultFormatIndex(formats) {
  if (!Array.isArray(formats) || formats.length === 0) return -1;
  let bestIndex = 0;
  let bestScore = -1;
  formats.forEach((format, index) => {
    const height = Number(format?.height || 0);
    const hlsBonus = String(format?.format_type || format?.ext || "").toLowerCase().includes("hls") ? 1 : 0;
    const score = (height * 10) + hlsBonus;
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  });
  return bestIndex;
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs?.[0] || null;
}

function sendRuntime(message) {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(runtimeError.message));
          return;
        }
        resolve(response || null);
      });
    } catch (error) {
      reject(error);
    }
  });
}

function sendToTab(tabId, message) {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        const runtimeError = chrome.runtime.lastError;
        if (runtimeError) {
          reject(new Error(runtimeError.message));
          return;
        }
        resolve(response || null);
      });
    } catch (error) {
      reject(error);
    }
  });
}

async function requestVideoInfo(tabId, retries = 12, delayMs = 700) {
  for (let attempt = 0; attempt < retries; attempt += 1) {
    try {
      const response = await sendToTab(tabId, { action: "getVideoInfo" });
      if (response?.success && response.data) return response.data;
    } catch (error) {
      logger.warn("[Mindvalley Popup] getVideoInfo failed", error?.message || String(error));
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return null;
}

function renderVideoInfo(videoInfo, formats) {
  hideError();
  els.loading?.classList.add("hidden");
  els.videoInfo?.classList.remove("hidden");

  if (els.title) {
    els.title.textContent = String(videoInfo?.title || "Untitled Video");
  }

  const thumb = normalizeThumbnail(videoInfo?.thumbnail);
  if (els.thumbnail) {
    if (thumb) {
      els.thumbnail.src = thumb;
      els.thumbnail.classList.remove("hidden");
      els.thumbnailPlaceholder?.classList.add("hidden");
    } else {
      els.thumbnail.classList.add("hidden");
      els.thumbnailPlaceholder?.classList.remove("hidden");
    }
  }

  const durationText = formatDuration(videoInfo?.duration);
  if (els.duration) {
    els.duration.textContent = durationText;
  }
  if (els.durationBadge) {
    els.durationBadge.textContent = durationText;
    els.durationBadge.classList.toggle("hidden", !durationText);
  }

  if (els.qualitySelect) {
    els.qualitySelect.innerHTML = "";
    if (!formats.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = "No formats available";
      els.qualitySelect.appendChild(option);
    } else {
      formats.forEach((format, index) => {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = formatLabel(format);
        els.qualitySelect.appendChild(option);
      });
    }
    if (state.selectedFormatIndex >= 0) {
      els.qualitySelect.value = String(state.selectedFormatIndex);
    }
  }

  if (els.downloadBtn) {
    els.downloadBtn.disabled = formats.length === 0;
    els.downloadBtn.textContent = "Download Video";
  }
}

async function loadMindvalleyVideo() {
  const tab = await getActiveTab();
  state.tabId = tab?.id ?? null;

  if (!tab?.id || !isSupportedMindvalleyUrl(tab.url)) {
    setMainVisible(true);
    showError("Open a Mindvalley lesson page first.");
    return;
  }

  setMainVisible(true);
  showLoading("Detecting video...");

  const videoInfo = await requestVideoInfo(tab.id);
  if (!videoInfo) {
    showError("Press play on the lesson video, then wait a moment.");
    return;
  }

  state.videoInfo = videoInfo;

  let formatsResponse = null;
  try {
    formatsResponse = await sendRuntime({
      action: "getVideoFormats",
      videoInfo,
      tabId: tab.id,
    });
  } catch (error) {
    logger.error("[Mindvalley Popup] getVideoFormats failed", error?.message || String(error));
  }

  if (!formatsResponse?.success || !Array.isArray(formatsResponse.formats) || formatsResponse.formats.length === 0) {
    showError(formatsResponse?.error || "Could not retrieve video formats.");
    return;
  }

  state.formats = formatsResponse.formats;
  state.selectedFormatIndex = pickDefaultFormatIndex(state.formats);
  renderVideoInfo(state.videoInfo, state.formats);
}

async function refreshActivation() {
  try {
    const status = await globalThis.Auth?.checkActivationStatus?.();
    state.activated = !!status?.isActivated;
  } catch (error) {
    logger.warn("[Mindvalley Popup] activation check failed", error?.message || String(error));
    state.activated = false;
  }

  if (state.activated) {
    setActivationVisible(false);
    setMainVisible(true);
    await loadMindvalleyVideo();
    return;
  }

  setMainVisible(false);
  setActivationVisible(true);
  hideError();
}

async function handleDownload() {
  const selectValue = String(els.qualitySelect?.value || "");
  const formatIndex = Number(selectValue);
  const selectedFormat = Number.isInteger(formatIndex) && formatIndex >= 0 ? state.formats[formatIndex] : null;

  if (!state.videoInfo || !selectedFormat || state.tabId == null) {
    showError("Formats are not ready yet.");
    return;
  }

  if (els.downloadBtn) {
    els.downloadBtn.disabled = true;
    els.downloadBtn.textContent = "Starting...";
  }

  try {
    const response = await sendRuntime({
      action: "downloadVideo",
      videoInfo: {
        ...state.videoInfo,
        selectedFormat,
      },
      tabId: state.tabId,
    });

    if (!response?.success) {
      throw new Error(response?.error || "Download failed.");
    }

    if (els.downloadBtn) {
      els.downloadBtn.textContent = "Queued";
      setTimeout(() => {
        els.downloadBtn.disabled = false;
        els.downloadBtn.textContent = "Download Video";
      }, 1200);
    }
  } catch (error) {
    showError(error?.message || String(error));
    if (els.downloadBtn) {
      els.downloadBtn.disabled = false;
      els.downloadBtn.textContent = "Download Video";
    }
  }
}

function bindEvents() {
  els.qualitySelect?.addEventListener("change", () => {
    state.selectedFormatIndex = Number(els.qualitySelect.value || -1);
  });

  els.downloadBtn?.addEventListener("click", () => {
    void handleDownload();
  });
}

document.addEventListener("DOMContentLoaded", () => {
  bindEvents();
  void refreshActivation();
});
