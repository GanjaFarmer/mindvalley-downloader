import "./site-config.js";
import "./auth.js";
try {
  if (!globalThis.__serpAuthListenerInstalled) {
    globalThis.__serpAuthListenerInstalled = true;
    globalThis.Auth?.registerAuthMessageListener?.();
  }
} catch (_) {}

import { startBackgroundApp } from "./background/app.js";

startBackgroundApp();
