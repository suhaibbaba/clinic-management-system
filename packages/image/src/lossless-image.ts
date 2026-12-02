import { decode as decodePngFile } from "fast-png";
import { decode as decodeTiffFile, pageCount as tiffPageCount, tagNames, type TiffIfd } from "tiff";
import { decodeBmp } from "@image/bmp-decoder.js";
import { encodePng } from "@image/png-encoder.js";
import {
  reduceChannels,
  sameImage,
  type RasterImage,
  type SampleDepth,
} from "@image/raster-image.js";

const PNG_MIME = "image/png";

const REENCODABLE_PNG_CHUNKS = new Set([
  "IHDR",
  "PLTE",
  "IDAT",
  "IEND",
  "tRNS",
  "pHYs",
  "tEXt",
  "sRGB",
]);

const MAX_PIXELS = 25_000_000;

const TIFF_STRUCTURE_TAGS = new Set([
  254, 256, 257, 258, 259, 262, 266, 273, 274, 277, 278, 279, 282, 283, 284, 296, 317, 322, 323,
  324, 325, 338, 339,
]);

const TIFF_COLOUR_TAGS = new Set([301, 318, 319, 529, 530, 531, 532, 34675]);

const TIFF_TEXT_KEYWORDS: Readonly<Record<number, string>> = {
  269: "Title",
  270: "Description",
  305: "Software",
  306: "Creation Time",
  315: "Author",
  33432: "Copyright",
};

const TIFF_MAX_NUMBERS_AS_TEXT = 16;
const TIFF_INCH = 2;
const TIFF_CENTIMETRE = 3;

export const LOSSLESS_SOURCE_MIME_TYPES: readonly string[] = ["image/bmp", "image/tiff", PNG_MIME];

function pngChunkTypes(bytes: Uint8Array): string[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const types: string[] = [];
  let offset = 8;

  while (offset + 8 <= bytes.length) {
    const length = view.getUint32(offset);
    types.push(String.fromCharCode(...bytes.subarray(offset + 4, offset + 8)));
    offset += length + 12;
  }

  return offset === bytes.length ? types : null;
}

function readPng(bytes: Uint8Array): RasterImage | null {
  const chunks = pngChunkTypes(bytes);

  if (!chunks?.every((type) => REENCODABLE_PNG_CHUNKS.has(type))) {
    return null;
  }

  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (header.getUint32(16) * header.getUint32(20) > MAX_PIXELS) {
    return null;
  }

  const png = decodePngFile(bytes);

  if (png.transparency && !png.palette) {
    return null;
  }

  const palette = png.palette?.map((entry, index) => {
    const alpha = png.transparency?.[index];
    return alpha === undefined ? entry.slice(0, 3) : [...entry.slice(0, 3), alpha];
  });
  const resolution =
    png.resolution && png.resolution.unit === 1
      ? { resolution: { x: png.resolution.x, y: png.resolution.y } }
      : {};

  if (png.resolution && png.resolution.unit !== 1) {
    return null;
  }

  return {
    width: png.width,
    height: png.height,
    channels: png.channels as RasterImage["channels"],
    depth: png.depth,
    data: png.data instanceof Uint8ClampedArray ? new Uint8Array(png.data) : png.data,
    ...(palette && { palette }),
    ...resolution,
    ...(Object.keys(png.text).length > 0 && { text: png.text }),
  };
}

function tiffText(page: TiffIfd): Record<string, string> | null {
  if (page.exif || page.gps) {
    return null;
  }

  const text: Record<string, string> = {};

  for (const [tag, value] of page.fields) {
    if (TIFF_STRUCTURE_TAGS.has(tag)) {
      continue;
    }

    if (TIFF_COLOUR_TAGS.has(tag)) {
      return null;
    }

    const keyword = TIFF_TEXT_KEYWORDS[tag] ?? `TIFF ${tagNames.standard[tag] ?? `tag ${tag}`}`;
    const numbers = Array.isArray(value) ? value : [value];

    if (typeof value === "string") {
      text[keyword] = value.replace(/\0+$/, "");
    } else if (
      numbers.length <= TIFF_MAX_NUMBERS_AS_TEXT &&
      numbers.every((item) => typeof item === "number" && Number.isFinite(item))
    ) {
      text[keyword] = numbers.join(" ");
    } else {
      return null;
    }
  }

  return text;
}

function readTiff(bytes: Uint8Array): RasterImage | null {
  if (tiffPageCount(bytes) !== 1) {
    return null;
  }

  const [header] = decodeTiffFile(bytes, { ignoreImageData: true });

  if (!header || header.width * header.height > MAX_PIXELS) {
    return null;
  }

  const page = decodeTiffFile(bytes)[0];

  if (!page) {
    return null;
  }

  const photometric = page.type;
  const samples = page.samplesPerPixel;
  const depth = page.bitsPerSample;
  const greyOk = photometric === 1 && (samples === 1 || (samples === 2 && page.alpha));
  const colourOk = photometric === 2 && (samples === 3 || (samples === 4 && page.alpha));
  const text = tiffText(page);

  if (
    !text ||
    !(greyOk || colourOk) ||
    (depth !== 8 && depth !== 16) ||
    page.sampleFormat !== 1 ||
    page.planarConfiguration !== 1 ||
    page.fillOrder !== 1 ||
    (page.orientation ?? 1) !== 1 ||
    page.associatedAlpha
  ) {
    return null;
  }

  const { data } = page;
  const expected = page.width * page.height * samples;

  if (data.length !== expected || !(data instanceof Uint8Array || data instanceof Uint16Array)) {
    return null;
  }

  return {
    width: page.width,
    height: page.height,
    channels: samples as RasterImage["channels"],
    depth: depth as SampleDepth,
    data,
    ...tiffResolution(page.resolutionUnit, page.xResolution, page.yResolution),
    ...(Object.keys(text).length > 0 && { text }),
  };
}

function tiffResolution(unit: number, x: number, y: number): Pick<RasterImage, "resolution"> {
  const perMetre = unit === TIFF_INCH ? 1 / 0.0254 : unit === TIFF_CENTIMETRE ? 100 : 0;

  if (!perMetre || !(x > 0) || !(y > 0)) {
    return {};
  }

  return { resolution: { x: Math.round(x * perMetre), y: Math.round(y * perMetre) } };
}

function readImage(bytes: Uint8Array, mime: string): RasterImage | null {
  switch (mime) {
    case "image/bmp":
      return decodeBmp(bytes, MAX_PIXELS);
    case "image/tiff":
      return readTiff(bytes);
    case PNG_MIME:
      return readPng(bytes);
    default:
      return null;
  }
}

export function shrinkLosslessly(bytes: Uint8Array, mime: string): Uint8Array | null {
  try {
    const source = readImage(bytes, mime);

    if (!source) {
      return null;
    }

    const encoded = encodePng(reduceChannels(source));

    if (encoded.length >= bytes.length) {
      return null;
    }

    const check = readPng(encoded);

    return check && sameImage(source, check) ? encoded : null;
  } catch {
    return null;
  }
}
