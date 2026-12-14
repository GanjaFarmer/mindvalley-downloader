import { installConsoleRelay } from "../../shared/console-relay.js";

export function installServiceWorkerConsoleRelay(options = {}) {
  installConsoleRelay({ source: options.source || "service-worker", send: options.send, globalThisOverride: globalThis });
}
