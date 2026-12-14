import { makeSender } from "./send.js";

function getGlobal() {
  if (typeof window !== "undefined") return window;
  if (typeof self !== "undefined") return self;
  return typeof globalThis !== "undefined" ? globalThis : undefined;
}

export function installConsoleRelay(options = {}) {
  const source = options.source || "page";
  const g = options.globalThisOverride || getGlobal();
  if (!g || !g.console) return;

  const flag = `__telemetryConsoleRelayInstalled__${source}`;
  if (g[flag]) return;
  g[flag] = true;

  const send = makeSender(source, options.send);
  const methods = ["log", "info", "warn", "error", "debug"];

  methods.forEach((m) => {
    try {
      const orig = g.console[m];
      g.console[m] = (...args) => {
        try {
          send(`console.${m}`, { args });
        } catch {}
        return orig?.apply(g.console, args);
      };
    } catch {}
  });

  try {
    if (g.addEventListener) {
      g.addEventListener("error", (e) => {
        send("error", {
          message: e?.message,
          filename: e?.filename,
          lineno: e?.lineno,
          colno: e?.colno,
          stack: e?.error?.stack
        });
      });
      g.addEventListener("unhandledrejection", (e) => {
        send("unhandledrejection", {
          reason: e?.reason?.message || String(e?.reason || ""),
          stack: e?.reason?.stack
        });
      });
    }
  } catch {}
}
