import { describe, expect, it } from "vitest";
import { MAX_EVENT_TEXT_BYTES, truncateEventText } from "../src/text.js";

describe("truncateEventText", () => {
  it("keeps text at the spec limit unchanged", () => {
    const text = "a".repeat(MAX_EVENT_TEXT_BYTES);
    expect(truncateEventText(text)).toEqual({ text, truncated: false });
  });

  it("cuts longer text to 32 KB and sets truncated", () => {
    const result = truncateEventText("a".repeat(MAX_EVENT_TEXT_BYTES + 10));
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.text, "utf8")).toBe(MAX_EVENT_TEXT_BYTES);
  });

  it("does not split a multi-byte character", () => {
    const text = "é".repeat(MAX_EVENT_TEXT_BYTES);
    const result = truncateEventText(text);
    expect(result.truncated).toBe(true);
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(MAX_EVENT_TEXT_BYTES);
    expect(result.text).not.toContain("\uFFFD");
  });
});
