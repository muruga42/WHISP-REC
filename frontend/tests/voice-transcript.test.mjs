import assert from "node:assert/strict";
import test from "node:test";
import { originalTranscriptForReport } from "../lib/voice.ts";

test(
  "keeps the provider's original transcript instead of its normalized copy",
  () => {
    const original = "hello,  world ";
    const normalized = "Hello, world.";

    assert.equal(originalTranscriptForReport(original, normalized), original);
  },
);

test("uses the normalized transcript only when the original is empty", () => {
  assert.equal(
    originalTranscriptForReport("  ", "Hello, world."),
    "Hello, world.",
  );
});
