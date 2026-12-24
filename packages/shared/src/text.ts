// Spec 7.4 item 1: a payload is at most 64 KB. Producers cut longer text to
// 32 KB and set truncated to true. Count bytes so multi-byte text still fits.
export const MAX_EVENT_TEXT_BYTES = 32 * 1024;

const decoder = new TextDecoder("utf-8");

export function truncateEventText(text: string): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= MAX_EVENT_TEXT_BYTES) return { text, truncated: false };
  const bytes = Buffer.from(text, "utf8").subarray(0, MAX_EVENT_TEXT_BYTES);
  // stream: true drops an incomplete trailing UTF-8 sequence instead of
  // emitting a replacement character.
  return { text: decoder.decode(bytes, { stream: true }), truncated: true };
}
