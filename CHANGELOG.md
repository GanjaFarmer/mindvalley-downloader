# Changelog

## v4.0.19

- Manifest V3 release for Mindvalley Quest lessons on `mindvalley.com` and `*.mindvalley.com`.
- Direct MP3 saving for audio lessons served from `otfp.mindvalley.com`; HLS video lessons remuxed locally to MP4 with `serp-stream-engine` (Mediabunny).
- Main-world lesson tracker keeps the overlay in sync as you move between lessons in a Quest.
- Vimeo, Wistia, Loom, and YouTube embeds inside lessons handled by dedicated handlers.
- Unfinished downloads release their free-tier slot.
- Manifest saved without a UTF-8 byte-order mark; added deterministic ZIP packager (`scripts/package-extension.mjs`).
