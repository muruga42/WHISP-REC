export type AudioBlobResult =
  | { kind: "ready"; blob: Blob; byteLength: number }
  | { kind: "empty" }
  | { kind: "too-large" }
  | { kind: "error" };

export class AudioChunkBuffer {
  readonly byteLength: number;
  append(chunk: Blob): void;
  markError(): void;
  reset(): void;
  finalize(mimeType: string, maximumBytes: number): AudioBlobResult;
}

export function requestMicrophoneStream(
  getUserMedia: () => Promise<MediaStream>,
  timeoutMs: number,
  stopLateStream: (stream: MediaStream) => void,
): Promise<MediaStream>;

export type PcmWavCapture = {
  pause(): void;
  resume(): void;
  stop(): Promise<AudioBlobResult>;
  cancel(): Promise<void>;
};

export function createPcmWavBlob(
  chunks: Int16Array[],
  sampleRate: number,
  maximumBytes: number,
): AudioBlobResult;

export function isValidAudioPreviewMetadata(
  readyState: number,
  duration: number,
): boolean;

export function createPcmWavCapture(
  stream: MediaStream,
  maximumBytes: number,
  onLimit: () => void,
  onError: (error: Error) => void,
): Promise<PcmWavCapture>;
