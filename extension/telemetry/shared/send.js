const defaultSend = (payload) => {
  try {
    if (typeof chrome !== "undefined" && chrome?.runtime?.sendMessage) {
      chrome.runtime.sendMessage({ type: "TELEMETRY_LOG", ...payload });
    }
  } catch {}
};

export function makeSender(source = "unknown", customSend) {
  const send = typeof customSend === "function" ? customSend : defaultSend;
  return (evt, data = {}) => send({ evt, source, data });
}
