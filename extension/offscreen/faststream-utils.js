const toUint8Array = (data) => {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data);
};

const bytesToHex = (bytes) =>
  Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join(' ');

const bytesToAscii = (bytes) =>
  Array.from(bytes).map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.')).join('');

async function peekBlobHeader(blob, length = 64) {
  try {
    const slice = blob.slice(0, length);
    const ab = await slice.arrayBuffer();
    return new Uint8Array(ab);
  } catch (_) {
    return new Uint8Array();
  }
}

const containsMP4Box = (data, boxType) => {
  const dataArray = toUint8Array(data);
  const boxBytes = new TextEncoder().encode(boxType);
  for (let i = 0; i <= dataArray.length - boxBytes.length; i++) {
    let match = true;
    for (let j = 0; j < boxBytes.length; j++) {
      if (dataArray[i + j] !== boxBytes[j]) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return false;
};

const containsEBML = (data, scanBytes = 4096) => {
  try {
    const bytes = toUint8Array(data);
    const n = Math.min(bytes.length, scanBytes);
    if (n >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
      return true;
    }
    const ascii = new TextDecoder().decode(bytes.slice(0, n));
    if (ascii.includes('webm') || ascii.toLowerCase().includes('matroska')) return true;
  } catch (_) {}
  return false;
};

const detectContainerFromBytes = (bytes) => {
  if (bytes.length >= 8) {
    const t4 = String.fromCharCode(bytes[4] || 0, bytes[5] || 0, bytes[6] || 0, bytes[7] || 0);
    if (t4 === 'ftyp' || t4 === 'moof' || t4 === 'moov') return 'mp4';
  }
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'webm';
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) return 'aac';
  return 'unknown';
};

const isAdtsFrame = (bytes) =>
  bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0;

const isSegmentFMP4 = (segmentData) => {
  try {
    const data = toUint8Array(segmentData);
    if (data.length < 16) return false;

    const hasMP4Boxes =
      containsMP4Box(data, 'ftyp') ||
      containsMP4Box(data, 'moof') ||
      containsMP4Box(data, 'moov');

    return hasMP4Boxes;
  } catch (_) {
    return false;
  }
};

const getMP4BoxType = (data) => {
  if (data.length < 8) return 'unknown';
  const type = String.fromCharCode(data[4], data[5], data[6], data[7]);
  const knownTypes = [
    'ftyp',
    'moov',
    'moof',
    'mdat',
    'free',
    'skip',
    'wide',
    'pdin',
    'meco',
    'styp',
  ];
  return knownTypes.includes(type) ? type : 'unknown';
};

const containsBox = (data, boxType) => containsMP4Box(data, boxType);

export {
  bytesToHex,
  bytesToAscii,
  toUint8Array,
  peekBlobHeader,
  containsMP4Box,
  containsEBML,
  detectContainerFromBytes,
  isAdtsFrame,
  isSegmentFMP4,
  getMP4BoxType,
  containsBox,
};
