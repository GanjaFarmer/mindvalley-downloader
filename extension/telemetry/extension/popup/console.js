import { installConsoleRelay } from "../../shared/console-relay.js";

export function installPopupConsoleRelay(options = {}) {
  installConsoleRelay({ source: options.source || "popup", send: options.send });
}
