import '../logger.js';
import '../auth.js';

function resolveLogger() {
  return globalThis.sLogger || console;
}

function applyLogLevel(logger) {
  if (!logger || typeof logger.setLevel !== 'function') return;
  const map = { none: 'silent', error: 'error', warn: 'warn', log: 'info', info: 'info', debug: 'debug' };
  const sc = globalThis.SiteConfig || {};
  const lvl = map[String(sc.LOG_LEVEL || '').toLowerCase()];
  if (lvl) logger.setLevel(lvl);
}

function registerAuthListener() {
  try {
    if (globalThis.__serpAuthListenerInstalled) return;
    globalThis.__serpAuthListenerInstalled = true;
  } catch (_) {}
  try {
    globalThis.Auth?.registerAuthMessageListener?.();
  } catch (_) {}
  try {
    chrome?.storage?.local?.set?.({ authListenerReady: Date.now() });
  } catch (_) {}
}

function installMessageErrorGuard() {
  try {
    const handler = (event) => {
      const msg = event?.reason?.message || String(event?.reason || "");
      if (!msg) return;
      if (
        msg.includes("Receiving end does not exist") ||
        msg.includes("Could not establish connection")
      ) {
        event?.preventDefault?.();
      }
    };
    globalThis.addEventListener?.("unhandledrejection", handler);
  } catch (_) {}
}

const backgroundLogger = resolveLogger();
applyLogLevel(backgroundLogger);
registerAuthListener();
installMessageErrorGuard();

export { backgroundLogger, registerAuthListener };
