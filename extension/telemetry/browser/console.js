import { installConsoleRelay } from "../shared/console-relay.js";

export function installBrowserConsoleRelay(options = {}) {
  installConsoleRelay({ source: options.source || "browser", send: options.send });
}
