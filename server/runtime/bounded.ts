export async function boundedJson(response: Response, limit = 256 * 1024) {
  const reader = response.body?.getReader();
  if (!reader) throw Error("Missing response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        throw Error("Response too large");
      }
      chunks.push(value);
    }
    return JSON.parse(
      new TextDecoder("utf8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } finally {
    reader.releaseLock();
  }
}
