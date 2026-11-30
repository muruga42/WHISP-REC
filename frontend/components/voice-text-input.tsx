"use client";

import { useState } from "react";
import { CentralVoiceEngine } from "@/components/central-voice-engine";
import { useLocale } from "@/components/locale-provider";
import { getAccessToken } from "@/lib/auth-client";
import {
  isEngine03SpeechResult,
  isSavedRecording,
  isSarvamLanguageCode,
  languageHintForVoice,
  sarvamLanguages,
  type SarvamLanguageCode,
  type VoiceLanguage,
} from "@/lib/voice";

type VoiceTextInputProps = {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  minLength?: number;
  maxLength: number;
  required?: boolean;
  voiceHint?: string;
  targetLanguage?: SarvamLanguageCode;
  translate?: boolean;
  browserDictationOnly?: boolean;
  editable?: boolean;
  onOriginalTranscriptChange?: (value: string) => void;
};

function uploadAudio(
  audio: Blob,
  durationMs: number,
  token: string,
  onProgress: (progress: number) => void,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/recordings");
    request.responseType = "arraybuffer";
    request.timeout = 120_000;
    request.setRequestHeader("Authorization", `Bearer ${token}`);
    request.setRequestHeader("Content-Type", audio.type);
    request.setRequestHeader(
      "X-Recording-Duration-Ms",
      String(Math.round(durationMs)),
    );
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        onProgress(Math.min(100, Math.round((event.loaded / event.total) * 100)));
      }
    };
    request.onload = () => {
      const contentType = request.getResponseHeader("content-type");
      resolve(
        new Response(request.response ?? new ArrayBuffer(0), {
          status: request.status,
          headers: contentType ? { "content-type": contentType } : undefined,
        }),
      );
    };
    request.onerror = () => reject(new Error("upload_network_error"));
    request.ontimeout = () => reject(new Error("upload_timeout"));
    request.send(audio);
  });
}

export function VoiceTextInput({
  id,
  label,
  value,
  onChange,
  minLength = 2,
  maxLength,
  required = false,
  voiceHint,
  targetLanguage: initialTargetLanguage = "en-IN",
  translate = true,
  browserDictationOnly = false,
  editable = false,
  onOriginalTranscriptChange,
}: VoiceTextInputProps) {
  const { messages } = useLocale();
  const [language, setLanguage] = useState<VoiceLanguage>("unknown");
  const [targetLanguage, setTargetLanguage] =
    useState<SarvamLanguageCode>(initialTargetLanguage);
  const [originalTranscript, setOriginalTranscript] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [transcribing, setTranscribing] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [recordingId, setRecordingId] = useState<string | null>(null);

  async function transcribe(
    audio: Blob,
    durationMs: number,
    languageHint: string,
  ) {
    setTranscribing(true);
    setError("");
    setStatus(messages.voiceInput.uploading);
    setUploadProgress(null);
    try {
      const token = await getAccessToken();
      if (!token) {
        throw new Error(messages.voiceInput.signIn);
      }
      let audioId = recordingId;
      if (audioBlob !== audio || !audioId) {
        const uploadResponse = await uploadAudio(
          audio,
          durationMs,
          token,
          setUploadProgress,
        );
        if (!uploadResponse.ok) {
          throw new Error(
            uploadResponse.status === 413
              ? messages.voiceInput.tooLarge
              : messages.voiceInput.uploadFailed,
          );
        }
        const uploadBody: unknown = await uploadResponse.json();
        if (
          !uploadBody ||
          typeof uploadBody !== "object" ||
          !("recording" in uploadBody) ||
          !isSavedRecording(uploadBody.recording)
        ) {
          throw new Error(messages.voiceInput.invalidUpload);
        }
        audioId = uploadBody.recording.recording_id;
        setAudioBlob(audio);
        setRecordingId(audioId);
      }
      setStatus(messages.voiceInput.transcribing);
      const speechResponse = await fetch("/api/speech/transcribe", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          audio_id: audioId,
          language_hint:
            languageHint === "unknown"
              ? "unknown"
              : languageHintForVoice(language),
        }),
      });
      const speechResult: unknown = await speechResponse.json().catch(() => null);
      if (!speechResponse.ok || !isEngine03SpeechResult(speechResult)) {
        throw new Error(
          speechResponse.status === 503
            ? messages.voiceInput.sarvamUnavailable
            : speechResponse.status === 422
              ? messages.voiceInput.emptyAudio
              : messages.voiceInput.speechFailed,
        );
      }
      const original = speechResult.original_transcript.trim();
      setOriginalTranscript(original);
      onOriginalTranscriptChange?.(original);
      const sourceLanguage = isSarvamLanguageCode(language)
        ? language
        : isSarvamLanguageCode(speechResult.detected_language)
          ? speechResult.detected_language
          : null;
      if (!sourceLanguage) {
        throw new Error(messages.voiceInput.languageFailed);
      }
      setStatus(messages.voiceInput.translating);
      let translated = speechResult.normalised_transcript;
      if (translate && sourceLanguage !== targetLanguage) {
        const translationResponse = await fetch("/api/translate", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            text: translated,
            source_language_code: sourceLanguage,
            target_language_code: targetLanguage,
          }),
        });
        const translationResult: unknown = await translationResponse
          .json()
          .catch(() => null);
        if (
          !translationResponse.ok ||
          !translationResult ||
          typeof translationResult !== "object" ||
          !("translated_text" in translationResult) ||
          typeof translationResult.translated_text !== "string" ||
          !translationResult.translated_text.trim()
        ) {
          throw new Error(messages.voiceInput.translationFailed);
        }
        translated = translationResult.translated_text.trim();
      }
      if (translated.length > maxLength) {
        throw new Error(`${messages.voiceInput.tooLong} (${maxLength}).`);
      }
      onChange(translated);
      setStatus(
        !translate || sourceLanguage === targetLanguage
          ? messages.voiceInput.transcriptionComplete
          : messages.voiceInput.translationComplete,
      );
    } catch (reason) {
      setError(
        reason instanceof Error && reason.message === "upload_timeout"
          ? messages.voiceInput.uploadTimeout
          : reason instanceof Error &&
              reason.message === "upload_network_error"
            ? messages.voiceInput.uploadFailed
            : reason instanceof Error
              ? reason.message
              : messages.voiceInput.voiceFailed,
      );
    } finally {
      setTranscribing(false);
      setUploadProgress(null);
    }
  }

  return (
    <div className="form-field full">
      <label className="field-label" htmlFor={`${id}-value`}>
        {label}
      </label>
      {translate && <select
        className="select-input"
        aria-label={`${label} target language`}
        value={targetLanguage}
        onChange={(event) =>
          setTargetLanguage(event.target.value as SarvamLanguageCode)
        }
        disabled={transcribing}
      >
        {sarvamLanguages.map((option) => (
          <option value={option.value} key={option.value}>
            {option.name}
          </option>
        ))}
      </select>}
      <CentralVoiceEngine
        language={language}
        onLanguageChange={setLanguage}
        transcript={originalTranscript}
        originalTranscript={originalTranscript}
        onOriginalTranscriptChange={setOriginalTranscript}
        transcribing={transcribing}
        transcriptionStatus={status}
        transcriptionError={error}
        uploadProgress={uploadProgress}
        lowConfidence={null}
        transcriptId={`${id}-transcript`}
        transcriptLabel="Recognized speech"
        transcriptHint={
          voiceHint ??
          (translate
            ? messages.voiceInput.hint
            : messages.voiceInput.hintNoTranslation)
        }
        readOnlyTranscript
        secureTranscriptionEnabled={!browserDictationOnly}
        onTranscriptChange={(text) => {
          setOriginalTranscript(text);
          if (browserDictationOnly) {
            if (text.length > maxLength) {
              setError(`${messages.voiceInput.tooLong} (${maxLength}).`);
              return;
            }
            onChange(text);
            setStatus(messages.voiceInput.browserSpeech);
          }
        }}
        onSecureTranscribe={(audio, durationMs, hint) =>
          browserDictationOnly
            ? undefined
            : void transcribe(audio, durationMs, hint)
        }
      />
      {originalTranscript && originalTranscript !== value && (
        <p className="form-hint" role="status">
          Original speech: {originalTranscript}
        </p>
      )}
      <textarea
        id={`${id}-value`}
        className="text-area"
        value={value}
        readOnly={!editable}
        onChange={
          editable
            ? (event) => onChange(event.target.value)
            : undefined
        }
        required={required}
        minLength={minLength}
        maxLength={maxLength}
        aria-label={`${label} translated text`}
      />
    </div>
  );
}
