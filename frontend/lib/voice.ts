const recordingIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const sarvamLanguages = [
  { value: "en-IN", label: "english", name: "English" },
  { value: "ta-IN", label: "tamil", name: "Tamil" },
  { value: "hi-IN", label: "hindi", name: "Hindi" },
  { value: "te-IN", label: "telugu", name: "Telugu" },
  { value: "ml-IN", label: "malayalam", name: "Malayalam" },
  { value: "kn-IN", label: "kannada", name: "Kannada" },
  { value: "bn-IN", label: "bengali", name: "Bengali" },
  { value: "mr-IN", label: "marathi", name: "Marathi" },
  { value: "gu-IN", label: "gujarati", name: "Gujarati" },
  { value: "pa-IN", label: "punjabi", name: "Punjabi" },
  { value: "od-IN", label: "odia", name: "Odia" },
  { value: "as-IN", label: "assamese", name: "Assamese" },
  { value: "ur-IN", label: "urdu", name: "Urdu" },
  { value: "ne-IN", label: "nepali", name: "Nepali" },
  { value: "kok-IN", label: "konkani", name: "Konkani" },
  { value: "ks-IN", label: "kashmiri", name: "Kashmiri" },
  { value: "sd-IN", label: "sindhi", name: "Sindhi" },
  { value: "sa-IN", label: "sanskrit", name: "Sanskrit" },
  { value: "sat-IN", label: "santali", name: "Santali" },
  { value: "mni-IN", label: "manipuri", name: "Manipuri" },
  { value: "brx-IN", label: "bodo", name: "Bodo" },
  { value: "mai-IN", label: "maithili", name: "Maithili" },
  { value: "doi-IN", label: "dogri", name: "Dogri" },
] as const;

export type SarvamLanguageCode =
  (typeof sarvamLanguages)[number]["value"];

export function isSarvamLanguageCode(value: unknown): value is SarvamLanguageCode {
  return (
    typeof value === "string" &&
    sarvamLanguages.some((language) => language.value === value)
  );
}

export const voiceLanguages = [
  { value: "unknown", label: "autoDetect", hint: "unknown" },
  ...sarvamLanguages.map((language) => ({
    ...language,
    hint: language.value,
  })),
  { value: "mixed", label: "mixed", hint: "mixed" },
  { value: "hinglish", label: "hinglish", hint: "hinglish" },
] as const;

export type VoiceLanguage = (typeof voiceLanguages)[number]["value"];

export type SavedRecording = {
  recording_id: string;
  content_type: string;
  size_bytes: number;
  duration_ms: number;
  created_at: string;
  audio_url: string;
};

export type Engine03SpeechResult = {
  transcript_id: string;
  audio_id: string;
  original_transcript: string;
  normalised_transcript: string;
  detected_language: string;
  language_confidence: number | null;
  segments: Array<{
    start: number;
    end: number;
    text: string;
    confidence: number | null;
  }>;
  overall_confidence: number | null;
  low_confidence: boolean | null;
  model_name: string;
  model_version: string;
};

export function languageHintForVoice(language: VoiceLanguage) {
  return voiceLanguages.find((option) => option.value === language)?.hint ?? "en";
}

export function voiceLanguageName(language: VoiceLanguage) {
  const option = voiceLanguages.find((candidate) => candidate.value === language);
  return option && "name" in option ? option.name : option?.label ?? "English";
}

export function browserLocaleForVoice(language: VoiceLanguage) {
  if (language === "unknown") {
    return "en-IN";
  }
  return language === "hinglish" || language === "mixed" ? "hi-IN" : language;
}

export function isSavedRecording(value: unknown): value is SavedRecording {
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
    Number.isInteger(recording.size_bytes) &&
    recording.size_bytes > 0 &&
    recording.size_bytes <= 25 * 1024 * 1024 &&
    typeof recording.duration_ms === "number" &&
    Number.isInteger(recording.duration_ms) &&
    recording.duration_ms >= 0 &&
    typeof recording.created_at === "string" &&
    recording.audio_url === `/v1/recordings/${recording.recording_id}/audio`
  );
}

export function isEngine03SpeechResult(
  value: unknown,
): value is Engine03SpeechResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const result = value as Record<string, unknown>;
  return (
    typeof result.transcript_id === "string" &&
    recordingIdPattern.test(result.transcript_id) &&
    typeof result.audio_id === "string" &&
    recordingIdPattern.test(result.audio_id) &&
    typeof result.original_transcript === "string" &&
    result.original_transcript.trim().length > 0 &&
    result.original_transcript.length <= 6000 &&
    typeof result.normalised_transcript === "string" &&
    result.normalised_transcript.trim().length > 0 &&
    result.normalised_transcript.length <= 6000 &&
    typeof result.detected_language === "string" &&
    result.detected_language.length > 0 &&
    (result.language_confidence === null ||
      (typeof result.language_confidence === "number" &&
        result.language_confidence >= 0 &&
        result.language_confidence <= 1)) &&
    Array.isArray(result.segments) &&
    result.segments.length > 0 &&
    result.segments.every(
      (segment) =>
        segment !== null &&
        typeof segment === "object" &&
        typeof segment.start === "number" &&
        segment.start >= 0 &&
        typeof segment.end === "number" &&
        segment.end > segment.start &&
        typeof segment.text === "string" &&
        (segment.confidence === null ||
          (typeof segment.confidence === "number" &&
            segment.confidence >= 0 &&
            segment.confidence <= 1)),
    ) &&
    (result.overall_confidence === null ||
      (typeof result.overall_confidence === "number" &&
        result.overall_confidence >= 0 &&
        result.overall_confidence <= 1)) &&
    (result.low_confidence === null ||
      typeof result.low_confidence === "boolean") &&
    (result.overall_confidence === null) ===
      (result.low_confidence === null) &&
    typeof result.model_name === "string" &&
    result.model_name.length > 0 &&
    typeof result.model_version === "string" &&
    result.model_version.length > 0
  );
}

export function originalTranscriptForReport(
  providerTranscript: string,
  normalizedFallback: string,
) {
  return providerTranscript.trim() ? providerTranscript : normalizedFallback;
}
