import { installFetchRelay } from "../../shared/fetch-relay.js";

export function installServiceWorkerNetworkRelay(options = {}) {
  installFetchRelay({ source: options.source || "service-worker", send: options.send, logSuccess: options.logSuccess, globalThisOverride: globalThis });
}
