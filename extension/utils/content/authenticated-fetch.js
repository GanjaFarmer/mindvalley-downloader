// Shared authenticated fetch helper for content scripts.

export async function authenticatedFetch(url, options = {}) {
  const urlObj = new URL(url);
  // Use the full page URL as referrer to satisfy strict hotlink checks
  const referrer = location.href;
  const authHint = options.authHint || "auto"; // "auto" | "omit" | "include"
  const baseInit = {
    method: options.method || 'GET',
    // Avoid adding non-safelisted headers to prevent CORS preflight
    headers: options.headers || undefined,
    body: options.body,
    mode: 'cors',
    cache: 'no-store',
    referrer,
    referrerPolicy: 'strict-origin-when-cross-origin',
    signal: options.signal
  };

  const tryOnce = async (creds) => {
    const init = { ...baseInit, credentials: creds };
    console.log(`🔗 authenticatedFetch ${urlObj.hostname} credentials=${creds}`, {
      url: urlObj.toString(),
      method: init.method,
      referrer,
      authHint,
    });
    return await fetch(url, init);
  };

  const shouldTryIncludeOnStatus = (status) => {
    if (authHint === "include") return true;
    if (authHint === "omit") return false;
    // Auto: only retry with cookies for typical auth failures.
    return status === 401 || status === 403;
  };

  const orderedCreds = (() => {
    if (authHint === "include") return ["include", "omit"];
    if (authHint === "omit") return ["omit"];
    return ["omit", "include"];
  })();

  let lastError = null;
  for (let attempt = 0; attempt < orderedCreds.length; attempt += 1) {
    const creds = orderedCreds[attempt];
    try {
      const response = await tryOnce(creds);
      if (response.ok) return response;

      // Don't throw for non-OK; return the Response so the background can log status/body.
      if (!shouldTryIncludeOnStatus(response.status) || creds === "include") {
        console.warn("⚠️ authenticatedFetch non-OK response", {
          url: urlObj.toString(),
          status: response.status,
          statusText: response.statusText,
          credentials: creds,
        });
        return response;
      }

      console.warn(
        `⚠️ authenticatedFetch non-OK (${response.status}). Retrying with credentials=include`
      );
      continue;
    } catch (err) {
      lastError = err;
      console.warn("⚠️ authenticatedFetch threw (likely network/CORS)", {
        url: urlObj.toString(),
        credentials: creds,
        error: err?.message || String(err),
      });
      // Continue to next credential mode if available.
    }
  }

  console.error("❌ authenticatedFetch final error:", lastError);
  throw lastError || new Error("authenticatedFetch failed");
}
