const ranks = { debug: 10, log: 20, warn: 30, error: 40, none: 100 };

function getLevel() {
  try {
    return (globalThis.SiteConfig && globalThis.SiteConfig.LOG_LEVEL) || "none";
  } catch {
    return "none";
  }
}

function shouldMirror() {
  try {
    return !!(globalThis.SiteConfig && globalThis.SiteConfig.LOG_MIRROR_TO_BG);
  } catch {
    return false;
  }
}

const isWorker = typeof window === "undefined" || !globalThis.document;

function allowed(level) {
  return (ranks[level] || 100) >= (ranks[getLevel()] || 100);
}

function safeArg(v) {
  if (v instanceof Error) return { name: v.name, message: v.message, stack: v.stack };
  try {
    const seen = new WeakSet();
    const json = JSON.stringify(v, (key, value) => {
      if (typeof value === "function") return `[Function ${value.name || "anonymous"}]`;
      if (typeof value === "symbol") return value.toString();
      if (typeof value === "object" && value !== null) {
        if (seen.has(value)) return "[Circular]";
        seen.add(value);
      }
      return value;
    });
    return JSON.parse(json);
  } catch {
    try {
      return String(v);
    } catch {
      return "[unserializable]";
    }
  }
}

function mirror(level, prefix, args) {
  if (!shouldMirror() || isWorker) return;
  try {
    if (!(globalThis.chrome && chrome.runtime && chrome.runtime.sendMessage)) return;
    const serial = (args || []).map(safeArg);
    const pageUrl = typeof location !== "undefined" && location && location.href ? location.href : "";
    chrome.runtime.sendMessage({
      type: "LOG_MIRROR",
      level,
      prefix: prefix || "",
      args: serial,
      pageUrl,
      ts: Date.now()
    });
  } catch {}
}

export function createLogger(prefix = "") {
  const p = prefix ? String(prefix) : "";
  return {
    debug: (...args) => {
      if (allowed("debug")) {
        try {
          console.debug(p, ...args);
        } catch {}
        mirror("debug", p, args);
      }
    },
    log: (...args) => {
      if (allowed("log")) {
        try {
          console.log(p, ...args);
        } catch {}
        mirror("log", p, args);
      }
    },
    warn: (...args) => {
      if (allowed("warn")) {
        try {
          console.warn(p, ...args);
        } catch {}
        mirror("warn", p, args);
      }
    },
    error: (...args) => {
      if (allowed("error")) {
        try {
          console.error(p, ...args);
        } catch {}
        mirror("error", p, args);
      }
    },
    level: () => getLevel()
  };
}

export function installGlobalLogger() {
  try {
    if (!globalThis.Logger) {
      globalThis.Logger = { createLogger };
    }
  } catch {}
  return globalThis.Logger;
}
