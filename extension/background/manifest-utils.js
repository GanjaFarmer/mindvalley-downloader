export function createManifestUtils({
  sendTabMessage,
  offscreenManager,
  uuidv4,
  sendProgressToPopup,
}) {
  async function fetchTextFromPageContext(tabId, url, { timeoutMs = 12000, authHint = "auto" } = {}) {
    if (tabId == null) return null;
    if (!chrome?.scripting?.executeScript) return null;

    // Execute in the page's MAIN world so fetch runs with the page origin,
    // its auth state, and the exact referrer/origin expectations.
    try {
      const results = await Promise.race([
        chrome.scripting.executeScript({
          target: { tabId, allFrames: false },
          world: "MAIN",
          args: [url, authHint],
          func: async (targetUrl, hint) => {
            try {
              const controller = new AbortController();
              const timeout = setTimeout(() => controller.abort("timeout"), 11000);
              try {
                const orderedCreds = (() => {
                  if (hint === "include") return ["include", "omit"];
                  if (hint === "omit") return ["omit"];
                  return ["omit", "include"];
                })();

                for (let i = 0; i < orderedCreds.length; i += 1) {
                  const creds = orderedCreds[i];
                  const resp = await fetch(targetUrl, {
                    method: "GET",
                    credentials: creds,
                    cache: "no-store",
                    signal: controller.signal,
                  });
                  const text = await resp.text().catch(() => "");
                  if (resp.ok) {
                    return {
                      ok: true,
                      status: resp.status,
                      statusText: resp.statusText,
                      text,
                      credentials: creds,
                    };
                  }
                  // Only escalate to include cookies for auth failures.
                  if (creds === "omit" && (resp.status === 401 || resp.status === 403) && hint === "auto") {
                    continue;
                  }
                  return {
                    ok: false,
                    status: resp.status,
                    statusText: resp.statusText,
                    text,
                    credentials: creds,
                  };
                }

                return { ok: false, status: 0, statusText: "", error: "no_attempts" };
              } finally {
                clearTimeout(timeout);
              }
            } catch (error) {
              return { ok: false, error: error?.message || String(error) };
            }
          },
        }),
        new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ]);
      const first = Array.isArray(results) ? results[0]?.result : null;
      if (first?.ok && typeof first.text === "string") return first.text;
      return first || null;
    } catch (_) {
      return null;
    } finally {
    }
  }

  async function fetchTextWithAuth(tabId, url) {
    const tryDirect = async (creds) => {
      try {
        const response = await fetch(url, { credentials: creds, cache: "no-store" });
        const status = response?.status ?? 0;
        const statusText = response?.statusText ?? "";
        if (response?.ok) {
          return { ok: true, status, statusText, text: await response.text() };
        }
        return { ok: false, status, statusText, error: `HTTP ${status} ${statusText}`.trim() };
      } catch (err) {
        return { ok: false, status: 0, statusText: "", error: err?.message || String(err) };
      }
    };

    // Prefer a minimal-CORS footprint first. Some providers will fail CORS when credentials are included.
    const directOmit = await tryDirect("omit");
    if (directOmit.ok) return directOmit.text;

    const shouldTryInclude = directOmit.status === 401 || directOmit.status === 403;
    const directInclude = shouldTryInclude ? await tryDirect("include") : { ok: false, status: 0, statusText: "", error: "skipped" };
    if (directInclude.ok) return directInclude.text;

    // Some providers (Mindvalley) only allow playlist fetches from the page origin.
    // IMPORTANT: assets.mindvalley.com rejects credentialed CORS (ACAO='*'), so default to omit cookies.
    let pageAuthHint = shouldTryInclude ? "include" : "omit";
    try {
      const host = new URL(url).hostname;
      if (/assets\.mindvalley\.com$/i.test(host) || /otfp\.mindvalley\.com$/i.test(host)) {
        pageAuthHint = shouldTryInclude ? "auto" : "omit";
      }
    } catch (_) {}

    let pageText = await fetchTextFromPageContext(tabId, url, { authHint: pageAuthHint });
    if (pageText && typeof pageText === "object" && pageText.ok === false && (pageText.status === 401 || pageText.status === 403)) {
      // Retry in page context with credentials include by passing the option via URL fragment.
      // We can't pass complex options easily here without refactoring executeScript signature.
    }
    if (typeof pageText === "string" && pageText) {
      try {
        console.log("🔐 Fetched manifest via page context:", new URL(url).hostname);
      } catch (_) {
        console.log("🔐 Fetched manifest via page context");
      }
      return pageText;
    }

    const proxy = await sendTabMessage(
      tabId,
      {
        action: "proxyAuthenticatedRequest",
        url,
        options: { method: "GET", authHint: shouldTryInclude ? "include" : "omit" },
      },
      12000
    ).catch((err) => ({ success: false, error: err?.message || String(err) }));

    if (proxy?.success && proxy.data) {
      try {
        const decoder = new TextDecoder();
        return decoder.decode(proxy.data);
      } catch (_) {}
    }

    const directHint = `direct omit ${directOmit.status || ""} ${directOmit.statusText || ""} ${directOmit.error || ""}`.trim();
    const directHint2 = shouldTryInclude
      ? `direct include ${directInclude.status || ""} ${directInclude.statusText || ""} ${directInclude.error || ""}`.trim()
      : "direct include skipped";
    const pageHint =
      pageText && typeof pageText === "object"
        ? `page ${pageText.status || ""} ${pageText.statusText || ""} ${pageText.error || ""}`.trim()
        : (pageText ? "page ok" : "page failed");
    const proxyHint = proxy
      ? `proxy ${proxy.status || ""} ${proxy.statusText || ""} ${proxy.error || ""}`.trim()
      : "proxy missing response";
    throw new Error(`Failed to fetch manifest (${directHint}; ${directHint2}; ${pageHint}; ${proxyHint}; url=${url})`);
  }

  return {
    fetchTextWithAuth,
  };
}
