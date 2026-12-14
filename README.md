# Mindvalley Downloader

A Chromium Manifest V3 extension (`v4.0.19`) for keeping offline copies of Mindvalley Quest lessons — both the video sessions and the audio-only lessons — from `mindvalley.com` program pages.

## How Mindvalley Lessons Are Captured

Mindvalley Quests mix several media types: lesson videos stream as HLS playlists, many meditations and audio lessons are plain MP3 files served from `otfp.mindvalley.com`, and some bonus material is embedded from Vimeo, Wistia, Loom, or YouTube. The extension's Mindvalley detector (`detectors/mindvalley/`) runs in the page, tracks which lesson is playing via a main-world tracker, and reports the real media URL to the service worker:

- **MP3 audio lessons** are saved directly as `.mp3`, with no re-encoding.
- **HLS video lessons** are fetched segment by segment in an offscreen document and remuxed into a single MP4 with `serp-stream-engine` (Mediabunny).
- **Embedded players** inside a lesson are routed to their own handlers (`handlers/vimeo`, `handlers/wistia`, `handlers/loom`, `handlers/youtube`), so a bonus Vimeo clip downloads just like the main lesson.

### What It Does

- **Lesson overlay on Mindvalley pages:** A per-lesson download control appears on the Quest player; the floating download manager lists every queued lesson with progress and cancel.
- **Audio and video in one place:** Pick the MP3 for meditations you want on your phone, or the MP4 for full video sessions.
- **Quality choice for HLS lessons:** Available renditions are listed before the download starts.
- **Interrupted-download safety:** IndexedDB buffers segments locally, and a free-tier slot is released if a download fails before completing.

## Repository Layout

```text
.
├── extension/
│   ├── manifest.json                     # MV3 manifest (v4.0.19)
│   ├── background-enhanced.js            # Service worker and download queue
│   ├── background/ / offscreen/          # Background helpers and offscreen workers
│   ├── content-enhanced-modular.js       # Content-script entry point
│   ├── detectors/mindvalley/             # Mindvalley lesson tracker, overlay, native-media logic
│   ├── detectors/ & handlers/            # Vimeo, Wistia, Loom, YouTube embed support
│   ├── download-manager/                 # Floating in-page queue
│   ├── offscreen.html                    # HLS-to-MP4 remux host
│   ├── popup.html / popup.js             # Toolbar popup and activation
│   ├── auth/                             # SERP email OTP activation modules
│   └── modules/                          # serp-stream-engine, hls2mp4, dash2mp4, Mediabunny
├── scripts/package-extension.mjs         # Manifest validator and ZIP release packager
├── CHANGELOG.md
└── LICENSE
```

## Loading Unpacked Locally

Works in Chrome, Brave, Edge, Arc, Opera, and Vivaldi:

1. Download `mindvalley-downloader-v4.0.19.zip` from [GitHub Releases](https://github.com/GanjaFarmer/mindvalley-downloader/releases), or build it from this checkout:
   ```bash
   node scripts/package-extension.mjs
   ```
2. Extract the archive to a folder you will keep (or load `extension/` directly).
3. Open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and select the folder.
4. Sign in to Mindvalley, open a Quest lesson, and use the lesson overlay or the toolbar popup.

## Chrome Permissions Explained

- Host access covers `mindvalley.com`, `*.mindvalley.com` and `otfp.mindvalley.com` (lesson media), the Vimeo, Wistia, Loom, and YouTube hosts used by embedded lesson players, CloudFront delivery hosts, `auth.serp.co` for activation, and `api.github.com` for update checks.
- `downloads` — writes the MP3 or MP4 file.
- `activeTab`, `tabs`, `scripting` — reads the open lesson and mounts the overlay.
- `cookies`, `webRequest`, `declarativeNetRequestWithHostAccess` — reuses your signed-in session and sets the headers Mindvalley's media hosts expect.
- `offscreen` — HLS segment joining and MP4 muxing without blocking the page.
- `storage` — activation and queue state.

## Links & Help

- Official product page: [Mindvalley Downloader](https://apps.serp.co/mindvalley-downloader?via=github)
- Documentation & support: [help.serp.store](https://help.serp.store/en/)

## Usage Notice & Licensing

Intended for saving Mindvalley programs you are enrolled in, for personal offline study. Respect Mindvalley's terms and the authors' rights.

- Extension source in this repository is released under the MIT License — see [LICENSE](./LICENSE).
- Bundled **Mediabunny** (`extension/modules/serp-stream-engine/mediabunny.min.mjs` and `extension/modules/mediabunny/`) is licensed under MPL-2.0 — see [`extension/modules/serp-stream-engine/THIRD_PARTY_NOTICES.txt`](./extension/modules/serp-stream-engine/THIRD_PARTY_NOTICES.txt) and [`extension/modules/serp-stream-engine/mediabunny.LICENSE.txt`](./extension/modules/serp-stream-engine/mediabunny.LICENSE.txt).

## Store Listings

- **Chrome Web Store:** https://chromewebstore.google.com/detail/bbhglfjoabemjalncmancejjapeajoin
- **Firefox Add-ons (AMO):** https://addons.mozilla.org/en-US/firefox/addon/mindvalley-downloader/
