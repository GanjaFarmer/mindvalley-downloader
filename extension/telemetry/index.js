import { installConsoleRelay } from "./shared/console-relay.js";
import { installFetchRelay } from "./shared/fetch-relay.js";
import { installBrowserConsoleRelay } from "./browser/console.js";
import { installBrowserNetworkRelay } from "./browser/network.js";
import { installPopupConsoleRelay } from "./extension/popup/console.js";
import { installPopupNetworkRelay } from "./extension/popup/network.js";
import { installServiceWorkerConsoleRelay } from "./extension/service-worker/console.js";
import { installServiceWorkerNetworkRelay } from "./extension/service-worker/network.js";

const defaultRedactor = (data) => {
  try {
    if (!data || typeof data !== "object") return data;
    const clone = Array.isArray(data) ? [...data] : { ...data };
    Object.keys(clone).forEach((k) => {
      if (/token|authorization|cookie/i.test(k)) clone[k] = "[redacted]";
    });
    return clone;
  } catch {
    return data;
  }
};

export function createTelemetry(opts = {}) {
  const enabled = !!opts.enabled;
  const redactor = opts.redactor || defaultRedactor;
  const ctx = opts.context || "unknown";
  const endpoint = opts.endpoint;
  const endpointHeaders = opts.endpointHeaders || {};
  const bridgeRuntime = opts.bridgeRuntime !== false;

  function log(evt, data = {}) {
    if (!enabled) return;
    const payload = { ts: Date.now(), evt, ctx, data: redactor(data) };
    try {
      if (opts.logger && typeof opts.logger.log === "function") opts.logger.log("[telemetry]", payload);
    } catch {}
    if (endpoint) {
      try {
        fetch(endpoint, {
          method: "POST",
          headers: { "content-type": "application/json", ...endpointHeaders },
          body: JSON.stringify(payload),
          keepalive: true,
          // no-cors so a missing CORS header on localhost won't block delivery
          mode: "no-cors"
        }).catch(() => {});
      } catch {}
    }
    if (bridgeRuntime) {
      try {
        if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
          chrome.runtime.sendMessage({ type: "TELEMETRY_LOG", evt, ctx, data: payload });
        }
      } catch {}
    }
  }

  return { log };
}

// Convenience helper to mark builds or reloads so we can see when a fresh
// extension build was loaded. Emits a loud banner event to the telemetry
// endpoint/background buffer.
export function logBuildBanner(telemetry, label = "BUILD") {
  try {
    const ts = new Date().toISOString();
    const msg = [
      "#################################",
      `${label} - ${ts}`,
      "#################################"
    ].join("\n");
    telemetry?.log?.("build.banner", { message: msg, ts });
  } catch {}
}

// Legacy alias kept for compatibility. Mirrors popup/content errors and fetch failures.
export function installTelemetryConsoleRelay(options = {}) {
  const enabled = options.enabled !== false;
  if (!enabled) return;
  installConsoleRelay({ source: options.source || "page", send: options.send });
  installFetchRelay({ source: options.source || "page", send: options.send });
}

// Dev helper: keep a rolling buffer of telemetry events in extension storage so they
// can be dumped without copy/paste from the browser console.
export function createTelemetryBuffer(opts = {}) {
  const enabled = !!opts.enabled;
  const storageKey = opts.storageKey || "telemetry:buffer";
  const limit = Number.isFinite(opts.limit) ? Number(opts.limit) : 500;
  const mirrorConsole = !!opts.mirrorConsole;
  const logger = opts.logger;

  let events = [];

  const persist = async () => {
    if (!enabled) return;
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        await chrome.storage.local.set({ [storageKey]: events });
      }
    } catch {}
  };

  const load = async () => {
    if (!enabled) return [];
    try {
      if (typeof chrome !== "undefined" && chrome.storage?.local) {
        const res = await chrome.storage.local.get(storageKey);
        if (res && Array.isArray(res[storageKey])) {
          events = res[storageKey];
        }
      }
    } catch {}
    return events;
  };

  const add = (entry) => {
    if (!enabled) return;
    const normalized = {
      ts: Date.now(),
      ...entry
    };
    events.push(normalized);
    if (events.length > limit) {
      events = events.slice(-limit);
    }
    if (mirrorConsole) {
      try {
        if (logger?.log) logger.log("[telemetry-buffer]", normalized);
      } catch {}
    }
    persist();
  };

  const dump = () => [...events];
  const clear = async () => {
    events = [];
    await persist();
  };

  const handleMessage = (msg, respond) => {
    const type = msg?.type || msg?.action;
    if (type === "telemetry/dump") {
      respond?.({ ok: true, events: dump() });
      return true;
    }
    if (type === "telemetry/clear") {
      clear().then(() => respond?.({ ok: true })).catch((err) => respond?.({ ok: false, error: err?.message || String(err) }));
      return true;
    }
    return false;
  };

  return { add, dump, clear, load, handleMessage };
}

export { createLogger, installGlobalLogger } from "./logger.js";
export {
  installBrowserConsoleRelay,
  installBrowserNetworkRelay,
  installPopupConsoleRelay,
  installPopupNetworkRelay,
  installServiceWorkerConsoleRelay,
  installServiceWorkerNetworkRelay,
  installConsoleRelay,
  installFetchRelay
};
