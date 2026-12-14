export async function fetchThumbnailFromContentScript(url) {
  try {
    console.log("🖼️ Content Script: Fetching thumbnail from:", url);

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const blob = await response.blob();
    const reader = new FileReader();

    return new Promise((resolve, reject) => {
      reader.onload = () => {
        console.log("✅ Content script thumbnail fetch successful");
        resolve({
          success: true,
          dataUrl: reader.result,
        });
      };

      reader.onerror = () => {
        console.error("❌ Content script thumbnail fetch failed: FileReader error");
        reject({
          success: false,
          error: "Failed to read thumbnail blob",
        });
      };

      reader.readAsDataURL(blob);
    });
  } catch (error) {
    console.error("❌ Content script thumbnail fetch failed:", error);
    return {
      success: false,
      error: error.message,
    };
  }
}
