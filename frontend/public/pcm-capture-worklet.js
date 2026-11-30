class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.blockSize = 4096;
    this.buffer = new Int16Array(this.blockSize);
    this.offset = 0;
    this.paused = false;
    this.port.onmessage = ({ data }) => {
      if (data.type === "pause") {
        this.flushSamples();
        this.paused = true;
        this.port.postMessage({ type: "paused" });
      } else if (data.type === "resume") {
        this.paused = false;
        this.port.postMessage({ type: "resumed" });
      } else if (data.type === "flush") {
        this.flushSamples();
        this.port.postMessage({ type: "flushed" });
      }
    };
  }

  flushSamples() {
    if (this.offset === 0) {
      return;
    }
    const samples = this.buffer.slice(0, this.offset);
    this.port.postMessage({ type: "samples", samples: samples.buffer }, [
      samples.buffer,
    ]);
    this.buffer = new Int16Array(this.blockSize);
    this.offset = 0;
  }

  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    const output = outputs[0]?.[0];
    output?.fill(0);
    if (!input || this.paused) {
      return true;
    }

    for (const sample of input) {
      const normalized = Math.max(-1, Math.min(1, sample));
      this.buffer[this.offset] =
        normalized < 0 ? normalized * 0x8000 : normalized * 0x7fff;
      this.offset += 1;
      if (this.offset === this.blockSize) {
        this.flushSamples();
      }
    }
    return true;
  }
}

registerProcessor("pcm-capture", PcmCaptureProcessor);
