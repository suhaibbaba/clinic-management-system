import { zlibSync } from "fflate";
import { rowBytes, type RasterImage } from "@image/raster-image.js";

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let crc = index;

  for (let bit = 0; bit < 8; bit++) {
    crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }

  return crc >>> 0;
});

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;

  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }

  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, body: Uint8Array): Uint8Array {
  const out = new Uint8Array(body.length + 12);
  const view = new DataView(out.buffer);

  view.setUint32(0, body.length);

  for (let index = 0; index < 4; index++) {
    out[4 + index] = type.charCodeAt(index);
  }

  out.set(body, 8);
  view.setUint32(8 + body.length, crc32(out.subarray(4, 8 + body.length)));

  return out;
}

function colourType(image: RasterImage): number {
  if (image.palette) {
    return 3;
  }

  return { 1: 0, 2: 4, 3: 2, 4: 6 }[image.channels];
}

function header(image: RasterImage): Uint8Array {
  const body = new Uint8Array(13);
  const view = new DataView(body.buffer);

  view.setUint32(0, image.width);
  view.setUint32(4, image.height);
  body[8] = image.depth;
  body[9] = colourType(image);

  return chunk("IHDR", body);
}

function paletteChunks(palette: readonly (readonly number[])[]): Uint8Array[] {
  const colours = new Uint8Array(palette.length * 3);
  const alpha = palette.map((entry) => entry[3] ?? 255);

  palette.forEach((entry, index) =>
    colours.set([entry[0] ?? 0, entry[1] ?? 0, entry[2] ?? 0], index * 3),
  );

  const lastTranslucent = alpha.findLastIndex((value) => value !== 255);

  return lastTranslucent < 0
    ? [chunk("PLTE", colours)]
    : [chunk("PLTE", colours), chunk("tRNS", Uint8Array.from(alpha.slice(0, lastTranslucent + 1)))];
}

function resolutionChunk(x: number, y: number): Uint8Array {
  const body = new Uint8Array(9);
  const view = new DataView(body.buffer);

  view.setUint32(0, x);
  view.setUint32(4, y);
  body[8] = 1;

  return chunk("pHYs", body);
}

function isLatin1(value: string): boolean {
  return [...value].every((char) => char.charCodeAt(0) <= 0xff);
}

function textChunk(keyword: string, text: string): Uint8Array {
  if (
    keyword.length < 1 ||
    keyword.length > 79 ||
    keyword !== keyword.trim() ||
    !isLatin1(keyword) ||
    !isLatin1(text) ||
    keyword.includes("\0") ||
    text.includes("\0")
  ) {
    throw new RangeError(`PNG text cannot hold ${keyword}`);
  }

  return chunk(
    "tEXt",
    Uint8Array.from(`${keyword}\0${text}`, (char) => char.charCodeAt(0)),
  );
}

function scanlines(image: RasterImage): Uint8Array[] {
  const stride = rowBytes(image);
  const rows: Uint8Array[] = [];

  if (image.data instanceof Uint16Array) {
    const samplesPerRow = image.width * image.channels;

    for (let y = 0; y < image.height; y++) {
      const row = new Uint8Array(stride);

      for (let sample = 0; sample < samplesPerRow; sample++) {
        const value = image.data[y * samplesPerRow + sample] ?? 0;
        row[sample * 2] = value >> 8;
        row[sample * 2 + 1] = value & 0xff;
      }

      rows.push(row);
    }

    return rows;
  }

  for (let y = 0; y < image.height; y++) {
    rows.push(image.data.subarray(y * stride, (y + 1) * stride));
  }

  return rows;
}

function paeth(left: number, up: number, upLeft: number): number {
  const estimate = left + up - upLeft;
  const toLeft = Math.abs(estimate - left);
  const toUp = Math.abs(estimate - up);
  const toUpLeft = Math.abs(estimate - upLeft);

  if (toLeft <= toUp && toLeft <= toUpLeft) {
    return left;
  }

  return toUp <= toUpLeft ? up : upLeft;
}

function filterRow(
  type: number,
  row: Uint8Array,
  previous: Uint8Array,
  step: number,
  out: Uint8Array,
): number {
  let cost = 0;

  for (let index = 0; index < row.length; index++) {
    const value = row[index] ?? 0;
    const left = index >= step ? (row[index - step] ?? 0) : 0;
    const up = previous[index] ?? 0;
    const upLeft = index >= step ? (previous[index - step] ?? 0) : 0;
    const predicted =
      type === 1
        ? left
        : type === 2
          ? up
          : type === 3
            ? (left + up) >> 1
            : type === 4
              ? paeth(left, up, upLeft)
              : 0;
    const filtered = (value - predicted) & 0xff;

    out[index] = filtered;
    cost += filtered < 128 ? filtered : 256 - filtered;
  }

  return cost;
}

function filteredData(image: RasterImage): Uint8Array {
  const rows = scanlines(image);
  const stride = rowBytes(image);
  const step = Math.max(1, (image.channels * image.depth) / 8);
  const adaptive = !image.palette && image.depth >= 8;
  const out = new Uint8Array((stride + 1) * rows.length);
  const candidate = new Uint8Array(stride);
  const best = new Uint8Array(stride);
  let previous: Uint8Array = new Uint8Array(stride);

  rows.forEach((row, y) => {
    let bestType = 0;
    let bestCost = filterRow(0, row, previous, step, best);

    for (let type = 1; adaptive && type <= 4; type++) {
      const cost = filterRow(type, row, previous, step, candidate);

      if (cost < bestCost) {
        bestCost = cost;
        bestType = type;
        best.set(candidate);
      }
    }

    out[y * (stride + 1)] = bestType;
    out.set(best, y * (stride + 1) + 1);
    previous = row;
  });

  return out;
}

export function encodePng(image: RasterImage): Uint8Array {
  const parts: Uint8Array[] = [Uint8Array.from(SIGNATURE), header(image)];

  if (image.palette) {
    parts.push(...paletteChunks(image.palette));
  }

  if (image.resolution) {
    parts.push(resolutionChunk(image.resolution.x, image.resolution.y));
  }

  for (const [keyword, text] of Object.entries(image.text ?? {})) {
    parts.push(textChunk(keyword, text));
  }

  parts.push(chunk("IDAT", zlibSync(filteredData(image), { level: 9, mem: 12 })));
  parts.push(chunk("IEND", new Uint8Array(0)));

  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }

  return out;
}
