import { makeSender } from "./send.js";

function getGlobal() {
  if (typeof window !== "undefined") return window;
  if (typeof self !== "undefined") return self;
  return typeof globalThis !== "undefined" ? globalThis : undefined;
}

export function installFetchRelay(options = {}) {
  const source = options.source || "page";
  const g = options.globalThisOverride || getGlobal();
  if (!g || typeof g.fetch !== "function") return;

  const flag = `__telemetryFetchRelayInstalled__${source}`;
  if (g[flag]) return;
  g[flag] = true;

  const send = makeSender(source, options.send);
  const logSuccess = !!options.logSuccess;

  const origFetch = g.fetch.bind(g);
  g.fetch = async (...args) => {
    const started = Date.now();
    try {
      const resp = await origFetch(...args);
      if (logSuccess || !resp?.ok) {
        try {
          send("fetch.response", {
            url: resp?.url,
            status: resp?.status,
            statusText: resp?.statusText,
            durationMs: Date.now() - started
          });
        } catch {}
      }
      return resp;
    } catch (err) {
      try {
        send("fetch.exception", {
          url: String(args?.[0] || ""),
          message: err?.message || String(err),
          durationMs: Date.now() - started
        });
      } catch {}
      throw err;
    }
  };
}
