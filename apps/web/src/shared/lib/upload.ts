export async function uploadToStorage(
  uploadUrl: string,
  body: Blob,
  contentType: string = body.type,
): Promise<void> {
  const response = await fetch(uploadUrl, {
    method: "PUT",
    headers: { "content-type": contentType, ...conditionalHeaders(uploadUrl) },
    body,
  });

  if (!response.ok) {
    throw new Error(`Upload failed with status ${response.status}`);
  }
}

export function conditionalHeaders(uploadUrl: string): Record<string, string> {
  const signed = new URL(uploadUrl).searchParams.get("X-Amz-SignedHeaders")?.split(";") ?? [];

  return signed.includes("if-none-match") ? { "if-none-match": "*" } : {};
}
