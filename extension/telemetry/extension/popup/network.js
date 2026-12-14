import { installFetchRelay } from "../../shared/fetch-relay.js";

export function installPopupNetworkRelay(options = {}) {
  installFetchRelay({ source: options.source || "popup", send: options.send, logSuccess: options.logSuccess });
}
