import { shrinkLosslessly } from "@clinic/image";

const scope = globalThis as unknown as Worker;

scope.addEventListener("message", (event: MessageEvent<{ bytes: Uint8Array; mime: string }>) => {
  const shrunk = shrinkLosslessly(event.data.bytes, event.data.mime);

  scope.postMessage(shrunk, shrunk ? [shrunk.buffer] : []);
});
