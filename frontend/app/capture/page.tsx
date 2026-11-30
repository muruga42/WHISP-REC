"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useLocale } from "@/components/locale-provider";
import { getAccessToken, useIdentity } from "@/lib/auth-client";

const maximumRecordingBytes = 25 * 1024 * 1024;
const supportedMimeTypes = [
  "audio/webm;codecs=opus",
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/wav",
];
const recordingIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type CaptureStatus =
  | "idle"
  | "requesting"
  | "recording"
  | "processing"
  | "preview"
  | "uploading";

type SavedRecording = {
  recording_id: string;
  content_type: string;
  size_bytes: number;
  duration_ms: number;
  created_at: string;
  audio_url: string;
};

function isSavedRecording(value: unknown): value is SavedRecording {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const recording = value as Record<string, unknown>;
  return (
    typeof recording.recording_id === "string" &&
    recordingIdPattern.test(recording.recording_id) &&
    ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"].includes(
      String(recording.content_type),
    ) &&
    typeof recording.size_bytes === "number" &&
    recording.size_bytes > 0 &&
    recording.size_bytes <= maximumRecordingBytes &&
    Number.isInteger(recording.duration_ms) &&
    Number(recording.duration_ms) >= 0 &&
    typeof recording.created_at === "string" &&
    recording.audio_url === `/v1/recordings/${recording.recording_id}/audio`
  );
}

function isSavedRecordingsResponse(
  value: unknown,
): value is { recordings: SavedRecording[] } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "recordings" in value &&
    Array.isArray(value.recordings) &&
    value.recordings.every(isSavedRecording)
  );
}

function formatDuration(durationMs: number) {
  const seconds = Math.floor(durationMs / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(
    seconds % 60,
  ).padStart(2, "0")}`;
}

function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach((track) => track.stop());
}

export default function CapturePage() {
  const router = useRouter();
  const { identity, loading } = useIdentity();
  const { locale, messages } = useLocale();
  const [status, setStatus] = useState<CaptureStatus>("idle");
  const [durationMs, setDurationMs] = useState(0);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [recordingBlob, setRecordingBlob] = useState<Blob | null>(null);
  const [recordings, setRecordings] = useState<SavedRecording[]>([]);
  const [recordingsLoading, setRecordingsLoading] = useState(false);
  const [playingRecordingId, setPlayingRecordingId] = useState<string | null>(
    null,
  );
  const [downloadedAudioUrl, setDownloadedAudioUrl] = useState<string | null>(
    null,
  );
  const [error, setError] = useState("");
  const [listError, setListError] = useState("");
  const [playbackError, setPlaybackError] = useState("");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const chunkBytesRef = useRef(0);
  const overLimitRef = useRef(false);
  const cancelRequestedRef = useRef(false);
  const permissionRequestIdRef = useRef(0);
  const startedAtRef = useRef(0);
  const previewUrlRef = useRef<string | null>(null);
  const downloadedAudioUrlRef = useRef<string | null>(null);

  useEffect(() => {
    if (!loading && !identity) {
      router.replace("/login?next=/capture");
    } else if (identity && !identity.user.termsAcceptedAt) {
      router.replace("/profile/setup?next=/capture");
    }
  }, [identity, loading, router]);

  useEffect(() => {
    if (status !== "recording") {
      return;
    }
    const timer = window.setInterval(() => {
      setDurationMs(Date.now() - startedAtRef.current);
    }, 250);
    return () => window.clearInterval(timer);
  }, [status]);

  useEffect(() => {
    if (!identity || loading || !identity.user.termsAcceptedAt) {
      return;
    }
    let active = true;
    async function loadRecordings() {
      setRecordingsLoading(true);
      setListError("");
      try {
        const token = await getAccessToken();
        if (!token) {
          router.replace("/login?next=/capture");
          return;
        }
        const response = await fetch("/api/recordings", {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        if (!response.ok) {
          throw new Error("recording_lookup_failed");
        }
        const result: unknown = await response.json();
        if (!isSavedRecordingsResponse(result)) {
          throw new Error("invalid_recording_response");
        }
        if (active) {
          setRecordings(result.recordings);
        }
      } catch {
        if (active) {
          setListError(messages.capture.loadError);
        }
      } finally {
        if (active) {
          setRecordingsLoading(false);
        }
      }
    }
    void loadRecordings();
    return () => {
      active = false;
    };
  }, [
    identity,
    loading,
    messages.capture.loadError,
    router,
  ]);

  useEffect(
    () => () => {
      const recorder = recorderRef.current;
      permissionRequestIdRef.current += 1;
      cancelRequestedRef.current = true;
      if (recorder && recorder.state !== "inactive") {
        recorder.onstop = null;
        recorder.stop();
      }
      stopTracks(streamRef.current);
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      if (downloadedAudioUrlRef.current) {
        URL.revokeObjectURL(downloadedAudioUrlRef.current);
      }
    },
    [],
  );

  function releasePreview() {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
    setRecordingBlob(null);
  }

  function startRecording() {
    setError("");
    setDurationMs(0);
    setStatus("requesting");
    cancelRequestedRef.current = false;
    const requestId = ++permissionRequestIdRef.current;
    void (async () => {
      let stream: MediaStream | null = null;
      try {
        if (
          !navigator.mediaDevices?.getUserMedia ||
          typeof MediaRecorder === "undefined"
        ) {
          throw new Error("capture_unsupported");
        }
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        if (requestId !== permissionRequestIdRef.current) {
          stopTracks(stream);
          return;
        }
        streamRef.current = stream;
        const mimeType = supportedMimeTypes.find((type) =>
          MediaRecorder.isTypeSupported(type),
        );
        const recorder = mimeType
          ? new MediaRecorder(stream, { mimeType })
          : new MediaRecorder(stream);
        chunksRef.current = [];
        chunkBytesRef.current = 0;
        overLimitRef.current = false;
        cancelRequestedRef.current = false;
        startedAtRef.current = Date.now();
        recorderRef.current = recorder;
        recorder.ondataavailable = (event) => {
          if (event.data.size === 0) {
            return;
          }
          chunksRef.current.push(event.data);
          chunkBytesRef.current += event.data.size;
          if (
            chunkBytesRef.current > maximumRecordingBytes &&
            recorder.state === "recording"
          ) {
            overLimitRef.current = true;
            recorder.stop();
          }
        };
        recorder.onerror = () => {
          cancelRequestedRef.current = true;
          stopTracks(streamRef.current);
          streamRef.current = null;
          setStatus("idle");
          setError(messages.capture.recordingError);
        };
        recorder.onstop = () => {
          stopTracks(streamRef.current);
          streamRef.current = null;
          recorderRef.current = null;
          if (cancelRequestedRef.current) {
            return;
          }
          if (overLimitRef.current) {
            setStatus("idle");
            setError(messages.capture.tooLarge);
            return;
          }
          const blob = new Blob(chunksRef.current, {
            type: recorder.mimeType.split(";", 1)[0].toLowerCase(),
          });
          if (blob.size === 0 || !isSupportedAudioType(blob.type)) {
            setStatus("idle");
            setError(messages.capture.recordingError);
            return;
          }
          const url = URL.createObjectURL(blob);
          previewUrlRef.current = url;
          setPreviewUrl(url);
          setRecordingBlob(blob);
          setDurationMs(Date.now() - startedAtRef.current);
          setStatus("preview");
        };
        recorder.start(1000);
        setStatus("recording");
      } catch (reason) {
        stopTracks(stream);
        streamRef.current = null;
        if (requestId !== permissionRequestIdRef.current) {
          return;
        }
        setStatus("idle");
        setError(
          reason instanceof Error && reason.message === "capture_unsupported"
            ? messages.capture.unsupported
            : messages.capture.microphoneError,
        );
      }
    })();
  }

  function isSupportedAudioType(type: string) {
    return ["audio/webm", "audio/ogg", "audio/mp4", "audio/wav"].includes(type);
  }

  function stopRecording() {
    const recorder = recorderRef.current;
    if (recorder?.state === "recording") {
      setStatus("processing");
      recorder.stop();
    }
  }

  function cancelRecording() {
    cancelRequestedRef.current = true;
    permissionRequestIdRef.current += 1;
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== "inactive") {
      recorder.onstop = null;
      recorder.stop();
    }
    recorderRef.current = null;
    stopTracks(streamRef.current);
    streamRef.current = null;
    chunksRef.current = [];
    chunkBytesRef.current = 0;
    releasePreview();
    setDurationMs(0);
    setStatus("idle");
    setError("");
  }

  async function uploadRecording() {
    if (!recordingBlob) {
      return;
    }
    setStatus("uploading");
    setError("");
    try {
      const token = await getAccessToken();
      if (!token) {
        router.replace("/login?next=/capture");
        return;
      }
      const response = await fetch("/api/recordings", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": recordingBlob.type,
          "X-Recording-Duration-Ms": String(Math.round(durationMs)),
        },
        body: recordingBlob,
      });
      if (response.status === 401) {
        router.replace("/login?next=/capture");
        return;
      }
      if (!response.ok) {
        const payload: unknown = await response.json().catch(() => null);
        const code =
          payload && typeof payload === "object" && "error" in payload
            ? payload.error
            : null;
        if (code === "registration_incomplete") {
          router.replace("/profile/setup?next=/capture");
          return;
        }
        if (code === "recording_too_large") {
          throw new Error("recording_too_large");
        }
        throw new Error("recording_upload_failed");
      }
      const result: unknown = await response.json();
      if (
        !result ||
        typeof result !== "object" ||
        Array.isArray(result) ||
        !("recording" in result) ||
        !isSavedRecording(result.recording)
      ) {
        throw new Error("invalid_recording_response");
      }
      const savedRecording = result.recording;
      setRecordings((current) => [
        savedRecording,
        ...current,
      ]);
      releasePreview();
      setStatus("idle");
      setDurationMs(0);
    } catch (reason) {
      setStatus("preview");
      setError(
        reason instanceof Error && reason.message === "recording_too_large"
          ? messages.capture.tooLarge
          : messages.capture.uploadError,
      );
    }
  }

  async function loadRecordingAudio(recording: SavedRecording) {
    setPlaybackError("");
    setPlayingRecordingId(recording.recording_id);
    try {
      const token = await getAccessToken();
      if (!token) {
        router.replace("/login?next=/capture");
        return;
      }
      const response = await fetch(
        `/api/recordings/${recording.recording_id}/audio`,
        {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        },
      );
      if (!response.ok) {
        throw new Error("recording_retrieval_failed");
      }
      const audio = await response.blob();
      if (!isSupportedAudioType(audio.type) || audio.size !== recording.size_bytes) {
        throw new Error("invalid_recording_audio");
      }
      if (downloadedAudioUrlRef.current) {
        URL.revokeObjectURL(downloadedAudioUrlRef.current);
      }
      const url = URL.createObjectURL(audio);
      downloadedAudioUrlRef.current = url;
      setDownloadedAudioUrl(url);
    } catch {
      setPlaybackError(messages.capture.playbackError);
      setPlayingRecordingId(null);
    }
  }

  if (loading || !identity || !identity.user.termsAcceptedAt) {
    return (
      <main className="page-shell">
        <p className="center-note">{messages.common.loading}</p>
      </main>
    );
  }

  return (
    <main className="page-shell">
      <section className="flow-card capture-card">
        <p className="eyebrow">{messages.capture.eyebrow}</p>
        <h1 className="page-title">{messages.capture.title}</h1>
        <p className="page-description">{messages.capture.description}</p>
        <p className="capture-status" role="status" aria-live="polite">
          {status === "recording"
            ? messages.capture.recording
            : status === "requesting"
              ? messages.capture.requestingPermission
              : status === "processing"
                ? messages.capture.processing
                : status === "uploading"
                  ? messages.capture.uploading
                  : status === "preview"
                    ? messages.capture.review
                    : messages.capture.ready}
        </p>
        <p className="capture-timer" aria-label={messages.capture.duration}>
          {formatDuration(durationMs)}
        </p>

        <div className="capture-actions">
          {status === "requesting" ? (
            <>
              <button className="primary-button" type="button" disabled>
                {messages.capture.requestingPermission}
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={cancelRecording}
              >
                {messages.capture.cancel}
              </button>
            </>
          ) : status === "recording" || status === "processing" ? (
            <>
              <button
                className="primary-button"
                type="button"
                onClick={stopRecording}
                disabled={status !== "recording"}
              >
                {messages.capture.stop}
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={cancelRecording}
              >
                {messages.capture.cancel}
              </button>
            </>
          ) : status === "preview" ? (
            <>
              <button
                className="primary-button"
                type="button"
                onClick={() => void uploadRecording()}
              >
                {messages.capture.upload}
              </button>
              <button
                className="secondary-button"
                type="button"
                onClick={cancelRecording}
              >
                {messages.capture.discard}
              </button>
            </>
          ) : (
            <button
              className="primary-button"
              type="button"
              onClick={startRecording}
              disabled={status === "uploading"}
            >
              {status === "uploading"
                ? messages.capture.uploading
                : messages.capture.speakNow}
            </button>
          )}
        </div>

        {previewUrl && (
          <div className="recording-preview">
            <label className="field-label">{messages.capture.preview}</label>
            <audio controls preload="metadata" src={previewUrl} />
          </div>
        )}
        {error && <p className="error-message" role="alert">{error}</p>}
        <p className="privacy-note">{messages.capture.privacyNote}</p>
      </section>

      <section className="content-card capture-recordings" aria-labelledby="recordings-title">
        <h2 className="card-title" id="recordings-title">
          {messages.capture.savedTitle}
        </h2>
        {recordingsLoading && <p className="center-note">{messages.common.loading}</p>}
        {listError && <p className="error-message" role="alert">{listError}</p>}
        {playbackError && <p className="error-message" role="alert">{playbackError}</p>}
        {!recordingsLoading && recordings.length === 0 && !listError && (
          <p className="center-note">{messages.capture.empty}</p>
        )}
        {recordings.length > 0 && (
          <ul className="recording-list">
            {recordings.map((recording) => (
              <li key={recording.recording_id}>
                <div>
                  <strong>{formatDuration(recording.duration_ms)}</strong>
                  <span>
                    {new Date(recording.created_at).toLocaleString(locale)}
                  </span>
                  <span>
                    {(recording.size_bytes / (1024 * 1024)).toFixed(2)} MB ·{" "}
                    {recording.content_type}
                  </span>
                </div>
                {downloadedAudioUrl &&
                playingRecordingId === recording.recording_id ? (
                  <audio controls preload="metadata" src={downloadedAudioUrl} />
                ) : (
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={() => void loadRecordingAudio(recording)}
                    disabled={playingRecordingId === recording.recording_id}
                  >
                    {playingRecordingId === recording.recording_id
                      ? messages.capture.loadingAudio
                      : messages.capture.play}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <p className="center-note">
        <Link className="text-button" href="/dashboard">
          {messages.capture.back}
        </Link>
      </p>
    </main>
  );
}
