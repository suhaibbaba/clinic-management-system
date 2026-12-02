export type SampleDepth = 1 | 2 | 4 | 8 | 16;

export interface PixelsPerMetre {
  readonly x: number;
  readonly y: number;
}

export interface RasterImage {
  readonly width: number;
  readonly height: number;
  readonly channels: 1 | 2 | 3 | 4;
  readonly depth: SampleDepth;
  readonly data: Uint8Array | Uint16Array;
  readonly palette?: readonly (readonly number[])[];
  readonly resolution?: PixelsPerMetre;
  readonly text?: Readonly<Record<string, string>>;
}

export function rowBytes(image: Pick<RasterImage, "width" | "channels" | "depth">): number {
  return Math.ceil((image.width * image.channels * image.depth) / 8);
}

function maxSample(image: RasterImage): number {
  return 2 ** image.depth - 1;
}

export function reduceChannels(image: RasterImage): RasterImage {
  if (image.palette || image.depth < 8) {
    return image;
  }

  const { channels, data } = image;
  const pixels = image.width * image.height;
  const opaque = maxSample(image);
  const hasColour = channels >= 3;
  const hasAlpha = channels === 2 || channels === 4;

  let isGrey = hasColour;
  let isOpaque = hasAlpha;

  for (let pixel = 0; pixel < pixels && (isGrey || isOpaque); pixel++) {
    const start = pixel * channels;

    if (isGrey && (data[start] !== data[start + 1] || data[start] !== data[start + 2])) {
      isGrey = false;
    }

    if (isOpaque && data[start + channels - 1] !== opaque) {
      isOpaque = false;
    }
  }

  const keepAlpha = hasAlpha && !isOpaque;
  const colourChannels = hasColour && !isGrey ? 3 : 1;
  const target = (colourChannels + (keepAlpha ? 1 : 0)) as RasterImage["channels"];

  if (target === channels) {
    return image;
  }

  const reduced =
    image.depth === 16 ? new Uint16Array(pixels * target) : new Uint8Array(pixels * target);

  for (let pixel = 0; pixel < pixels; pixel++) {
    const from = pixel * channels;
    const to = pixel * target;

    for (let channel = 0; channel < colourChannels; channel++) {
      reduced[to + channel] = data[from + channel] ?? 0;
    }

    if (keepAlpha) {
      reduced[to + colourChannels] = data[from + channels - 1] ?? 0;
    }
  }

  return { ...image, channels: target, data: reduced };
}

function rgba(image: RasterImage, pixel: number): [number, number, number, number] {
  const { channels, data } = image;
  const at = pixel * channels;
  const first = data[at] ?? -1;
  const colour = channels >= 3;
  const alpha =
    channels === 2 || channels === 4 ? (data[at + channels - 1] ?? -1) : maxSample(image);

  return colour
    ? [first, data[at + 1] ?? -1, data[at + 2] ?? -1, alpha]
    : [first, first, first, alpha];
}

function sameIndexedPixels(source: RasterImage, output: RasterImage): boolean {
  if (source.data.length !== output.data.length) {
    return false;
  }

  for (let index = 0; index < source.data.length; index++) {
    if (source.data[index] !== output.data[index]) {
      return false;
    }
  }

  const sourcePalette = source.palette ?? [];
  const outputPalette = output.palette ?? [];

  return (
    sourcePalette.length === outputPalette.length &&
    sourcePalette.every((entry, index) => {
      const other = outputPalette[index] ?? [];
      return [0, 1, 2, 3].every((channel) => (entry[channel] ?? 255) === (other[channel] ?? 255));
    })
  );
}

export function sameImage(source: RasterImage, output: RasterImage): boolean {
  if (
    source.width !== output.width ||
    source.height !== output.height ||
    source.depth !== output.depth ||
    Boolean(source.palette) !== Boolean(output.palette) ||
    source.resolution?.x !== output.resolution?.x ||
    source.resolution?.y !== output.resolution?.y
  ) {
    return false;
  }

  const sourceText = Object.entries(source.text ?? {});
  const outputText = output.text ?? {};

  if (
    sourceText.length !== Object.keys(outputText).length ||
    sourceText.some(([keyword, text]) => outputText[keyword] !== text)
  ) {
    return false;
  }

  if (source.palette) {
    return source.channels === output.channels && sameIndexedPixels(source, output);
  }

  const pixels = source.width * source.height;

  if (output.data.length !== pixels * output.channels) {
    return false;
  }

  for (let pixel = 0; pixel < pixels; pixel++) {
    const expected = rgba(source, pixel);
    const actual = rgba(output, pixel);

    if (
      expected[0] !== actual[0] ||
      expected[1] !== actual[1] ||
      expected[2] !== actual[2] ||
      expected[3] !== actual[3]
    ) {
      return false;
    }
  }

  return true;
}
