export class AudioChunkBuffer {
  #chunks = [];
  #byteLength = 0;
  #failed = false;

  get byteLength() {
    return this.#byteLength;
  }

  append(chunk) {
    if (this.#failed || !chunk || chunk.size === 0) {
      return;
    }
    this.#chunks.push(chunk);
    this.#byteLength += chunk.size;
  }

  markError() {
    this.#failed = true;
  }

  reset() {
    this.#chunks = [];
    this.#byteLength = 0;
    this.#failed = false;
  }

  finalize(mimeType, maximumBytes) {
    if (this.#failed) {
      return { kind: "error" };
    }
    if (this.#byteLength === 0) {
      return { kind: "empty" };
    }
    if (this.#byteLength > maximumBytes) {
      return { kind: "too-large" };
    }
    const type = (mimeType || this.#chunks[0]?.type || "")
      .split(";", 1)[0]
      .trim()
      .toLowerCase();
    return {
      kind: "ready",
      blob: new Blob(this.#chunks, { type }),
      byteLength: this.#byteLength,
    };
  }
}

export function requestMicrophoneStream(
  getUserMedia,
  timeoutMs,
  stopLateStream,
) {
  let expired = false;
  let timeoutId;
  const mediaRequest = getUserMedia();
  const guardedRequest = Promise.resolve(mediaRequest).then(
    (stream) => {
      if (expired) {
        stopLateStream(stream);
        throw new Error("microphone_request_expired");
      }
      expired = true;
      return stream;
    },
    (error) => {
      expired = true;
      throw error;
    },
  );
  const timeout = new Promise((_, reject) => {
    timeoutId = setTimeout(
      () => {
        expired = true;
        reject(new Error("microphone_timeout"));
      },
      timeoutMs,
    );
  });
  return Promise.race([guardedRequest, timeout]).finally(() =>
    clearTimeout(timeoutId),
  );
}

export function createPcmWavBlob(chunks, sampleRate, maximumBytes) {
  const nonEmptyChunks = chunks.filter((chunk) => chunk.length > 0);
  const sampleCount = nonEmptyChunks.reduce(
    (total, chunk) => total + chunk.length,
    0,
  );
  if (sampleCount === 0) {
    return { kind: "empty" };
  }
  if (!Number.isFinite(sampleRate) || sampleRate <= 0) {
    return { kind: "error" };
  }

  const byteLength = 44 + sampleCount * 2;
  if (byteLength > maximumBytes) {
    return { kind: "too-large" };
  }

  const buffer = new ArrayBuffer(byteLength);
  const view = new DataView(buffer);
  const writeText = (offset, value) => {
    for (let index = 0; index < value.length; index += 1) {
      view.setUint8(offset + index, value.charCodeAt(index));
    }
  };
  writeText(0, "RIFF");
  view.setUint32(4, byteLength - 8, true);
  writeText(8, "WAVE");
  writeText(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeText(36, "data");
  view.setUint32(40, sampleCount * 2, true);

  let offset = 44;
  for (const chunk of nonEmptyChunks) {
    for (const sample of chunk) {
      view.setInt16(offset, sample, true);
      offset += 2;
    }
  }

  return {
    kind: "ready",
    blob: new Blob([buffer], { type: "audio/wav" }),
    byteLength,
  };
}

export function isValidAudioPreviewMetadata(readyState, duration) {
  return readyState >= 1 && Number.isFinite(duration) && duration > 0;
}

export async function createPcmWavCapture(
  stream,
  maximumBytes,
  onLimit,
  onError,
) {
  const context = new AudioContext();
  if (!context.audioWorklet) {
    await context.close();
    throw new Error("audio_worklet_unsupported");
  }

  try {
    await context.audioWorklet.addModule(
      new URL("/pcm-capture-worklet.js", window.location.origin),
    );
  } catch (error) {
    await context.close();
    throw error;
  }

  const source = context.createMediaStreamSource(stream);
  const processor = new AudioWorkletNode(context, "pcm-capture", {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
  });
  const mute = context.createGain();
  mute.gain.value = 0;
  const chunks = [];
  let sampleCount = 0;
  let limitExceeded = false;
  let limitNotified = false;
  let closed = false;
  let stopping = false;
  let processorFailed = false;
  let stopPromise;
  let flushResolver;
  let flushRejecter;

  processor.port.onmessage = ({ data }) => {
    if (data.type === "samples" && !limitExceeded) {
      const samples = new Int16Array(data.samples);
      if (44 + (sampleCount + samples.length) * 2 > maximumBytes) {
        limitExceeded = true;
        if (!limitNotified) {
          limitNotified = true;
          onLimit();
        }
        return;
      }
      chunks.push(samples);
      sampleCount += samples.length;
    } else if (data.type === "flushed") {
      flushResolver?.();
    }
  };

  processor.onprocessorerror = () => {
    processorFailed = true;
    const error = new Error("audio_worklet_failed");
    onError(error);
    flushRejecter?.(error);
  };

  try {
    source.connect(processor);
    processor.connect(mute);
    mute.connect(context.destination);
    await context.resume();
  } catch (error) {
    source.disconnect();
    processor.disconnect();
    mute.disconnect();
    if (context.state !== "closed") {
      await context.close();
    }
    throw error;
  }

  async function close() {
    if (closed) {
      return;
    }
    closed = true;
    source.disconnect();
    processor.disconnect();
    mute.disconnect();
    processor.port.close();
    if (context.state !== "closed") {
      await context.close();
    }
  }

  return {
    pause() {
      processor.port.postMessage({ type: "pause" });
    },
    resume() {
      processor.port.postMessage({ type: "resume" });
    },
    stop() {
      if (stopPromise) {
        return stopPromise;
      }
      stopping = true;
      if (processorFailed) {
        stopPromise = close().then(() => ({ kind: "error" }));
        return stopPromise;
      }
      stopPromise = new Promise((resolve, reject) => {
        flushResolver = () => {
          flushResolver = undefined;
          flushRejecter = undefined;
          void close()
            .then(() =>
              resolve(
                processorFailed
                  ? { kind: "error" }
                  : limitExceeded
                  ? { kind: "too-large" }
                  : createPcmWavBlob(chunks, context.sampleRate, maximumBytes),
              ),
            )
            .catch(reject);
        };
        flushRejecter = (error) => {
          flushResolver = undefined;
          flushRejecter = undefined;
          void close().finally(() => reject(error));
        };
        processor.port.postMessage({ type: "flush" });
      });
      return stopPromise;
    },
    async cancel() {
      if (stopping) {
        return;
      }
      chunks.length = 0;
      await close();
    },
  };
}
