import { logDebug } from '../../log.js';

export function getBestThumbnail(pictures) {
  if (!pictures?.sizes || pictures.sizes.length === 0) {
    return null;
  }

  let targetThumbnail = pictures.sizes.find(
    (size) => size.width === 1280 && size.height === 720
  );

  if (!targetThumbnail) {
    targetThumbnail = pictures.sizes.reduce((largest, current) => {
      const largestArea = (largest.width || 0) * (largest.height || 0);
      const currentArea = (current.width || 0) * (current.height || 0);
      return currentArea > largestArea ? current : largest;
    });
  }

  logDebug(
    `🖼️ Selected thumbnail: ${targetThumbnail?.width}x${targetThumbnail?.height} - ${targetThumbnail?.link}`
  );
  return targetThumbnail?.link;
}

export async function isAuthenticated() {
  try {
    const cookie = await chrome.cookies.get({
      url: "https://vimeo.com",
      name: "vimeo",
    });
    return !!cookie;
  } catch (error) {
    console.warn("Could not check Vimeo authentication:", error);
    return false;
  }
}

export async function getOAuthToken() {
  logDebug(`🔄 Fetching JWT for web client...`);

  try {
    const viewerResponse = await fetch("https://vimeo.com/_next/viewer", {
      headers: { Accept: "application/json" },
    });

    if (viewerResponse.ok) {
      const viewerInfo = await viewerResponse.json();
      if (viewerInfo.jwt) {
        logDebug(`✅ Got JWT token for web client`);
        return `jwt ${viewerInfo.jwt}`;
      }
    } else {
      const errorText = await viewerResponse.text();
      const isRateLimited =
        viewerResponse.status === 429 ||
        errorText.includes("rate limit") ||
        errorText.includes("quota exceeded") ||
        errorText.includes("Too Many Requests") ||
        errorText.includes("try again");

      if (isRateLimited) {
        console.warn("⚠️ Rate limit detected during JWT token request");
        throw new Error("JWT request rate limited");
      }
    }
  } catch (error) {
    console.warn("⚠️ Failed to get JWT:", error);
    if (error.message.includes("rate limit")) {
      throw error;
    }
  }

  return null;
}

