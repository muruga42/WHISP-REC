"use client";

import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/components/locale-provider";
import {
  browserLocaleForVoice,
  languageHintForVoice,
  type VoiceLanguage,
  voiceLanguages,
} from "@/lib/voice";
import {
  AudioChunkBuffer,
  createPcmWavCapture,
  isValidAudioPreviewMetadata,
  requestMicrophoneStream,
  type AudioBlobResult,
  type PcmWavCapture,
} from "@/lib/audio-recording.mjs";
import { createSpeechRecognition, type WebSpeechRecognition } from "@/lib/web-speech";

const maximumRecordingBytes = 25 * 1024 * 1024;
const microphonePermissionTimeoutMs = 20_000;
const supportedMimeTypes = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/wav",
];

type CaptureStatus =
  | "idle"
  | "requesting"
  | "recording"
  | "paused"
  | "processing"
  | "preview";

type CentralVoiceEngineProps = {
  language: VoiceLanguage;
  onLanguageChange: (language: VoiceLanguage) => void;
  transcript: string;
  onTranscriptChange: (transcript: string) => void;
  originalTranscript: string;
  onOriginalTranscriptChange: (transcript: string) => void;
  transcribing: boolean;
  transcriptionStatus: string;
  transcriptionError: string;
  uploadProgress: number | null;
  lowConfidence: boolean | null;
  transcriptId?: string;
  transcriptLabel?: string;
  transcriptHint?: string;
  transcriptPlaceholder?: string;
  readOnlyTranscript?: boolean;
  secureTranscriptionEnabled?: boolean;
  browserDictationEnabled?: boolean;
  onSecureTranscribe: (
    audio: Blob,
    durationMs: number,
    languageHint: string,
  ) => void;
};

function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

function formatDuration(durationMs: number) {
  const seconds = Math.floor(durationMs / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(
    seconds % 60,
  ).padStart(2, "0")}`;
}

export function CentralVoiceEngine({
  language,
  onLanguageChange,
  transcript,
  onTranscriptChange,
  originalTranscript,
  onOriginalTranscriptChange,
  transcribing,
  transcriptionStatus,
  transcriptionError,
  uploadProgress,
  lowConfidence,
  transcriptId = "problem-transcript",
  transcriptLabel,
  transcriptHint,
  transcriptPlaceholder,
  readOnlyTranscript = true,
  secureTranscriptionEnabled = true,
  browserDictationEnabled = true,
  onSecureTranscribe,
}: CentralVoiceEngineProps) {
  const { messages } = useLocale();
  const [status, setStatus] = useState<CaptureStatus>("idle");
  const [durationMs, setDurationMs] = useState(0);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [recordingError, setRecordingError] = useState("");
  const [transcriptionWarning, setTranscriptionWarning] = useState("");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const pcmCaptureRef = useRef<PcmWavCapture | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recognitionRef = useRef<WebSpeechRecognition | null>(null);
  const chunksRef = useRef(new AudioChunkBuffer());
  const overLimitRef = useRef(false);
  const cancelledRef = useRef(false);
  const permissionRequestRef = useRef(0);
  const permissionPendingRef = useRef(false);
  const startedAtRef = useRef(0);
  const accumulatedDurationRef = useRef(0);
  const transcriptRef = useRef(transcript);
  const originalTranscriptRef = useRef(originalTranscript);
  const speechBaseRef = useRef("");
  const originalSpeechBaseRef = useRef("");
  const audioUrlRef = useRef<string | null>(null);

  useEffect(() => {
    transcriptRef.current = transcript;
  }, [transcript]);

  useEffect(() => {
    originalTranscriptRef.current = originalTranscript;
  }, [originalTranscript]);

  useEffect(() => {
    if (status !== "recording") {
      return;
    }
    const timer = window.setInterval(() => {
      setDurationMs(
        accumulatedDurationRef.current + Date.now() - startedAtRef.current,
      );
    }, 250);
    return () => window.clearInterval(timer);
  }, [status]);

  useEffect(
    () => () => {
      permissionRequestRef.current += 1;
      cancelledRef.current = true;
      const recognition = recognitionRef.current;
      if (recognition) {
        recognition.onresult = null;
        recognition.onerror = null;
        recognition.onend = null;
        recognition.abort();
      }
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.stop();
      }
      const pcmCapture = pcmCaptureRef.current;
      pcmCaptureRef.current = null;
      if (pcmCapture) {
        void pcmCapture
          .cancel()
          .catch((error) => console.error("Audio capture cleanup failed.", error));
      }
      stopTracks(streamRef.current);
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
      }
    },
    [],
  );

  function releasePreview() {
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current);
      audioUrlRef.current = null;
    }
    setAudioUrl(null);
    setAudioBlob(null);
  }

  function startSpeechRecognition() {
    let recognition: WebSpeechRecognition | null;
    try {
      recognition = createSpeechRecognition(browserLocaleForVoice(language));
    } catch {
      recognition = null;
    }
    if (!recognition) {
      setTranscriptionWarning(messages.speak.dictationUnavailable);
      return;
    }

    recognitionRef.current?.abort();
    speechBaseRef.current = transcriptRef.current.trim();
    originalSpeechBaseRef.current = originalTranscriptRef.current.trim();
    recognition.onresult = (event) => {
      const words: string[] = [];
      for (let index = 0; index < event.results.length; index += 1) {
        const recognized = event.results[index][0]?.transcript;
        if (typeof recognized === "string" && recognized.trim()) {
          words.push(recognized.trim());
        }
      }
      const spoken = words.join(" ").trim();
      if (!spoken) {
        return;
      }
      onTranscriptChange(
        [speechBaseRef.current, spoken].filter(Boolean).join(" "),
      );
      onOriginalTranscriptChange(
        [originalSpeechBaseRef.current, spoken].filter(Boolean).join(" "),
      );
    };
    recognition.onerror = () => {
      setTranscriptionWarning(messages.speak.dictationError);
    };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) {
        recognitionRef.current = null;
      }
    };

    try {
      recognition.start();
      recognitionRef.current = recognition;
      setTranscriptionWarning("");
    } catch {
      recognitionRef.current = null;
      setTranscriptionWarning(messages.speak.dictationError);
    }
  }

  function stopSpeechRecognition() {
    recognitionRef.current?.stop();
  }

  function showRecordingResult(result: AudioBlobResult) {
    if (result.kind === "error") {
      setStatus("idle");
      setRecordingError(messages.speak.recordingError);
      return;
    }
    if (result.kind === "empty") {
      setStatus("idle");
      setRecordingError(messages.speak.recordingEmpty);
      return;
    }
    if (result.kind === "too-large") {
      setStatus("idle");
      setRecordingError(messages.speak.recordingTooLarge);
      return;
    }

    const blob = result.blob;
    if (
      !["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"].includes(blob.type)
    ) {
      setStatus("idle");
      setRecordingError(messages.speak.recordingInvalid);
      return;
    }
    const url = URL.createObjectURL(blob);
    audioUrlRef.current = url;
    setAudioUrl(url);
    setAudioBlob(blob);
    setDurationMs(accumulatedDurationRef.current);
    setStatus("preview");
  }

  function finishActiveDuration() {
    if (startedAtRef.current > 0) {
      accumulatedDurationRef.current += Date.now() - startedAtRef.current;
      startedAtRef.current = 0;
    }
    setDurationMs(accumulatedDurationRef.current);
  }

  function startRecording() {
    if (permissionPendingRef.current) {
      return;
    }
    permissionPendingRef.current = true;
    setRecordingError("");
    setTranscriptionWarning("");
    setDurationMs(0);
    accumulatedDurationRef.current = 0;
    cancelledRef.current = false;
    releasePreview();
    setStatus("requesting");
    const requestId = ++permissionRequestRef.current;

    void (async () => {
      let stream: MediaStream | null = null;
      try {
        const canUsePcm =
          typeof AudioContext !== "undefined" &&
          typeof AudioWorkletNode !== "undefined";
        const recorderMimeType =
          typeof MediaRecorder === "undefined"
            ? undefined
            : supportedMimeTypes.find(
                (type) =>
                  MediaRecorder.isTypeSupported(type) &&
                  document.createElement("audio").canPlayType(type) !== "",
              );
        if (
          !navigator.mediaDevices?.getUserMedia ||
          (!recorderMimeType && !canUsePcm)
        ) {
          throw new Error("capture_unsupported");
        }
        const acquiredStream = await requestMicrophoneStream(
          () => navigator.mediaDevices.getUserMedia({ audio: true }),
          microphonePermissionTimeoutMs,
          stopTracks,
        );
        stream = acquiredStream;
        if (requestId !== permissionRequestRef.current) {
          stopTracks(acquiredStream);
          return;
        }
        streamRef.current = acquiredStream;
        overLimitRef.current = false;
        chunksRef.current.reset();
        if (recorderMimeType) {
          const recorder = new MediaRecorder(acquiredStream, {
            mimeType: recorderMimeType,
          });
          recorderRef.current = recorder;
          recorder.ondataavailable = (event) => {
            chunksRef.current.append(event.data);
            if (
              chunksRef.current.byteLength > maximumRecordingBytes &&
              recorder.state === "recording"
            ) {
              overLimitRef.current = true;
              finishActiveDuration();
              setStatus("processing");
              stopSpeechRecognition();
              recorder.stop();
            }
          };
          recorder.onerror = () => {
            chunksRef.current.markError();
            cancelledRef.current = true;
            stopTracks(streamRef.current);
            streamRef.current = null;
            recorderRef.current = null;
            startedAtRef.current = 0;
            chunksRef.current.reset();
            setStatus("idle");
            setRecordingError(messages.speak.recordingError);
          };
          recorder.onstop = () => {
            stopTracks(streamRef.current);
            streamRef.current = null;
            recorderRef.current = null;
            if (cancelledRef.current) {
              return;
            }
            const result = overLimitRef.current
              ? { kind: "too-large" as const }
              : chunksRef.current.finalize(
                  recorder.mimeType,
                  maximumRecordingBytes,
                );
            chunksRef.current.reset();
            showRecordingResult(result);
          };
          recorder.start(1000);
        } else {
          const pcmCapture = await createPcmWavCapture(
            acquiredStream,
            maximumRecordingBytes,
            () => {
              if (!cancelledRef.current) {
                void stopRecording();
              }
            },
            (error) => {
              console.error("Audio worklet capture failed.", error);
              cancelledRef.current = true;
              stopSpeechRecognition();
              const capture = pcmCaptureRef.current;
              pcmCaptureRef.current = null;
              if (capture) {
                void capture
                  .cancel()
                  .catch((cleanupError) =>
                    console.error("Audio capture cleanup failed.", cleanupError),
                  );
              }
              stopTracks(streamRef.current);
              streamRef.current = null;
              startedAtRef.current = 0;
              setStatus("idle");
              setRecordingError(messages.speak.recordingError);
            },
          );
          if (requestId !== permissionRequestRef.current) {
            await pcmCapture.cancel();
            stopTracks(stream);
            return;
          }
          pcmCaptureRef.current = pcmCapture;
        }
        startedAtRef.current = Date.now();
        setStatus("recording");
        if (browserDictationEnabled) {
          startSpeechRecognition();
        }
      } catch (reason) {
        stopTracks(stream);
        streamRef.current = null;
        recorderRef.current = null;
        const pcmCapture = pcmCaptureRef.current;
        pcmCaptureRef.current = null;
        if (pcmCapture) {
          void pcmCapture
            .cancel()
            .catch((error) =>
              console.error("Audio capture cleanup failed.", error),
            );
        }
        if (requestId !== permissionRequestRef.current) {
          return;
        }
        setStatus("idle");
        if (
          reason instanceof Error &&
          ["capture_unsupported", "audio_worklet_unsupported"].includes(
            reason.message,
          )
        ) {
          setRecordingError(messages.speak.recordingUnsupported);
        } else if (
          reason instanceof Error &&
          ["NotAllowedError", "SecurityError"].includes(reason.name)
        ) {
          setRecordingError(messages.speak.microphoneDenied);
        } else if (
          reason instanceof Error &&
          reason.message === "microphone_timeout"
        ) {
          setRecordingError(messages.speak.microphoneTimedOut);
        } else if (
          reason instanceof Error &&
          [
            "NotFoundError",
            "DevicesNotFoundError",
            "NotReadableError",
            "OverconstrainedError",
            "AbortError",
          ].includes(reason.name)
        ) {
          setRecordingError(messages.speak.microphoneUnavailable);
        } else if (stream) {
          setRecordingError(messages.speak.recordingError);
        } else {
          setRecordingError(messages.speak.microphoneError);
        }
      } finally {
        if (requestId === permissionRequestRef.current) {
          permissionPendingRef.current = false;
        }
      }
    })();
  }

  function pauseRecording() {
    const pcmCapture = pcmCaptureRef.current;
    if (pcmCapture) {
      finishActiveDuration();
      pcmCapture.pause();
      stopSpeechRecognition();
      setStatus("paused");
      return;
    }
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "recording") {
      return;
    }
    finishActiveDuration();
    recorder.pause();
    stopSpeechRecognition();
    setStatus("paused");
  }

  function resumeRecording() {
    const pcmCapture = pcmCaptureRef.current;
    if (pcmCapture) {
      pcmCapture.resume();
      startedAtRef.current = Date.now();
      setStatus("recording");
      if (browserDictationEnabled) {
        startSpeechRecognition();
      }
      return;
    }
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== "paused") {
      return;
    }
    recorder.resume();
    startedAtRef.current = Date.now();
    setStatus("recording");
    if (browserDictationEnabled) {
      startSpeechRecognition();
    }
  }

  function stopRecording() {
    const pcmCapture = pcmCaptureRef.current;
    if (pcmCapture) {
      finishActiveDuration();
      stopSpeechRecognition();
      setStatus("processing");
      void pcmCapture
        .stop()
        .then((result) => {
          pcmCaptureRef.current = null;
          stopTracks(streamRef.current);
          streamRef.current = null;
          if (!cancelledRef.current) {
            showRecordingResult(result);
          }
        })
        .catch((error) => {
          console.error("Audio capture finalization failed.", error);
          pcmCaptureRef.current = null;
          stopTracks(streamRef.current);
          streamRef.current = null;
          if (!cancelledRef.current) {
            setStatus("idle");
            setRecordingError(messages.speak.recordingError);
          }
        });
      return;
    }
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === "inactive") {
      return;
    }
    if (recorder.state === "recording") {
      finishActiveDuration();
    } else {
      setDurationMs(accumulatedDurationRef.current);
    }
    stopSpeechRecognition();
    setStatus("processing");
    recorder.stop();
  }

  function cancelRecording() {
    cancelledRef.current = true;
    permissionRequestRef.current += 1;
    permissionPendingRef.current = false;
    const recognition = recognitionRef.current;
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.abort();
      recognitionRef.current = null;
    }
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
    recorderRef.current = null;
    const pcmCapture = pcmCaptureRef.current;
    pcmCaptureRef.current = null;
    if (pcmCapture) {
      void pcmCapture
        .cancel()
        .catch((error) => console.error("Audio capture cleanup failed.", error));
    }
    stopTracks(streamRef.current);
    streamRef.current = null;
    chunksRef.current.reset();
    startedAtRef.current = 0;
    accumulatedDurationRef.current = 0;
    releasePreview();
    setDurationMs(0);
    setStatus("idle");
    setRecordingError("");
  }

  const languageHint = languageHintForVoice(language);

  return (
    <section className="central-voice-engine" aria-labelledby="voice-engine-heading">
      <div className="voice-engine-header">
        <div>
          <h2 className="card-title" id="voice-engine-heading">
            {messages.speak.voiceEngineTitle}
          </h2>
          <p className="card-note">{messages.speak.voiceEngineDescription}</p>
        </div>
        <label className="speak-language">
          <span className="field-label">{messages.speak.language}</span>
          <select
            className="select-input"
            value={language}
            onChange={(event) =>
              onLanguageChange(event.target.value as VoiceLanguage)
            }
            disabled={
              transcribing ||
              status === "recording" ||
              status === "paused"
            }
          >
            {voiceLanguages.map((option) => (
              <option key={option.value} value={option.value}>
                {messages.speak.languages[option.label]}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="field-label" htmlFor={transcriptId}>
        {transcriptLabel ?? messages.speak.transcriptLabel}
      </label>
      <p className="card-note">{transcriptHint ?? messages.speak.transcriptHint}</p>
      <textarea
        className="text-area speak-transcript"
        id={transcriptId}
        value={transcript}
        onChange={(event) => onTranscriptChange(event.target.value)}
        placeholder={
          transcriptPlaceholder ?? messages.speak.transcriptPlaceholder
        }
        minLength={readOnlyTranscript ? 0 : 5}
        maxLength={6000}
        required={!readOnlyTranscript}
        readOnly={readOnlyTranscript}
        disabled={transcribing && !readOnlyTranscript}
      />

      <div className="central-voice-controls">
        {status === "idle" || status === "preview" ? (
          <button
            className="primary-button"
            type="button"
            onClick={startRecording}
            disabled={transcribing}
          >
            {recordingError &&
            (recordingError === messages.speak.microphoneDenied ||
              recordingError === messages.speak.microphoneTimedOut ||
              recordingError === messages.speak.microphoneUnavailable)
              ? messages.speak.retryMicrophone
              : messages.speak.speakNow}
          </button>
        ) : null}
        {status === "requesting" && (
          <>
            <button className="secondary-button" type="button" disabled>
              {messages.speak.requestingMicrophone}
            </button>
            <button
              className="danger-button"
              type="button"
              onClick={cancelRecording}
              disabled={transcribing}
            >
              {messages.speak.cancelRecording}
            </button>
          </>
        )}
        {status === "recording" && (
          <>
            <button
              className="secondary-button"
              type="button"
              onClick={pauseRecording}
            >
              {messages.speak.pauseRecording}
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={stopRecording}
            >
              {messages.speak.stopRecording}
            </button>
            <button
              className="danger-button"
              type="button"
              onClick={cancelRecording}
            >
              {messages.speak.cancelRecording}
            </button>
          </>
        )}
        {status === "paused" && (
          <>
            <button
              className="primary-button"
              type="button"
              onClick={resumeRecording}
            >
              {messages.speak.resumeRecording}
            </button>
            <button
              className="secondary-button"
              type="button"
              onClick={stopRecording}
            >
              {messages.speak.stopRecording}
            </button>
            <button
              className="danger-button"
              type="button"
              onClick={cancelRecording}
            >
              {messages.speak.cancelRecording}
            </button>
          </>
        )}
        {status === "processing" && (
          <button className="secondary-button" type="button" disabled>
            {messages.speak.finalizingRecording}
          </button>
        )}
        {status === "preview" && (
          <button
            className="danger-button"
            type="button"
            onClick={cancelRecording}
            disabled={transcribing}
          >
            {messages.speak.discardRecording}
          </button>
        )}
        {(status === "recording" || status === "paused" || status === "preview") && (
          <p className="capture-timer" aria-label={messages.speak.recordingDuration}>
            {formatDuration(durationMs)}
          </p>
        )}
      </div>

      <p className="voice-privacy-note">{messages.speak.audioPrivacy}</p>
      {transcriptionWarning && (
        <p className="form-hint" role="status">{transcriptionWarning}</p>
      )}
      {recordingError && (
        <p className="error-message" role="alert">{recordingError}</p>
      )}
      {transcriptionStatus && (
        <p className="form-hint" role="status">{transcriptionStatus}</p>
      )}
      {uploadProgress !== null && (
        <progress
          max={100}
          value={uploadProgress}
          aria-label={messages.speak.uploadProgressLabel}
        />
      )}
      {lowConfidence && (
        <p className="error-message" role="status">
          {messages.speak.lowConfidence}
        </p>
      )}
      {transcriptionError && (
        <p className="error-message" role="alert">{transcriptionError}</p>
      )}

      {audioUrl && audioBlob && (
        <div className="recording-preview">
          <label className="field-label" htmlFor="voice-preview">
            {messages.speak.audioPreview}
          </label>
          <audio
            id="voice-preview"
            controls
            preload="metadata"
            src={audioUrl}
            onLoadedMetadata={(event) => {
              const audio = event.currentTarget;
              if (
                isValidAudioPreviewMetadata(audio.readyState, audio.duration)
              ) {
                setDurationMs(Math.round(audio.duration * 1000));
              }
            }}
            onError={() => {
              setRecordingError(messages.speak.recordingPreviewUnavailable);
            }}
          />
          {secureTranscriptionEnabled && <button
            className="secondary-button small-button"
            type="button"
            disabled={transcribing}
            onClick={() =>
              onSecureTranscribe(audioBlob, durationMs, languageHint)
            }
          >
            {transcribing
              ? messages.speak.secureTranscribing
              : transcriptionError
                ? "Retry secure transcription"
                : messages.speak.secureTranscribe}
          </button>}
        </div>
      )}
    </section>
  );
}
