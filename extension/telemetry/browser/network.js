import { installFetchRelay } from "../shared/fetch-relay.js";

export function installBrowserNetworkRelay(options = {}) {
  installFetchRelay({ source: options.source || "browser", send: options.send, logSuccess: options.logSuccess });
}
