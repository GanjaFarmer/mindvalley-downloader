// Provider host hints aligned with docs/architecture/media-taxonomy.json.
const PROVIDER_HINTS = [
  {
    id: "youtube",
    label: "YouTube",
    hosts: ["youtube.com", "youtu.be", "googlevideo.com"]
  },
  {
    id: "vimeo",
    label: "Vimeo",
    hosts: ["vimeo.com", "player.vimeo.com", "vimeocdn.com"]
  },
  {
    id: "wistia",
    label: "Wistia",
    hosts: ["wistia.com", "wistia.net", "fast.wistia.net", "fast.wistia.com"]
  },
  {
    id: "loom",
    label: "Loom",
    hosts: ["loom.com", "play.loom.com", "loomcdn.com"]
  },
  {
    id: "sproutvideo",
    label: "SproutVideo",
    hosts: ["sproutvideo.com", "vids.io", "videos.sproutvideo.com"]
  },
  {
    id: "mindvalley",
    label: "Mindvalley",
    hosts: ["mindvalley.com", "otfp.mindvalley.com"]
  }
];

export function inferProviderLabelFromUrl(url) {
  const lower = String(url || "").toLowerCase();
  for (const hint of PROVIDER_HINTS) {
    if (hint.hosts.some((host) => lower.includes(host))) {
      return hint.label;
    }
  }
  return null;
}

export function canonicalizePlatformLabel(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  const lower = value.toLowerCase();
  if (lower.includes("vimeo") && lower.includes("playlist")) return "VimeoPlaylist";
  if (lower.includes("sprout")) return "Sprout";
  if (lower.includes("youtube")) return "YouTube";
  if (lower.includes("vimeo")) return "Vimeo";
  if (lower.includes("wistia")) return "Wistia";
  if (lower.includes("loom")) return "Loom";
  if (lower.includes("mindvalley")) return "Mindvalley";
  if (lower.includes("generic")) return "Generic";
  return value;
}

export function toPlatformKey(raw) {
  return canonicalizePlatformLabel(raw).toLowerCase();
}

export { PROVIDER_HINTS };
