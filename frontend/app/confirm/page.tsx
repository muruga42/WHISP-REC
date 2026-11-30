"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useRouter } from "next/navigation";
import { useLocale, interpolate } from "@/components/locale-provider";
import {
  categoriesByScope,
  isCategoryForScope,
  isScope,
  type Scope,
} from "@/lib/categories";
import {
  problemStatuses,
  subcategoriesForCategory,
} from "@/lib/v2-taxonomy";
import type { ReportDraft, Visibility } from "@/lib/types";
import { getAccessToken } from "@/lib/auth-client";
import { CentralVoiceEngine } from "@/components/central-voice-engine";
import {
  isEngine03SpeechResult,
  isSarvamLanguageCode,
  isSavedRecording,
  sarvamLanguages,
  voiceLanguageName,
  type SarvamLanguageCode,
  type VoiceLanguage,
} from "@/lib/voice";

function uploadCorrectionRecording(
  audio: Blob,
  durationMs: number,
  token: string,
) {
  return new Promise<{ status: number; response: unknown }>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("POST", "/api/recordings");
    request.responseType = "text";
    request.timeout = 120_000;
    request.setRequestHeader("Authorization", `Bearer ${token}`);
    request.setRequestHeader("Content-Type", audio.type);
    request.setRequestHeader(
      "X-Recording-Duration-Ms",
      String(Math.round(durationMs)),
    );
    request.onload = () => {
      try {
        resolve({
          status: request.status,
          response: request.responseText
            ? JSON.parse(request.responseText)
            : null,
        });
      } catch {
        resolve({ status: request.status, response: null });
      }
    };
    request.onerror = () => reject(new Error("upload_network_error"));
    request.ontimeout = () => reject(new Error("upload_timeout"));
    request.send(audio);
  });
}

function isReportDraft(value: unknown): value is ReportDraft {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const draft = value as Record<string, unknown>;
  if (!isScope(draft.scope)) {
    return false;
  }
  return (
    (draft.report_type === undefined ||
      draft.report_type === "problem" ||
      draft.report_type === "knowledge") &&
    typeof draft.transcript === "string" &&
    draft.transcript.length >= 5 &&
    draft.transcript.length <= 20_000 &&
    (draft.originalTranscript === undefined ||
      (typeof draft.originalTranscript === "string" &&
        draft.originalTranscript.length <= 6000)) &&
    (draft.sourceTranscript === undefined ||
      (typeof draft.sourceTranscript === "string" &&
        draft.sourceTranscript.length <= 6000)) &&
    (draft.translatedTranscript === undefined ||
      (typeof draft.translatedTranscript === "string" &&
        draft.translatedTranscript.length <= 20_000)) &&
    (draft.reportLanguageTranscript === undefined ||
      (typeof draft.reportLanguageTranscript === "string" &&
        draft.reportLanguageTranscript.length <= 20_000)) &&
    (draft.originalLanguageCode === undefined ||
      isSarvamLanguageCode(draft.originalLanguageCode)) &&
    (draft.targetLanguageCode === undefined ||
      isSarvamLanguageCode(draft.targetLanguageCode)) &&
    (draft.reportLanguageCode === undefined ||
      isSarvamLanguageCode(draft.reportLanguageCode)) &&
    typeof draft.title === "string" &&
    draft.title.length <= 120 &&
    typeof draft.summary === "string" &&
    draft.summary.length <= 800 &&
    isCategoryForScope(draft.scope, draft.category) &&
    Number.isInteger(draft.severity) &&
    Number(draft.severity) >= 1 &&
    Number(draft.severity) <= 5 &&
    typeof draft.severity_reason === "string" &&
    draft.severity_reason.length <= 300 &&
    (typeof draft.location_text === "string" || draft.location_text === null) &&
    (typeof draft.responsible_party === "string" ||
      draft.responsible_party === null) &&
    typeof draft.detected_language === "string" &&
    (typeof draft.affected_people === "string" ||
      draft.affected_people === null) &&
    (typeof draft.required_solution === "string" ||
      draft.required_solution === null) &&
    (draft.knowledge_report === undefined ||
      (typeof draft.knowledge_report === "object" &&
        draft.knowledge_report !== null)) &&
    (draft.subcategory === undefined ||
      typeof draft.subcategory === "string" ||
      draft.subcategory === null) &&
    (draft.required_skills === undefined ||
      (Array.isArray(draft.required_skills) &&
        draft.required_skills.every((skill) => typeof skill === "string"))) &&
    (draft.industry === undefined ||
      typeof draft.industry === "string" ||
      draft.industry === null) &&
    (draft.problem_status === undefined ||
      typeof draft.problem_status === "string") &&
    (draft.missing_information === undefined ||
      (Array.isArray(draft.missing_information) &&
        draft.missing_information.every((item) => typeof item === "string"))) &&
    (draft.occurrence_at === undefined ||
      typeof draft.occurrence_at === "string" ||
      draft.occurrence_at === null) &&
    (draft.source === undefined ||
      draft.source === "ai" ||
      draft.source === "manual") &&
    Array.isArray(draft.tags) &&
    draft.tags.every((tag) => typeof tag === "string") &&
    (typeof draft.lat === "number" || draft.lat === null) &&
    (typeof draft.lng === "number" || draft.lng === null) &&
    (draft.lat === null) === (draft.lng === null) &&
    (draft.scope === "public" ||
      (draft.location_text === null && draft.lat === null && draft.lng === null))
  );
}

function areTagsValid(tags: string[]) {
  return (
    tags.length >= 3 &&
    tags.length <= 6 &&
    new Set(tags).size === tags.length &&
    tags.every((tag) => /^[a-z0-9][a-z0-9_-]{0,30}$/.test(tag))
  );
}

function isSolutionSuggestionResult(
  value: unknown,
): value is { suggestions: string[] } {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "suggestions" in value &&
    Array.isArray(value.suggestions) &&
    value.suggestions.length >= 1 &&
    value.suggestions.length <= 3 &&
    value.suggestions.every(
      (suggestion) =>
        typeof suggestion === "string" &&
        suggestion.trim().length >= 5 &&
        suggestion.trim().length <= 500,
    )
  );
}

export default function ConfirmPage() {
  const router = useRouter();
  const { messages } = useLocale();
  const [report, setReport] = useState<ReportDraft | null>(null);
  const [visibility, setVisibility] = useState<Visibility | "">("");
  const [consent, setConsent] = useState(false);
  const [editing, setEditing] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState("");
  const [locationNotice, setLocationNotice] = useState("");
  const [speechSynthesisAvailable, setSpeechSynthesisAvailable] =
    useState(false);
  const [readingAloud, setReadingAloud] = useState(false);
  const [readAloudError, setReadAloudError] = useState("");
  const [correctionLanguage, setCorrectionLanguage] =
    useState<VoiceLanguage>("unknown");
  const [correctionTranscript, setCorrectionTranscript] = useState("");
  const [correctionOriginalTranscript, setCorrectionOriginalTranscript] =
    useState("");
  const [correctionStatus, setCorrectionStatus] = useState("");
  const [correctionError, setCorrectionError] = useState("");
  const [applyingCorrection, setApplyingCorrection] = useState(false);
  const [correctionTranscribing, setCorrectionTranscribing] = useState(false);
  const [correctionUploadProgress, setCorrectionUploadProgress] =
    useState<number | null>(null);
  const [solutionOrigin, setSolutionOrigin] = useState<"user" | "ai" | null>(
    null,
  );
  const [solutionSuggestions, setSolutionSuggestions] = useState<string[]>([]);
  const [solutionSuggestionsLoading, setSolutionSuggestionsLoading] =
    useState(false);
  const [solutionSuggestionsError, setSolutionSuggestionsError] = useState("");
  const [selectedSolutionSuggestion, setSelectedSolutionSuggestion] = useState<
    number | null
  >(null);
  const solutionSuggestionRequestStartedRef = useRef(false);
  const correctionRecordingIdRef = useRef<string | null>(null);
  const correctionAudioBlobRef = useRef<Blob | null>(null);

  const generateSolutionSuggestions = useCallback(
    async (problem: ReportDraft) => {
      setSolutionSuggestionsLoading(true);
      setSolutionSuggestionsError("");
      try {
        const token = await getAccessToken();
        if (!token) {
          throw new Error("unauthenticated");
        }
        const response = await fetch("/api/solution-suggestions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            title: problem.title,
            summary: problem.summary,
            category: problem.category,
            affected_people: problem.affected_people,
            report_language_code: problem.reportLanguageCode ?? "en-IN",
          }),
        });
        const result: unknown = await response.json().catch(() => null);
        if (!response.ok || !isSolutionSuggestionResult(result)) {
          throw new Error("solution_suggestions_unavailable");
        }
        setSolutionSuggestions(result.suggestions.map((item) => item.trim()));
        setSelectedSolutionSuggestion(null);
      } catch {
        setSolutionSuggestionsError(
          messages.confirm.solutionSuggestionsError,
        );
      } finally {
        setSolutionSuggestionsLoading(false);
      }
    },
    [messages.confirm.solutionSuggestionsError],
  );

  useEffect(() => {
    setSpeechSynthesisAvailable(
      typeof window !== "undefined" &&
        "speechSynthesis" in window &&
        typeof SpeechSynthesisUtterance !== "undefined",
    );
    return () => {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  useEffect(() => {
    const storedDraft = window.sessionStorage.getItem("rec-report-draft");
    if (!storedDraft) {
      setError(messages.confirm.sessionMissing);
      return;
    }

    try {
      const parsed: unknown = JSON.parse(storedDraft);
      if (!isReportDraft(parsed)) {
        setError(messages.confirm.sessionMissing);
        return;
      }
      setReport(parsed);
      if (parsed.required_solution?.trim()) {
        setSolutionOrigin("user");
      } else {
        setSolutionOrigin(null);
      }
    } catch {
      setError(messages.confirm.sessionMissing);
    }
  }, [generateSolutionSuggestions, messages.confirm.sessionMissing]);

  function updateReport<K extends keyof ReportDraft>(
    field: K,
    value: ReportDraft[K],
  ) {
    setReport((current) => (current ? { ...current, [field]: value } : current));
    setConfirmed(false);
    setError("");
  }

  async function translateCorrectionField(
    text: string,
    sourceLanguage: SarvamLanguageCode,
    targetLanguage: SarvamLanguageCode,
    token: string,
  ) {
    if (sourceLanguage === targetLanguage) {
      return text;
    }
    const response = await fetch("/api/translate", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        text,
        source_language_code: sourceLanguage,
        target_language_code: targetLanguage,
      }),
    });
    const result: unknown = await response.json().catch(() => null);
    if (
      !response.ok ||
      !result ||
      typeof result !== "object" ||
      !("translated_text" in result) ||
      typeof result.translated_text !== "string"
    ) {
      throw new Error("Correction translation failed.");
    }
    return result.translated_text;
  }

  async function transcribeCorrection(
    audio: Blob,
    durationMs: number,
    languageHint: string,
  ) {
    setCorrectionTranscribing(true);
    setCorrectionStatus("");
    setCorrectionError("");
    setCorrectionUploadProgress(null);
    try {
      const token = await getAccessToken();
      if (!token) {
        throw new Error("Sign in before recording a correction.");
      }
      if (correctionAudioBlobRef.current !== audio) {
        correctionAudioBlobRef.current = audio;
        correctionRecordingIdRef.current = null;
      }
      if (!correctionRecordingIdRef.current) {
        setCorrectionStatus("Uploading correction audio...");
        const uploaded = await uploadCorrectionRecording(
          audio,
          durationMs,
          token,
        );
        if (
          uploaded.status !== 200 ||
          !uploaded.response ||
          typeof uploaded.response !== "object" ||
          !("recording" in uploaded.response) ||
          !isSavedRecording(uploaded.response.recording)
        ) {
          throw new Error("The correction audio could not be saved.");
        }
        correctionRecordingIdRef.current =
          uploaded.response.recording.recording_id;
      }

      const response = await fetch("/api/speech/transcribe", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          audio_id: correctionRecordingIdRef.current,
          language_hint: languageHint,
        }),
      });
      const result: unknown = await response.json().catch(() => null);
      if (
        !response.ok ||
        !isEngine03SpeechResult(result)
      ) {
        throw new Error("The correction audio could not be transcribed.");
      }
      setCorrectionTranscript(result.normalised_transcript);
      setCorrectionOriginalTranscript(result.original_transcript);
      setCorrectionStatus("Correction instruction transcribed.");
    } catch (reason) {
      setCorrectionError(
        reason instanceof Error
          ? reason.message
          : "The correction could not be processed.",
      );
    } finally {
      setCorrectionTranscribing(false);
      setCorrectionUploadProgress(null);
    }
  }

  async function applyVoiceCorrection() {
    if (!report || !correctionTranscript.trim()) {
      setCorrectionError("Record a correction instruction first.");
      return;
    }
    setApplyingCorrection(true);
    setCorrectionError("");
    setConfirmed(false);
    try {
      const token = await getAccessToken();
      if (!token) {
        throw new Error("Sign in before applying a correction.");
      }
      const structured = {
        scope: report.scope,
        title: report.title,
        summary: report.summary,
        category: report.category,
        severity: report.severity,
        severity_reason: report.severity_reason,
        location_text: report.location_text,
        responsible_party: report.responsible_party,
        detected_language: report.detected_language,
        tags: report.tags,
        affected_people: report.affected_people,
        required_solution: report.required_solution,
      };
      const response = await fetch("/api/voice/correction", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          instruction: correctionTranscript,
          report: structured,
        }),
      });
      const patch: unknown = await response.json().catch(() => null);
      if (!response.ok || !patch || typeof patch !== "object") {
        throw new Error("The correction could not be understood. Repeat it.");
      }
      const next = { ...report };
      const patchRecord = patch as Partial<ReportDraft>;
      for (const key of [
        "title",
        "summary",
        "location_text",
        "responsible_party",
        "affected_people",
        "required_solution",
        "category",
        "scope",
        "severity",
        "tags",
      ] as const) {
        if (Object.hasOwn(patchRecord, key)) {
          Object.assign(next, { [key]: patchRecord[key] });
        }
      }

      const targetLanguage =
        "target_language_code" in patchRecord &&
        isSarvamLanguageCode(patchRecord.target_language_code)
          ? patchRecord.target_language_code
          : next.reportLanguageCode;
      const reportLanguage =
        "report_language_code" in patchRecord &&
        isSarvamLanguageCode(patchRecord.report_language_code)
          ? patchRecord.report_language_code
          : next.reportLanguageCode;
      if (
        targetLanguage &&
        reportLanguage &&
        (targetLanguage !== next.targetLanguageCode ||
          reportLanguage !== next.reportLanguageCode)
      ) {
        const sourceLanguage = next.reportLanguageCode ?? "en-IN";
        const originalLanguage = next.originalLanguageCode ?? sourceLanguage;
        const currentReportTranscript =
          next.reportLanguageTranscript ?? next.transcript;
        const translatedFields = await Promise.all([
          translateCorrectionField(next.title, sourceLanguage, reportLanguage, token),
          translateCorrectionField(next.summary, sourceLanguage, reportLanguage, token),
          translateCorrectionField(
            next.severity_reason,
            sourceLanguage,
            reportLanguage,
            token,
          ),
          next.location_text
            ? translateCorrectionField(
                next.location_text,
                sourceLanguage,
                reportLanguage,
                token,
              )
            : Promise.resolve(next.location_text),
          next.responsible_party
            ? translateCorrectionField(
                next.responsible_party,
                sourceLanguage,
                reportLanguage,
                token,
              )
            : Promise.resolve(next.responsible_party),
          next.affected_people
            ? translateCorrectionField(
                next.affected_people,
                sourceLanguage,
                reportLanguage,
                token,
              )
            : Promise.resolve(next.affected_people),
          next.required_solution
            ? translateCorrectionField(
                next.required_solution,
                sourceLanguage,
                reportLanguage,
                token,
              )
            : Promise.resolve(next.required_solution),
          translateCorrectionField(
            currentReportTranscript,
            sourceLanguage,
            reportLanguage,
            token,
          ),
          translateCorrectionField(
            next.originalTranscript ?? next.transcript,
            originalLanguage,
            targetLanguage,
            token,
          ),
        ]);
        [
          next.title,
          next.summary,
          next.severity_reason,
          next.location_text,
          next.responsible_party,
          next.affected_people,
          next.required_solution,
          next.reportLanguageTranscript,
          next.translatedTranscript,
        ] = translatedFields;
        next.transcript = translatedFields[7];
        next.targetLanguageCode = targetLanguage;
        next.reportLanguageCode = reportLanguage;
      }

      setReport(next);
      if (Object.hasOwn(patchRecord, "required_solution")) {
        const hasRequestedSolution =
          typeof patchRecord.required_solution === "string" &&
          patchRecord.required_solution.trim().length > 0;
        setSolutionOrigin(hasRequestedSolution ? "user" : null);
        setSelectedSolutionSuggestion(null);
        if (
          !hasRequestedSolution &&
          !solutionSuggestionRequestStartedRef.current
        ) {
          solutionSuggestionRequestStartedRef.current = true;
          void generateSolutionSuggestions(next);
        }
      }
      setCorrectionStatus("Correction applied. Review the updated report.");
      setCorrectionTranscript("");
      setCorrectionOriginalTranscript("");
    } catch (reason) {
      setCorrectionError(
        reason instanceof Error
          ? reason.message
          : "The correction could not be applied.",
      );
    } finally {
      setApplyingCorrection(false);
    }
  }

  function confirmSelectedSolutionSuggestion() {
    if (
      !report ||
      selectedSolutionSuggestion === null ||
      !solutionSuggestions[selectedSolutionSuggestion]
    ) {
      return;
    }
    updateReport(
      "required_solution",
      solutionSuggestions[selectedSolutionSuggestion],
    );
    setSolutionOrigin("ai");
  }

  function changeScope(scope: Scope) {
    if (!report) {
      return;
    }
    setReport({
      ...report,
      scope,
      category: categoriesByScope[scope][0],
      subcategory: null,
      required_skills: [],
      location_text:
        scope === "public" ? (report.location_text ?? "") : null,
      lat: scope === "public" ? report.lat : null,
      lng: scope === "public" ? report.lng : null,
    });
    setConfirmed(false);
    setError("");
  }

  function useDeviceLocation() {
    if (!navigator.geolocation) {
      setLocationNotice(messages.confirm.locationError);
      return;
    }

    setLocating(true);
    setLocationNotice("");
    navigator.geolocation.getCurrentPosition(
      (position) => {
        setReport((current) =>
          current
            ? {
                ...current,
                lat: position.coords.latitude,
                lng: position.coords.longitude,
              }
            : current,
        );
        setConfirmed(false);
        setLocating(false);
        setLocationNotice(messages.confirm.locationReady);
      },
      () => {
        setLocating(false);
        setLocationNotice(messages.confirm.locationError);
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  }

  function confirmReport() {
    if (!report) {
      return;
    }
    if (
      report.title.trim().length < 3 ||
      report.summary.trim().length < 10 ||
      report.severity_reason.trim().length < 3
    ) {
      setError(messages.confirm.invalidReport);
      return;
    }
    if (report.scope === "public" && !report.location_text?.trim()) {
      setError(messages.confirm.publicLocationRequired);
      return;
    }
    if (!areTagsValid(report.tags)) {
      setError(messages.confirm.invalidTags);
      return;
    }
    setError("");
    setEditing(false);
    setConfirmed(true);
  }

  function toggleReadAloud() {
    if (!speechSynthesisAvailable) {
      setReadAloudError(messages.confirm.readAloudUnavailable);
      return;
    }
    setReadAloudError("");
    if (readingAloud) {
      window.speechSynthesis.cancel();
      setReadingAloud(false);
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(
      `${report?.title ?? ""}. ${report?.summary ?? ""}`,
    );
    utterance.lang = report?.reportLanguageCode ?? "en-IN";
    utterance.onend = () => setReadingAloud(false);
    utterance.onerror = () => {
      setReadingAloud(false);
      setReadAloudError(messages.confirm.readAloudUnavailable);
    };
    window.speechSynthesis.speak(utterance);
    setReadingAloud(true);
  }

  async function saveReport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!report || !confirmed || !visibility || !consent) {
      if (!visibility) {
        setError(messages.confirm.visibilityRequired);
      } else if (!consent) {
        setError(messages.confirm.consentRequired);
      }
      return;
    }

    setSaving(true);
    setError("");
    try {
      const token = await getAccessToken();
      if (!token) {
        router.push("/login?next=/confirm");
        return;
      }
      const {
        source: _source,
        originalTranscript: _originalTranscript,
        sourceTranscript: _sourceTranscript,
        translatedTranscript: _translatedTranscript,
        reportLanguageTranscript: _reportLanguageTranscript,
        originalLanguageCode: _originalLanguageCode,
        targetLanguageCode: _targetLanguageCode,
        reportLanguageCode: _reportLanguageCode,
        ...reportData
      } = report;
      const response = await fetch("/api/reports", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          ...reportData,
          knowledge_report:
            report.report_type === "knowledge" && report.knowledge_report
              ? {
                  ...report.knowledge_report,
                  original_transcript:
                    report.originalTranscript ??
                    report.sourceTranscript ??
                    report.transcript,
                }
              : report.knowledge_report,
          transcript: report.originalTranscript ?? report.transcript,
          source_transcript:
            report.sourceTranscript ?? report.originalTranscript ?? report.transcript,
          translated_transcript:
            report.translatedTranscript ?? report.transcript,
          report_language_transcript:
            report.reportLanguageTranscript ?? report.transcript,
          original_language_code:
            report.originalLanguageCode ?? report.reportLanguageCode ?? "en-IN",
          target_language_code:
            report.targetLanguageCode ?? report.reportLanguageCode ?? "en-IN",
          report_language_code: report.reportLanguageCode ?? "en-IN",
          location_text:
            report.scope === "public" ? report.location_text?.trim() : null,
          lat: report.scope === "public" ? report.lat : null,
          lng: report.scope === "public" ? report.lng : null,
          visibility,
          consent: true,
        }),
      });
      if (!response.ok) {
        if (response.status === 401) {
          router.push("/login?next=/confirm");
          return;
        }
        if (response.status === 403) {
          const result = await response.json().catch(() => null);
          if (result?.error === "registration_incomplete") {
            router.push("/profile/setup?next=/confirm");
            return;
          }
          setError("Your account is not permitted to submit reports.");
          return;
        }
        if (response.status === 503) {
          setError(messages.confirm.serviceUnavailable);
          return;
        }
        throw new Error("report_submission_failed");
      }

      const result = (await response.json()) as {
        cluster_id: string;
        already_reported: boolean;
        report_id?: string;
      };
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          result.cluster_id,
        ) ||
        typeof result.already_reported !== "boolean"
      ) {
        throw new Error("invalid_report_response");
      }
      if (
        !result.already_reported &&
        (typeof result.report_id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            result.report_id,
          ))
      ) {
        throw new Error("invalid_report_response");
      }
      window.sessionStorage.removeItem("rec-report-draft");
      if (result.report_id) {
        router.push(`/reports/${result.report_id}`);
        return;
      }
      const duplicate = result.already_reported ? "?duplicate=1" : "";
      router.push(`/cluster/${result.cluster_id}${duplicate}`);
    } catch {
      setError(messages.confirm.submitError);
    } finally {
      setSaving(false);
    }
  }

  if (!report) {
    return (
      <main className="page-shell">
        <section className="speak-screen">
          {error ? (
            <p className="error-message" role="alert">{error}</p>
          ) : (
            <p className="center-note">{messages.common.loading}</p>
          )}
          {error && (
            <button
              className="secondary-button"
              type="button"
              onClick={() => router.push("/")}
            >
              {messages.common.back}
            </button>
          )}
        </section>
      </main>
    );
  }

  const categoryOptions = categoriesByScope[report.scope];
  const readback =
    report.detected_language.toLowerCase().startsWith("hi") ||
    report.detected_language.toLowerCase().includes("hinglish")
      ? messages.confirm.readbackHindi
      : messages.confirm.readbackEnglish;
  const canSave =
    confirmed &&
    visibility !== "" &&
    consent &&
    report.title.trim().length >= 3 &&
    report.summary.trim().length >= 10 &&
    report.severity_reason.trim().length >= 3 &&
    areTagsValid(report.tags) &&
    (report.scope !== "public" || Boolean(report.location_text?.trim())) &&
    !saving;

  return (
    <main className="page-shell">
      <nav className="stepper" aria-label={messages.steps.review}>
        <span className="step done"><span className="step-dot">1</span>{messages.steps.speak}</span>
        <span className="step-line" aria-hidden="true" />
        <span className="step active" aria-current="step"><span className="step-dot">2</span>{messages.steps.review}</span>
        <span className="step-line" aria-hidden="true" />
        <span className="step"><span className="step-dot">3</span>{messages.steps.confirm}</span>
        <span className="step-line" aria-hidden="true" />
        <span className="step"><span className="step-dot">4</span>{messages.steps.save}</span>
      </nav>

      <section className="flow-card">
        <p className="eyebrow">{messages.confirm.eyebrow}</p>
        <h1 className="card-title">{messages.confirm.title}</h1>
        <p className="field-label" style={{ marginTop: 18 }}>
          {report.originalTranscript
            ? messages.confirm.originalTranscript
            : messages.confirm.yourWords}
        </p>
        <blockquote className="transcript-quote">
          {report.originalTranscript ?? report.transcript}
        </blockquote>
        {report.sourceTranscript &&
          report.sourceTranscript !== report.originalTranscript && (
            <>
              <p className="field-label">{messages.confirm.editedTranscript}</p>
              <blockquote className="transcript-quote">
                {report.sourceTranscript}
              </blockquote>
            </>
          )}
        {report.translatedTranscript &&
          report.translatedTranscript !==
            (report.originalTranscript ?? report.transcript) && (
            <>
              <p className="field-label">{messages.confirm.outputTranscript}</p>
              <blockquote className="transcript-quote">
                {report.translatedTranscript}
              </blockquote>
            </>
          )}
        {report.reportLanguageTranscript &&
          report.reportLanguageTranscript !== report.translatedTranscript && (
            <>
              <p className="field-label">{messages.confirm.reportTranscript}</p>
              <blockquote className="transcript-quote">
                {report.reportLanguageTranscript}
              </blockquote>
            </>
          )}
        <p className="readback">{readback}</p>
        <button
          className="secondary-button small-button"
          type="button"
          disabled={!speechSynthesisAvailable}
          aria-pressed={readingAloud}
          onClick={toggleReadAloud}
        >
          {readingAloud
            ? messages.confirm.stopReadAloud
            : messages.confirm.readAloud}
        </button>
        {!speechSynthesisAvailable && (
          <p className="form-hint" role="status">
            {messages.confirm.readAloudUnavailable}
          </p>
        )}
        {readAloudError && (
          <p className="form-hint" role="status">{readAloudError}</p>
        )}

        {report.knowledge_report && (
          <section className="knowledge-report-preview" aria-label="Knowledge Report preview">
            <h2>{report.knowledge_report.knowledge_title || "Knowledge Report"}</h2>
            {report.knowledge_report.main_topic && (
              <p><strong>Main topic:</strong> {report.knowledge_report.main_topic}</p>
            )}
            {report.knowledge_report.category && (
              <p><strong>Knowledge category:</strong> {report.knowledge_report.category}</p>
            )}
            {report.knowledge_report.topic && (
              <p><strong>Knowledge topic:</strong> {report.knowledge_report.topic}</p>
            )}
            {report.knowledge_report.contributor_expertise && (
              <p><strong>Contributor expertise:</strong> {report.knowledge_report.contributor_expertise}</p>
            )}
            {report.knowledge_report.introduction && (
              <p><strong>Introduction:</strong> {report.knowledge_report.introduction}</p>
            )}
            {report.knowledge_report.background_context && (
              <p><strong>Background and context:</strong> {report.knowledge_report.background_context}</p>
            )}
            {report.knowledge_report.detailed_explanation && (
              <p><strong>Detailed explanation:</strong> {report.knowledge_report.detailed_explanation}</p>
            )}
            {([
              ["Core concepts", "core_concepts"],
              ["Key insights", "key_insights"],
              ["Experiences shared", "experiences_shared"],
              ["Problems identified", "problems_identified"],
              ["Methods and approaches", "methods_approaches"],
              ["Step-by-step process", "step_by_step_process"],
              ["Tools and resources", "tools_resources"],
              ["Best practices", "best_practices"],
              ["Common mistakes", "common_mistakes"],
              ["Challenges and limitations", "challenges_limitations"],
              ["Solutions discussed", "solutions_discussed"],
              ["Results reported", "results_reported"],
              ["Lessons learned", "lessons_learned"],
              ["Important warnings", "important_warnings"],
              ["Different perspectives", "different_perspectives"],
              ["Unanswered questions", "unanswered_questions"],
              ["Recommendations", "recommendations"],
            ] as const).map(([label, key]) => {
              const items = report.knowledge_report?.[key] ?? [];
              return items.length > 0 ? (
                <div className="knowledge-report-section" key={key}>
                  <strong>{label}</strong>
                  <ul>
                    {items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                </div>
              ) : null;
            })}
            {report.knowledge_report.ai_summary && (
              <p><strong>AI-generated summary:</strong> {report.knowledge_report.ai_summary}</p>
            )}
          </section>
        )}

        <section className="content-card" aria-labelledby="voice-correction-heading">
          <div className="card-heading">
            <div>
              <h2 className="card-title" id="voice-correction-heading">
                Correct this report by voice
              </h2>
              <p className="card-note">
                Record one correction instruction. Only the requested field will change.
              </p>
            </div>
          </div>
          <CentralVoiceEngine
            language={correctionLanguage}
            browserDictationEnabled={report.report_type !== "knowledge"}
            onLanguageChange={setCorrectionLanguage}
            transcript={correctionTranscript}
            onTranscriptChange={setCorrectionTranscript}
            originalTranscript={correctionOriginalTranscript}
            onOriginalTranscriptChange={setCorrectionOriginalTranscript}
            transcribing={correctionTranscribing}
            transcriptionStatus={correctionStatus}
            transcriptionError={correctionError}
            uploadProgress={correctionUploadProgress}
            lowConfidence={null}
            onSecureTranscribe={transcribeCorrection}
          />
          {correctionTranscript && (
            <p className="transcript-quote">{correctionTranscript}</p>
          )}
          <button
            className="primary-button"
            type="button"
            onClick={() => void applyVoiceCorrection()}
            disabled={
              applyingCorrection ||
              correctionTranscribing ||
              !correctionTranscript.trim()
            }
          >
            {applyingCorrection ? "Applying correction…" : "Apply voice correction"}
          </button>
        </section>

        <form onSubmit={saveReport}>
          <section aria-labelledby="understood-heading">
            <div className="card-heading">
              <div>
                <h2 className="card-title" id="understood-heading">
                  {messages.confirm.understood}
                </h2>
                <p className="card-note">
                  {report.source === "manual"
                    ? messages.confirm.manualEntry
                    : messages.confirm.aiSuggestion}
                </p>
              </div>
            </div>

            <div className="form-field full">
              <p className="field-label">{messages.confirm.scope}</p>
              <div className="scope-options" role="group" aria-label={messages.confirm.scope}>
                {(["public", "personal", "business"] as const).map((scope) => (
                  <button
                    className={`scope-option${report.scope === scope ? " selected" : ""}`}
                    type="button"
                    key={scope}
                    disabled={!editing}
                    aria-pressed={report.scope === scope}
                    onClick={() => changeScope(scope)}
                  >
                    {messages.scope[scope]}
                  </button>
                ))}
              </div>
              <p className="form-hint">{messages.confirm.scopeChangeNote}</p>
            </div>

            <div className="form-grid">
              <div className="form-field full">
                <label className="field-label" htmlFor="title">
                  {messages.confirm.titleLabel}
                </label>
                <input
                  className="text-input"
                  id="title"
                  value={report.title}
                  readOnly={!editing}
                  onChange={(event) =>
                    updateReport("title", event.target.value)
                  }
                  required
                  minLength={3}
                  maxLength={120}
                />
              </div>

              <div className="form-field full">
                <label className="field-label" htmlFor="summary">
                  {messages.confirm.summary}
                </label>
                <textarea
                  className="text-area"
                  id="summary"
                  value={report.summary}
                  readOnly={!editing}
                  onChange={(event) =>
                    updateReport("summary", event.target.value)
                  }
                  required
                  minLength={10}
                  maxLength={800}
                  rows={3}
                />
              </div>

              <div className="form-field full">
                <label className="field-label" htmlFor="affected-people">
                  {messages.confirm.affectedPeople}
                </label>
                <textarea
                  className="text-area"
                  id="affected-people"
                  value={report.affected_people ?? ""}
                  readOnly
                  maxLength={500}
                  rows={2}
                />
              </div>

              {solutionOrigin === "user" &&
                report?.required_solution?.trim() && (
                  <p className="form-hint" role="status">
                    {messages.confirm.solutionProvidedByYou}
                  </p>
                )}
              {false && (solutionOrigin === "ai" ||
                !report?.required_solution?.trim()) && (
                <div className="form-field full">
                  <p className="field-label">
                    {messages.confirm.solutionAiSuggestions}
                  </p>
                  {solutionSuggestionsLoading && (
                    <p className="form-hint" role="status">
                      {messages.confirm.solutionSuggestionsLoading}
                    </p>
                  )}
                  {solutionSuggestionsError && (
                    <div>
                      <p className="error-message" role="alert">
                        {solutionSuggestionsError}
                      </p>
                      <button
                        className="secondary-button small-button"
                        type="button"
                        disabled={solutionSuggestionsLoading}
                        onClick={() =>
                          report && void generateSolutionSuggestions(report)
                        }
                      >
                        {messages.confirm.solutionSuggestionsRetry}
                      </button>
                    </div>
                  )}
                  {solutionSuggestions.length > 0 && (
                    <div
                      className="visibility-options"
                      role="radiogroup"
                      aria-label={messages.confirm.solutionAiSuggestions}
                    >
                      {solutionSuggestions.map((suggestion, index) => (
                        <label
                          className={`visibility-option${
                            selectedSolutionSuggestion === index
                              ? " selected"
                              : ""
                          }`}
                          key={`${index}-${suggestion}`}
                        >
                          <input
                            type="radio"
                            name="solution-suggestion"
                            value={index}
                            checked={selectedSolutionSuggestion === index}
                            onChange={() =>
                              setSelectedSolutionSuggestion(index)
                            }
                          />
                          <span>
                            <strong>
                              {interpolate(
                                messages.confirm.solutionSuggestionOption,
                                { index: index + 1 },
                              )}
                            </strong>
                            <small>{suggestion}</small>
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                  {selectedSolutionSuggestion !== null && (
                    <button
                      className="secondary-button small-button"
                      type="button"
                      disabled={solutionSuggestionsLoading}
                      onClick={confirmSelectedSolutionSuggestion}
                    >
                      {messages.confirm.solutionSuggestionConfirm}
                    </button>
                  )}
                </div>
              )}

              <div className="form-field full">
                <label className="field-label" htmlFor="required-solution">
                  {messages.confirm.requiredSolution}
                </label>
                <textarea
                  className="text-area"
                  id="required-solution"
                  value={report.required_solution ?? ""}
                  readOnly
                  maxLength={800}
                  rows={3}
                />
                {solutionOrigin === "ai" && report.required_solution?.trim() && (
                  <p className="form-hint" role="status">
                    {messages.confirm.solutionSelectedByAi}
                  </p>
                )}
              </div>

              <div className="form-field">
                <label className="field-label" htmlFor="category">
                  {messages.confirm.category}
                </label>
                <select
                  className="select-input"
                  id="category"
                  value={report.category}
                  disabled={!editing}
                  onChange={(event) =>
                    isCategoryForScope(report.scope, event.target.value) &&
                    updateReport("category", event.target.value)
                  }
                >
                  {categoryOptions.map((category) => (
                    <option key={category} value={category}>
                      {messages.categories[category]}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field">
                <label className="field-label" htmlFor="subcategory">
                  Subcategory
                </label>
                <select
                  className="select-input"
                  id="subcategory"
                  value={report.subcategory ?? ""}
                  disabled={!editing}
                  onChange={(event) =>
                    updateReport("subcategory", event.target.value || null)
                  }
                >
                  <option value="">Not specified</option>
                  {subcategoriesForCategory(report.category).map((subcategory) => (
                    <option key={subcategory} value={subcategory}>
                      {subcategory.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              </div>

              {(report.missing_information ?? []).length > 0 && (
                <div className="form-field full">
                  <p className="field-label">Missing information</p>
                  <ul>
                    {(report.missing_information ?? []).map((item, index) => (
                      <li key={`${item}-${index}`}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="form-field full">
                <label className="field-label" htmlFor="problem-status">
                  Problem status
                </label>
                <select
                  className="select-input"
                  id="problem-status"
                  value={report.problem_status ?? "INSUFFICIENT_INFORMATION"}
                  disabled={!editing}
                  onChange={(event) =>
                    updateReport(
                      "problem_status",
                      event.target.value as NonNullable<ReportDraft["problem_status"]>,
                    )
                  }
                >
                  {problemStatuses.map((status) => (
                    <option key={status} value={status}>
                      {status.replaceAll("_", " ").toLowerCase()}
                    </option>
                  ))}
                </select>
              </div>

              <div className="form-field full">
                <label className="field-label" htmlFor="required-skills">
                  Required skills
                </label>
                <input
                  className="text-input"
                  id="required-skills"
                  value={(report.required_skills ?? []).join(", ")}
                  readOnly={!editing}
                  onChange={(event) =>
                    updateReport(
                      "required_skills",
                      event.target.value
                        .split(",")
                        .map((skill) => skill.trim())
                        .filter(Boolean),
                    )
                  }
                />
              </div>

              <div className="form-field">
                <label className="field-label">
                  {interpolate(messages.confirm.severity, {
                    value: report.severity,
                  })}
                </label>
                <div className="severity-picker" role="group" aria-label={messages.confirm.severity}>
                  {[1, 2, 3, 4, 5].map((severity) => (
                    <button
                      className={`severity-choice${report.severity === severity ? " selected" : ""}`}
                      type="button"
                      key={severity}
                      disabled={!editing}
                      aria-pressed={report.severity === severity}
                      onClick={() => updateReport("severity", severity)}
                    >
                      {severity}
                    </button>
                  ))}
                </div>
              </div>

              <div className="form-field full">
                <label className="field-label" htmlFor="severity-reason">
                  {messages.confirm.severityReason}
                </label>
                <input
                  className="text-input"
                  id="severity-reason"
                  value={report.severity_reason}
                  readOnly
                  required
                  minLength={3}
                  maxLength={300}
                />
              </div>

              {report.scope === "public" && (
                <div className="form-field full">
                  <label className="field-label" htmlFor="location">
                    {messages.confirm.location}
                  </label>
                  <input
                    className="text-input"
                    id="location"
                    value={report.location_text ?? ""}
                    readOnly
                    required
                    maxLength={160}
                    placeholder={messages.confirm.locationPlaceholder}
                  />
                  <p className="form-hint">{messages.confirm.locationHint}</p>
                  <button
                    className="location-button"
                    type="button"
                    disabled={locating || saving}
                    onClick={useDeviceLocation}
                  >
                    {locating
                      ? messages.confirm.gettingLocation
                      : messages.confirm.useCurrentLocation}
                  </button>
                  {locationNotice && (
                    <p className="form-hint" role="status">{locationNotice}</p>
                  )}
                </div>
              )}

              {report.scope === "public" && (
                <div className="form-field">
                  <label className="field-label" htmlFor="occurrence-at">
                    Occurrence date and time
                  </label>
                  <input
                    className="text-input"
                    id="occurrence-at"
                    type="datetime-local"
                    value={
                      report.occurrence_at
                        ? report.occurrence_at.slice(0, 16)
                        : ""
                    }
                    disabled={!editing}
                    onChange={(event) =>
                      updateReport(
                        "occurrence_at",
                        event.target.value
                          ? new Date(event.target.value).toISOString()
                          : null,
                      )
                    }
                  />
                </div>
              )}

              <div className="form-field full">
                <label className="field-label" htmlFor="responsible-party">
                  {messages.confirm.responsibleParty}
                </label>
                <input
                  className="text-input"
                  id="responsible-party"
                  value={report.responsible_party ?? ""}
                  readOnly
                  maxLength={120}
                />
              </div>

              <div className="form-field full">
                <label className="field-label" htmlFor="tags">
                  {messages.confirm.tags}
                </label>
                <input
                  className="text-input"
                  id="tags"
                  value={report.tags.join(", ")}
                  readOnly
                />
                <p className="form-hint">{messages.confirm.tagsHint}</p>
              </div>
            </div>
          </section>

          <fieldset className="visibility-group">
            <legend className="field-label">{messages.confirm.visibility}</legend>
            <div className="visibility-options">
              {(["private", "community"] as const).map((option) => (
                <label
                  className={`visibility-option${visibility === option ? " selected" : ""}`}
                  key={option}
                >
                  <input
                    type="radio"
                    name="visibility"
                    value={option}
                    checked={visibility === option}
                    onChange={() => setVisibility(option)}
                  />
                  <span>
                    <strong>{messages.confirm[option]}</strong>
                    <small>
                      {option === "private"
                        ? messages.confirm.privateHelp
                        : messages.confirm.communityHelp}
                    </small>
                  </span>
                </label>
              ))}
            </div>
            {visibility === "private" && (
              <p className="form-hint">{messages.confirm.privateCountNote}</p>
            )}
          </fieldset>

          <label className="consent-row">
            <input
              type="checkbox"
              checked={consent}
              onChange={(event) => setConsent(event.target.checked)}
            />
            <span>{messages.confirm.consent}</span>
          </label>

          {error && <p className="error-message" role="alert">{error}</p>}
          {confirmed && (
            <p className="form-hint" role="status">{messages.confirm.confirmedNote}</p>
          )}

          <div className="action-row">
            <div className="action-group">
              <button
                className="secondary-button small-button"
                type="button"
                onClick={() => {
                  setEditing(true);
                  setConfirmed(false);
                }}
              >
                {messages.confirm.editButton}
              </button>
              <button
                className="danger-button small-button"
                type="button"
                onClick={() => {
                  window.sessionStorage.removeItem("rec-report-draft");
                  router.push("/");
                }}
              >
                {messages.confirm.rerecordButton}
              </button>
            </div>
            <button
              className="secondary-button small-button"
              type="button"
              disabled={confirmed || saving}
              onClick={confirmReport}
            >
              {messages.confirm.confirmButton}
            </button>
            <button className="primary-button" type="submit" disabled={!canSave}>
              {saving ? messages.confirm.saving : messages.confirm.saveButton}
            </button>
          </div>
        </form>
      </section>
    </main>
  );
}
