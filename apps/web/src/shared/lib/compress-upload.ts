import { LOSSLESS_SOURCE_MIME_TYPES, losslessFileName, shrinkLosslessly } from "@clinic/image";

function shrinkInWorker(bytes: Uint8Array, mime: string): Promise<Uint8Array | null> {
  if (typeof Worker === "undefined") {
    return Promise.resolve(shrinkLosslessly(bytes, mime));
  }

  return new Promise((resolve) => {
    const worker = new Worker(new URL("./lossless-image.worker.ts", import.meta.url), {
      type: "module",
    });
    const finish = (result: Uint8Array | null): void => {
      worker.terminate();
      resolve(result);
    };

    worker.addEventListener("message", (event: MessageEvent<Uint8Array | null>) =>
      finish(event.data),
    );
    worker.addEventListener("error", () => finish(null));
    worker.postMessage({ bytes, mime }, [bytes.buffer]);
  });
}

export async function compressForUpload(file: File): Promise<File> {
  if (!LOSSLESS_SOURCE_MIME_TYPES.includes(file.type)) {
    return file;
  }

  try {
    const shrunk = await shrinkInWorker(new Uint8Array(await file.arrayBuffer()), file.type);

    return shrunk
      ? new File([shrunk as Uint8Array<ArrayBuffer>], losslessFileName(file.name), {
          type: "image/png",
          lastModified: file.lastModified,
        })
      : file;
  } catch {
    return file;
  }
}
