export function losslessFileName(name: string): string {
  return `${name.replace(/\.(bmp|dib|tiff?|png)$/i, "")}.png`;
}
