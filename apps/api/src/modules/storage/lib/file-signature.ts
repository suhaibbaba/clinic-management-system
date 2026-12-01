const ascii = (text: string): number[] => [...text].map((char) => char.charCodeAt(0));

const startsWith = (bytes: Uint8Array, expected: readonly number[], offset = 0): boolean =>
  bytes.length >= offset + expected.length &&
  expected.every((byte, index) => bytes[offset + index] === byte);

const SIGNATURES: Readonly<Record<string, (bytes: Uint8Array) => boolean>> = {
  "image/jpeg": (bytes) => startsWith(bytes, [0xff, 0xd8, 0xff]),
  "image/png": (bytes) => startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  "image/webp": (bytes) => startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8),
  "image/tiff": (bytes) =>
    startsWith(bytes, [0x49, 0x49, 0x2a, 0x00]) || startsWith(bytes, [0x4d, 0x4d, 0x00, 0x2a]),
  "image/bmp": (bytes) => startsWith(bytes, ascii("BM")),
  "application/pdf": (bytes) => startsWith(bytes, ascii("%PDF-")),
  "application/dicom": (bytes) => startsWith(bytes, ascii("DICM"), 128),
};

export const SIGNATURE_BYTES = 132;

export function matchesSignature(mime: string, bytes: Uint8Array): boolean {
  return SIGNATURES[mime]?.(bytes) ?? false;
}
