import type { RasterImage } from "@image/raster-image.js";

const BI_RGB = 0;
const BI_BITFIELDS = 3;
const BI_ALPHABITFIELDS = 6;
const LCS_CALIBRATED_RGB = 0;
const PROFILE_LINKED = 0x4c494e4b;
const PROFILE_EMBEDDED = 0x4d424544;

interface Field {
  readonly shift: number;
  readonly mask: number;
}

function byteField(mask: number): Field | null {
  if (mask === 0) {
    return null;
  }

  const shift = Math.log2((mask & -mask) >>> 0);

  return mask >>> shift === 0xff ? { shift, mask: mask >>> 0 } : null;
}

export function decodeBmp(bytes: Uint8Array, maxPixels: number): RasterImage | null {
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) {
    return null;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pixelOffset = view.getUint32(10, true);
  const headerSize = view.getUint32(14, true);

  if (headerSize < 40 || 14 + headerSize > bytes.length) {
    return null;
  }

  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const bitCount = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  const xPerMetre = view.getInt32(38, true);
  const yPerMetre = view.getInt32(42, true);
  const coloursUsed = view.getUint32(46, true);
  const height = Math.abs(rawHeight);
  const bottomUp = rawHeight > 0;

  if (width <= 0 || height === 0 || width * height > maxPixels) {
    return null;
  }

  if (headerSize >= 108) {
    const colourSpace = view.getUint32(70, true);

    if (colourSpace === PROFILE_LINKED || colourSpace === PROFILE_EMBEDDED) {
      return null;
    }

    if (colourSpace === LCS_CALIBRATED_RGB && bytes.subarray(74, 122).some((byte) => byte !== 0)) {
      return null;
    }
  }

  const stride = Math.floor((bitCount * width + 31) / 32) * 4;

  if (pixelOffset + stride * height > bytes.length) {
    return null;
  }

  const rowStart = (y: number): number => pixelOffset + stride * (bottomUp ? height - 1 - y : y);
  const resolution =
    xPerMetre > 0 && yPerMetre > 0 ? { resolution: { x: xPerMetre, y: yPerMetre } } : {};

  if (compression === BI_RGB && (bitCount === 1 || bitCount === 4 || bitCount === 8)) {
    const paletteStart = 14 + headerSize;
    const entries = coloursUsed || 1 << bitCount;

    if (entries > 1 << bitCount || paletteStart + entries * 4 > pixelOffset) {
      return null;
    }

    const palette = Array.from({ length: entries }, (_, index) => {
      const at = paletteStart + index * 4;
      return [bytes[at + 2] ?? 0, bytes[at + 1] ?? 0, bytes[at] ?? 0];
    });
    const data = new Uint8Array(width * height);
    const perByte = 8 / bitCount;
    const mask = (1 << bitCount) - 1;

    for (let y = 0; y < height; y++) {
      const start = rowStart(y);

      for (let x = 0; x < width; x++) {
        const byte = bytes[start + Math.floor(x / perByte)] ?? 0;
        const index = (byte >> (8 - bitCount * ((x % perByte) + 1))) & mask;

        if (index >= entries) {
          return null;
        }

        data[y * width + x] = index;
      }
    }

    return { width, height, channels: 1, depth: 8, data, palette, ...resolution };
  }

  let red: Field | null;
  let green: Field | null;
  let blue: Field | null;
  let alpha: Field | null = null;

  if (compression === BI_RGB && (bitCount === 24 || bitCount === 32)) {
    red = { shift: 16, mask: 0xff0000 };
    green = { shift: 8, mask: 0xff00 };
    blue = { shift: 0, mask: 0xff };
  } else if (
    (compression === BI_BITFIELDS || compression === BI_ALPHABITFIELDS) &&
    bitCount === 32
  ) {
    const masksAt = 54;

    red = byteField(view.getUint32(masksAt, true));
    green = byteField(view.getUint32(masksAt + 4, true));
    blue = byteField(view.getUint32(masksAt + 8, true));

    const hasAlphaMask = headerSize >= 56 || compression === BI_ALPHABITFIELDS;
    const alphaMask = hasAlphaMask ? view.getUint32(masksAt + 12, true) : 0;

    alpha = byteField(alphaMask);

    if (alphaMask !== 0 && !alpha) {
      return null;
    }
  } else {
    return null;
  }

  if (!red || !green || !blue) {
    return null;
  }

  const bytesPerPixel = bitCount / 8;
  const channels = alpha ? 4 : 3;
  const data = new Uint8Array(width * height * channels);
  let paddingAlpha: number | null = null;

  for (let y = 0; y < height; y++) {
    const start = rowStart(y);

    for (let x = 0; x < width; x++) {
      const at = start + x * bytesPerPixel;
      const pixel =
        bitCount === 32
          ? view.getUint32(at, true)
          : (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8) | ((bytes[at + 2] ?? 0) << 16);
      const out = (y * width + x) * channels;

      data[out] = (pixel & red.mask) >>> red.shift;
      data[out + 1] = (pixel & green.mask) >>> green.shift;
      data[out + 2] = (pixel & blue.mask) >>> blue.shift;

      if (alpha) {
        data[out + 3] = (pixel & alpha.mask) >>> alpha.shift;
      } else if (bitCount === 32 && compression === BI_RGB) {
        const padding = pixel >>> 24;

        if (paddingAlpha === null) {
          paddingAlpha = padding;
        } else if (padding !== paddingAlpha) {
          return null;
        }
      }
    }
  }

  if (paddingAlpha !== null && paddingAlpha !== 0 && paddingAlpha !== 0xff) {
    return null;
  }

  if (alpha && data.every((value, index) => index % 4 !== 3 || value === 0)) {
    return null;
  }

  return { width, height, channels, depth: 8, data, ...resolution };
}
