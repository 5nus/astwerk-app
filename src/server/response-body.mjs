// Functions for outgoing HTTP requests. An aborted fetch is not enough once
// the headers have arrived. Keep a handle to the reader until the last byte.
export class BodyTooLarge extends Error {}

export function discardBody(body) {
  // A transport can take arbitrarily long to acknowledge cancellation.
  body?.cancel().catch(() => {});
}

/** Consume chunks in order, cancelling on timeout, early return or error. */
export async function* responseChunks(response, signal) {
  const reader = response.body.getReader(), stop = () => discardBody(reader);
  let complete = false;
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) { complete = true; break; }
      if (value.byteLength) yield value;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    if (!complete) stop();
    reader.releaseLock();
  }
}

export async function responseText(response, signal, limit) {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  for await (const chunk of responseChunks(response, signal)) {
    size += chunk.byteLength;
    if (size > limit) throw new BodyTooLarge();
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}
