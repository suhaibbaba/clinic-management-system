import { decode as decodePng } from "fast-png";
import { unzlibSync } from "fflate";
import { describe, expect, it } from "vitest";
import { losslessFileName } from "@image/file-name.js";
import { shrinkLosslessly } from "@image/lossless-image.js";
import { encodePng } from "@image/png-encoder.js";
import type { RasterImage } from "@image/raster-image.js";

const WIDTH = 301;
const HEIGHT = 157;

function xray(x: number, y: number): number {
  const band = Math.round(128 + 100 * Math.sin(x / 23) * Math.cos(y / 17));
  return (band + ((x * 7 + y * 13) % 5)) & 0xff;
}

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return state;
  };
}

interface BmpOptions {
  readonly width: number;
  readonly height: number;
  readonly bitCount: 1 | 4 | 8 | 24 | 32;
  readonly topDown?: boolean;
  readonly compression?: number;
  readonly headerSize?: 40 | 108;
  readonly masks?: readonly [number, number, number, number];
  readonly palette?: readonly (readonly [number, number, number])[];
  readonly colourSpace?: number;
  readonly calibrated?: boolean;
  readonly pixel: (x: number, y: number) => number;
}

function bmp(options: BmpOptions): Uint8Array {
  const { width, height, bitCount, pixel } = options;
  const headerSize = options.headerSize ?? 40;
  const palette = options.palette ?? [];
  const maskBytes = options.masks && headerSize === 40 ? 12 : 0;
  const offset = 14 + headerSize + maskBytes + palette.length * 4;
  const stride = Math.floor((bitCount * width + 31) / 32) * 4;
  const bytes = new Uint8Array(offset + stride * height);
  const view = new DataView(bytes.buffer);

  bytes.set([0x42, 0x4d]);
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, offset, true);
  view.setUint32(14, headerSize, true);
  view.setInt32(18, width, true);
  view.setInt32(22, options.topDown ? -height : height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, bitCount, true);
  view.setUint32(30, options.compression ?? 0, true);
  view.setInt32(38, 11811, true);
  view.setInt32(42, 11811, true);
  view.setUint32(46, palette.length, true);

  if (options.masks) {
    options.masks.slice(0, headerSize === 40 ? 3 : 4).forEach((mask, at) => {
      view.setUint32(54 + at * 4, mask, true);
    });
  }

  if (headerSize >= 108) {
    view.setUint32(70, options.colourSpace ?? 0x73524742, true);

    if (options.calibrated) {
      view.setUint32(110, 0x10000, true);
    }
  }

  palette.forEach(([r, g, b], at) => bytes.set([b, g, r, 0], 14 + headerSize + maskBytes + at * 4));

  for (let y = 0; y < height; y++) {
    const row = offset + stride * (options.topDown ? y : height - 1 - y);

    for (let x = 0; x < width; x++) {
      const value = pixel(x, y);

      if (bitCount === 24) {
        bytes.set([value & 0xff, (value >> 8) & 0xff, (value >> 16) & 0xff], row + x * 3);
      } else if (bitCount === 32) {
        view.setUint32(row + x * 4, value >>> 0, true);
      } else {
        const perByte = 8 / bitCount;
        const at = row + Math.floor(x / perByte);
        const shift = 8 - bitCount * ((x % perByte) + 1);
        bytes[at] = (bytes[at] ?? 0) | (value << shift);
      }
    }
  }

  return bytes;
}

const grey24 = (x: number, y: number): number => xray(x, y) * 0x010101;

interface TiffOptions {
  readonly width: number;
  readonly height: number;
  readonly samples?: 1 | 3;
  readonly depth?: 8 | 16;
  readonly photometric?: number;
  readonly orientation?: number;
  readonly text?: Readonly<Record<number, string>>;
  readonly extra?: readonly [number, number, number, number][];
  readonly sample: (x: number, y: number, channel: number) => number;
}

function tiff(options: TiffOptions): Uint8Array {
  const { width, height, sample } = options;
  const samples = options.samples ?? 1;
  const depth = options.depth ?? 16;
  const bytesPerSample = depth / 8;
  const imageBytes = width * height * samples * bytesPerSample;
  const text = Object.entries(options.text ?? {}).map(
    ([tag, value]) => [Number(tag), `${value}\0`] as const,
  );
  const entries: [number, number, number, number | string][] = [
    [256, 3, 1, width],
    [257, 3, 1, height],
    [258, 3, 1, depth],
    [259, 3, 1, 1],
    [262, 3, 1, options.photometric ?? (samples === 3 ? 2 : 1)],
    [273, 4, 1, 0],
    [274, 3, 1, options.orientation ?? 1],
    [277, 3, 1, samples],
    [278, 3, 1, height],
    [279, 4, 1, imageBytes],
    [282, 5, 1, 300],
    [283, 5, 1, 300],
    [284, 3, 1, 1],
    [296, 3, 1, 2],
    ...(options.extra ?? []),
    ...text.map(
      ([tag, value]) => [tag, 2, value.length, value] as [number, number, number, string],
    ),
  ];
  entries.sort((left, right) => left[0] - right[0]);

  const ifdSize = 2 + entries.length * 12 + 4;
  let heap = 8 + ifdSize;
  const heapStart = heap;
  const placed = entries.map((entry) => {
    const [, type, count, value] = entry;
    const size = type === 5 ? 8 : type === 2 ? count : 0;
    const at = size > 4 ? heap : -1;
    heap += size > 4 ? size : 0;
    return { entry, at, value };
  });
  const dataOffset = heap;
  const bytes = new Uint8Array(dataOffset + imageBytes);
  const view = new DataView(bytes.buffer);

  bytes.set([0x49, 0x49]);
  view.setUint16(2, 42, true);
  view.setUint32(4, 8, true);
  view.setUint16(8, entries.length, true);
  placed.forEach(({ entry: [tag, type, count], at, value }, index) => {
    const base = 10 + index * 12;
    view.setUint16(base, tag, true);
    view.setUint16(base + 2, type, true);
    view.setUint32(base + 4, count, true);

    if (type === 5) {
      view.setUint32(at, Number(value), true);
      view.setUint32(at + 4, 1, true);
      view.setUint32(base + 8, at, true);
    } else if (type === 2) {
      const chars = Uint8Array.from(String(value), (char) => char.charCodeAt(0));
      if (at >= 0) {
        bytes.set(chars, at);
        view.setUint32(base + 8, at, true);
      } else {
        bytes.set(chars, base + 8);
      }
    } else if (type === 3) {
      view.setUint16(base + 8, Number(value), true);
    } else {
      view.setUint32(base + 8, tag === 273 ? dataOffset : Number(value), true);
    }
  });
  expect(heapStart).toBeLessThanOrEqual(dataOffset);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let channel = 0; channel < samples; channel++) {
        const at = dataOffset + ((y * width + x) * samples + channel) * bytesPerSample;
        if (depth === 16) {
          view.setUint16(at, sample(x, y, channel), true);
        } else {
          bytes[at] = sample(x, y, channel);
        }
      }
    }
  }

  return bytes;
}

function filtersUsed(png: Uint8Array, stride: number): Set<number> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [];
  let offset = 8;

  while (offset < png.length) {
    const length = view.getUint32(offset);
    if (String.fromCharCode(...png.subarray(offset + 4, offset + 8)) === "IDAT") {
      parts.push(png.subarray(offset + 8, offset + 8 + length));
    }
    offset += length + 12;
  }

  const raw = unzlibSync(parts[0] ?? new Uint8Array());
  const used = new Set<number>();

  for (let row = 0; row < raw.length; row += stride + 1) {
    used.add(raw[row] ?? -1);
  }

  return used;
}

function chunkTypes(png: Uint8Array): string[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const types: string[] = [];
  let offset = 8;

  while (offset < png.length) {
    types.push(String.fromCharCode(...png.subarray(offset + 4, offset + 8)));
    offset += view.getUint32(offset) + 12;
  }

  return types;
}

function withChunk(png: Uint8Array, type: string, body: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(body.length + 12);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, body.length);
  chunk.set(
    Uint8Array.from(type, (char) => char.charCodeAt(0)),
    4,
  );
  chunk.set(body, 8);
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, 33));
  out.set(chunk, 33);
  out.set(png.subarray(33), 33 + chunk.length);
  return out;
}

describe("encodePng", () => {
  const next = random(7);
  const cases: [RasterImage["channels"], 8 | 16][] = [
    [1, 8],
    [2, 8],
    [3, 8],
    [4, 8],
    [1, 16],
    [2, 16],
    [3, 16],
    [4, 16],
  ];

  it.each(cases)("round-trips %i channel(s) at %i bits exactly", (channels, depth) => {
    for (const width of [1, 2, 7, 33]) {
      const height = 9;
      const length = width * height * channels;
      const data = depth === 16 ? new Uint16Array(length) : new Uint8Array(length);
      data.forEach((_, at) => {
        data[at] = at % 3 === 0 ? (at * 37) % 2 ** depth : next() % 2 ** depth;
      });

      const png = decodePng(encodePng({ width, height, channels, depth, data }));

      expect(png).toMatchObject({ width, height, channels, depth });
      expect(Array.from(png.data)).toEqual(Array.from(data));
    }
  });

  it.each([1, 2, 4, 8] as const)("round-trips a palette image at %i bits", (depth) => {
    const width = 13;
    const height = 5;
    const entries = 2 ** depth;
    const palette = Array.from({ length: entries }, (_, at) => [at, 255 - at, (at * 7) & 0xff]);
    const data = Uint8Array.from(
      { length: Math.ceil((width * depth) / 8) * height },
      () => next() & 0xff,
    );

    const png = decodePng(encodePng({ width, height, channels: 1, depth, data, palette }));

    expect(Array.from(png.data)).toEqual(Array.from(data));
    expect(png.palette).toEqual(palette);
  });

  it("chooses among all five row filters", () => {
    const width = 64;
    const height = 64;
    const data = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const band = Math.floor(y / 13);
        data[y * width + x] = [0, x * 3, y * 3, (x + y) * 2, (x * y) & 0xff, next() & 0xff][
          band
        ] as number;
      }
    }

    const out = encodePng({ width, height, channels: 1, depth: 8, data });

    expect(filtersUsed(out, width).size).toBeGreaterThan(2);
    expect(Array.from(decodePng(out).data)).toEqual(Array.from(data));
  });

  it("refuses text a PNG cannot hold rather than dropping it", () => {
    const image = {
      width: 1,
      height: 1,
      channels: 1 as const,
      depth: 8 as const,
      data: new Uint8Array(1),
    };

    expect(() => encodePng({ ...image, text: { Description: "صورة" } })).toThrow();
  });
});

describe("shrinkLosslessly", () => {
  it("turns a grey 24-bit BMP into a one-channel PNG with every pixel and the DPI kept", () => {
    const source = bmp({ width: WIDTH, height: HEIGHT, bitCount: 24, pixel: grey24 });
    const out = shrinkLosslessly(source, "image/bmp");

    expect(out).not.toBeNull();
    expect(out!.length).toBeLessThan(source.length / 3);

    const png = decodePng(out!);
    expect(png).toMatchObject({ width: WIDTH, height: HEIGHT, channels: 1, depth: 8 });
    expect(png.resolution).toMatchObject({ x: 11811, y: 11811, unit: 1 });

    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        expect(png.data[y * WIDTH + x]).toBe(xray(x, y));
      }
    }
  });

  it("keeps the orientation of a top-down BMP", () => {
    const source = bmp({
      width: WIDTH,
      height: HEIGHT,
      bitCount: 24,
      topDown: true,
      pixel: grey24,
    });
    const png = decodePng(shrinkLosslessly(source, "image/bmp")!);

    expect(png.data[0]).toBe(xray(0, 0));
    expect(png.data[(HEIGHT - 1) * WIDTH]).toBe(xray(0, HEIGHT - 1));
  });

  it("keeps the colour of a colour BMP exactly", () => {
    const colour = (x: number, y: number): number =>
      (x & 0xff) * 0x10000 + (y & 0xff) * 0x100 + ((x * y) & 0xff);
    const png = decodePng(
      shrinkLosslessly(
        bmp({ width: WIDTH, height: HEIGHT, bitCount: 24, pixel: colour }),
        "image/bmp",
      )!,
    );

    expect(png.channels).toBe(3);

    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const at = (y * WIDTH + x) * 3;
        expect([png.data[at], png.data[at + 1], png.data[at + 2]]).toEqual([
          x & 0xff,
          y & 0xff,
          (x * y) & 0xff,
        ]);
      }
    }
  });

  it.each([1, 4, 8] as const)("keeps a %i-bit palette BMP's palette and indices", (bitCount) => {
    const entries = 2 ** bitCount;
    const palette = Array.from(
      { length: entries },
      (_, at) => [(at * 16) & 0xff, 255 - at, at] as const,
    );
    const index = (x: number, y: number): number => (x + y * 3) % entries;
    const out = shrinkLosslessly(
      bmp({ width: WIDTH, height: HEIGHT, bitCount, palette, pixel: index, topDown: true }),
      "image/bmp",
    );
    const png = decodePng(out!);

    expect(png.palette?.map((entry) => entry.slice(0, 3))).toEqual(
      palette.map((entry) => [...entry]),
    );

    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        expect(png.data[y * WIDTH + x]).toBe(index(x, y));
      }
    }
  });

  it("keeps the alpha of a 32-bit BMP with an alpha mask", () => {
    const pixel = (x: number, y: number): number => (((x + y) & 0xff) << 24) | grey24(x, y);
    const source = bmp({
      width: WIDTH,
      height: HEIGHT,
      bitCount: 32,
      compression: 3,
      headerSize: 108,
      masks: [0xff0000, 0xff00, 0xff, 0xff000000],
      pixel,
    });
    const png = decodePng(shrinkLosslessly(source, "image/bmp")!);

    expect(png.channels).toBe(2);
    expect(png.data[(5 * WIDTH + 9) * 2]).toBe(xray(9, 5));
    expect(png.data[(5 * WIDTH + 9) * 2 + 1]).toBe(14);
  });

  it("leaves a BMP alone when its layout or colour cannot be reproduced exactly", () => {
    const base = { width: 40, height: 20, pixel: grey24 } as const;

    expect(shrinkLosslessly(bmp({ ...base, bitCount: 8, compression: 1 }), "image/bmp")).toBeNull();
    expect(
      shrinkLosslessly(
        bmp({ ...base, bitCount: 32, pixel: (x, y) => (((x * 5) & 0xff) << 24) | grey24(x, y) }),
        "image/bmp",
      ),
    ).toBeNull();
    expect(
      shrinkLosslessly(
        bmp({ ...base, bitCount: 24, headerSize: 108, colourSpace: 0x4d424544 }),
        "image/bmp",
      ),
    ).toBeNull();
    expect(
      shrinkLosslessly(
        bmp({ ...base, bitCount: 24, headerSize: 108, colourSpace: 0, calibrated: true }),
        "image/bmp",
      ),
    ).toBeNull();
  });

  it("keeps a 16-bit grey TIFF at 16 bits, even when its values would fit in 8", () => {
    const wide = (x: number, y: number): number => (xray(x, y) << 8) | ((x + y) & 0xff);
    const scaled = (x: number, y: number): number => xray(x, y) * 257;

    for (const sample of [wide, scaled]) {
      const png = decodePng(
        shrinkLosslessly(tiff({ width: WIDTH, height: HEIGHT, sample }), "image/tiff")!,
      );

      expect(png).toMatchObject({ channels: 1, depth: 16 });
      expect(png.resolution).toMatchObject({ x: 11811, y: 11811 });

      for (let y = 0; y < HEIGHT; y++) {
        for (let x = 0; x < WIDTH; x++) {
          expect(png.data[y * WIDTH + x]).toBe(sample(x, y));
        }
      }
    }
  });

  it("carries a TIFF's descriptive tags into the PNG as text", () => {
    const source = tiff({
      width: WIDTH,
      height: HEIGHT,
      text: {
        270: "Panoramic, patient seated",
        271: "Acme Imaging",
        305: "XRayStudio 4.2",
        306: "2026:11:30 09:15:00",
      },
      sample: (x, y) => xray(x, y) * 200,
    });
    const png = decodePng(shrinkLosslessly(source, "image/tiff")!);

    expect(png.text).toEqual({
      Description: "Panoramic, patient seated",
      "TIFF Make": "Acme Imaging",
      Software: "XRayStudio 4.2",
      "Creation Time": "2026:11:30 09:15:00",
    });
  });

  it("leaves a TIFF alone when converting it would change how it reads", () => {
    const base = { width: 40, height: 20, sample: (x: number, y: number) => xray(x, y) * 200 };

    expect(shrinkLosslessly(tiff({ ...base, photometric: 0 }), "image/tiff")).toBeNull();
    expect(shrinkLosslessly(tiff({ ...base, orientation: 3 }), "image/tiff")).toBeNull();
    expect(shrinkLosslessly(tiff({ ...base, extra: [[34665, 4, 1, 0]] }), "image/tiff")).toBeNull();
    expect(shrinkLosslessly(tiff({ ...base, extra: [[301, 3, 1, 0]] }), "image/tiff")).toBeNull();
    expect(shrinkLosslessly(tiff({ ...base, extra: [[318, 5, 2, 0]] }), "image/tiff")).toBeNull();
    expect(shrinkLosslessly(tiff(base), "image/tiff")).not.toBeNull();
    expect(
      shrinkLosslessly(tiff({ ...base, extra: [[34675, 7, 600, 0]] }), "image/tiff"),
    ).toBeNull();
  });

  it("re-encodes a grey picture stored as RGBA PNG into one channel", () => {
    const data = new Uint8Array(WIDTH * HEIGHT * 4);

    for (let at = 0; at < WIDTH * HEIGHT; at++) {
      const value = xray(at % WIDTH, Math.floor(at / WIDTH));
      data.set([value, value, value, 255], at * 4);
    }

    const source = encodePng({
      width: WIDTH,
      height: HEIGHT,
      channels: 4,
      depth: 8,
      data,
      text: { Title: "Ceph" },
    });
    const out = shrinkLosslessly(source, "image/png")!;
    const png = decodePng(out);

    expect(png.channels).toBe(1);
    expect(png.text).toEqual({ Title: "Ceph" });
    expect(png.data.every((value, at) => value === data[at * 4])).toBe(true);
  });

  it("leaves a PNG alone when it carries colour or metadata a re-encode would drop", () => {
    const data = Uint8Array.from({ length: WIDTH * HEIGHT * 3 }, (_, at) =>
      xray(at % WIDTH, at % HEIGHT),
    );
    const source = encodePng({ width: WIDTH, height: HEIGHT, channels: 3, depth: 8, data });

    expect(chunkTypes(source)).not.toContain("gAMA");
    expect(
      shrinkLosslessly(withChunk(source, "gAMA", new Uint8Array([0, 0, 0xb1, 0x8f])), "image/png"),
    ).toBeNull();
    expect(shrinkLosslessly(withChunk(source, "iCCP", new Uint8Array(20)), "image/png")).toBeNull();
    expect(shrinkLosslessly(withChunk(source, "eXIf", new Uint8Array(8)), "image/png")).toBeNull();
  });

  it("leaves an image over the pixel limit alone, before decoding it", () => {
    const header = encodePng({
      width: 1,
      height: 1,
      channels: 1,
      depth: 8,
      data: new Uint8Array(1),
    });
    const view = new DataView(header.buffer);
    view.setUint32(16, 10_000);
    view.setUint32(20, 3_000);

    expect(shrinkLosslessly(header, "image/png")).toBeNull();
  });

  it("leaves a file it cannot improve or does not understand alone", () => {
    expect(shrinkLosslessly(new Uint8Array([0x42, 0x4d, 1, 2, 3]), "image/bmp")).toBeNull();
    expect(shrinkLosslessly(new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg")).toBeNull();

    const tiny = shrinkLosslessly(
      bmp({ width: 1, height: 1, bitCount: 24, pixel: () => 0x010203 }),
      "image/bmp",
    );
    expect(tiny ? shrinkLosslessly(tiny, "image/png") : null).toBeNull();
  });
});

describe("losslessFileName", () => {
  it("names the converted file .png", () => {
    expect(losslessFileName("جعفر_خالد_S0_I0.BMP")).toBe("جعفر_خالد_S0_I0.png");
    expect(losslessFileName("scan.tif")).toBe("scan.png");
    expect(losslessFileName("photo.png")).toBe("photo.png");
    expect(losslessFileName("noext")).toBe("noext.png");
  });
});
