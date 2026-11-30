import assert from "node:assert/strict";
import test from "node:test";
import {
  AudioChunkBuffer,
  createPcmWavBlob,
  isValidAudioPreviewMetadata,
  requestMicrophoneStream,
} from "../lib/audio-recording.mjs";

test("requests microphone synchronously and returns an approved stream", async () => {
  const stream = { id: "approved-stream" };
  let requests = 0;
  const pending = requestMicrophoneStream(
    () => {
      requests += 1;
      return Promise.resolve(stream);
    },
    100,
    () => assert.fail("A granted stream must not be stopped."),
  );

  assert.equal(requests, 1);
  assert.equal(await pending, stream);
});

test("surfaces denied permission and allows a subsequent retry", async () => {
  const denied = Object.assign(new Error("blocked"), {
    name: "NotAllowedError",
  });
  await assert.rejects(
    requestMicrophoneStream(
      () => Promise.reject(denied),
      100,
      () => assert.fail("A denied request has no stream to stop."),
    ),
    (error) => error === denied,
  );

  const stream = { id: "retry-stream" };
  assert.equal(
    await requestMicrophoneStream(
      () => Promise.resolve(stream),
      100,
      () => assert.fail("A retried grant must not be stopped."),
    ),
    stream,
  );
});

test("times out a dismissed permission prompt and stops a late stream", async () => {
  let resolvePermission;
  let stoppedTracks = 0;
  const pending = requestMicrophoneStream(
    () =>
      new Promise((resolve) => {
        resolvePermission = resolve;
      }),
    5,
    (stream) => stream.getTracks().forEach((track) => track.stop()),
  );

  await assert.rejects(pending, { message: "microphone_timeout" });
  resolvePermission({
    getTracks: () => [{ stop: () => stoppedTracks++ }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stoppedTracks, 1);
});

test("collects non-empty recorder chunks and preserves the audio type", async () => {
  const buffer = new AudioChunkBuffer();
  buffer.append(new Blob([]));
  buffer.append(new Blob([new Uint8Array([1, 2])], { type: "audio/webm" }));
  buffer.append(new Blob([new Uint8Array([3, 4, 5])], { type: "audio/webm" }));

  const result = buffer.finalize("audio/webm;codecs=opus", 1024);

  assert.equal(result.kind, "ready");
  if (result.kind !== "ready") {
    return;
  }
  assert.equal(result.byteLength, 5);
  assert.equal(result.blob.size, 5);
  assert.equal(result.blob.type, "audio/webm");
  assert.deepEqual(
    [...new Uint8Array(await result.blob.arrayBuffer())],
    [1, 2, 3, 4, 5],
  );
});

test("rejects empty recordings and recorder failures", () => {
  const empty = new AudioChunkBuffer().finalize("audio/webm", 1024);
  assert.deepEqual(empty, { kind: "empty" });

  const failed = new AudioChunkBuffer();
  failed.append(new Blob([new Uint8Array([1])]));
  failed.markError();
  assert.deepEqual(failed.finalize("audio/webm", 1024), { kind: "error" });
});

test("rejects recordings over the configured size limit", () => {
  const buffer = new AudioChunkBuffer();
  buffer.append(new Blob([new Uint8Array([1, 2, 3])]));

  assert.deepEqual(buffer.finalize("audio/webm", 2), { kind: "too-large" });
});

test("encodes captured PCM samples as a valid non-empty WAV blob", async () => {
  const result = createPcmWavBlob(
    [new Int16Array([0, 16384]), new Int16Array([-16384])],
    48_000,
    1024,
  );

  assert.equal(result.kind, "ready");
  if (result.kind !== "ready") {
    return;
  }
  assert.equal(result.blob.type, "audio/wav");
  assert.equal(result.byteLength, 50);
  assert.equal(result.blob.size, 50);
  const bytes = new Uint8Array(await result.blob.arrayBuffer());
  const view = new DataView(bytes.buffer);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 4)), "RIFF");
  assert.equal(new TextDecoder().decode(bytes.slice(8, 12)), "WAVE");
  assert.equal(view.getUint32(24, true), 48_000);
  assert.equal(view.getUint32(40, true), 6);
  assert.deepEqual(
    [view.getInt16(44, true), view.getInt16(46, true), view.getInt16(48, true)],
    [0, 16384, -16384],
  );
});

test("rejects empty PCM and invalid preview metadata", () => {
  assert.deepEqual(createPcmWavBlob([], 48_000, 1024), { kind: "empty" });
  assert.equal(isValidAudioPreviewMetadata(1, 2.5), true);
  assert.equal(isValidAudioPreviewMetadata(0, 2.5), false);
  assert.equal(isValidAudioPreviewMetadata(1, 0), false);
  assert.equal(isValidAudioPreviewMetadata(1, Number.NaN), false);
});
