export async function handleThumbnailProxy(request, sender, sendResponse) {
  try {
    console.log("🖼️ Fetching thumbnail via proxy:", request.url);

    const response = await fetch(request.url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const blob = await response.blob();
    const reader = new FileReader();

    reader.onload = () => {
      console.log("✅ Thumbnail successfully fetched via proxy");
      sendResponse({
        success: true,
        dataUrl: reader.result,
      });
    };

    reader.onerror = () => {
      console.error("❌ Failed to convert thumbnail blob to data URL");
      sendResponse({
        success: false,
        error: "Failed to convert image to data URL",
      });
    };

    reader.readAsDataURL(blob);
  } catch (error) {
    console.error("❌ Thumbnail proxy failed:", error);
    sendResponse({
      success: false,
      error: error.message,
    });
  }
}
