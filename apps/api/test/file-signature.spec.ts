import { matchesSignature } from "@api/modules/storage/lib/file-signature";

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const text = (value: string): number[] => [...value].map((char) => char.charCodeAt(0));

describe("file signatures", () => {
  it("knows each allowed type by its first bytes", () => {
    expect(
      matchesSignature("image/png", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)),
    ).toBe(true);
    expect(matchesSignature("image/jpeg", bytes(0xff, 0xd8, 0xff, 0xe0))).toBe(true);
    expect(matchesSignature("application/pdf", bytes(...text("%PDF-1.7")))).toBe(true);
    expect(
      matchesSignature("image/webp", bytes(...text("RIFF"), 0, 0, 0, 0, ...text("WEBPVP8 "))),
    ).toBe(true);
    expect(matchesSignature("image/tiff", bytes(0x49, 0x49, 0x2a, 0x00))).toBe(true);
    expect(matchesSignature("image/bmp", bytes(...text("BM")))).toBe(true);
    expect(
      matchesSignature(
        "application/dicom",
        bytes(...new Array<number>(128).fill(0), ...text("DICM")),
      ),
    ).toBe(true);
  });

  it("refuses bytes that are another type than the one declared", () => {
    expect(matchesSignature("image/png", bytes(...text("%PDF-1.7")))).toBe(false);
    expect(matchesSignature("application/pdf", bytes(...text("<html>")))).toBe(false);
    expect(matchesSignature("image/jpeg", bytes())).toBe(false);
    expect(matchesSignature("application/zip", bytes(0x50, 0x4b, 0x03, 0x04))).toBe(false);
  });
});
