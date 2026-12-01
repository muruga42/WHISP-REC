"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { interpolate, useLocale } from "@/components/locale-provider";
import { CentralVoiceEngine } from "@/components/central-voice-engine";
import { getAccessToken } from "@/lib/auth-client";
import { readApiErrorCode } from "@/lib/api-error";
import {
  categoriesByScope,
  isCategoryForScope,
  isScope,
  type Scope,
} from "@/lib/categories";
import {
  isSarvamLanguageCode,
  isEngine03SpeechResult,
  isSavedRecording,
  languageHintForVoice,
  originalTranscriptForReport,
  sarvamLanguages,
  type SarvamLanguageCode,
  type VoiceLanguage,
  voiceLanguageName,
} from "@/lib/voice";
import type { ReportDraft, StructuredReport, Visibility } from "@/lib/types";

type WorkflowStage = "speak" | "review" | "confirm" | "publish" | "completed";

type WorkflowSnapshot = {
  stage: WorkflowStage;
  report: ReportDraft;
  visibility: Visibility | "";
  consent: boolean;
  reportId: string | null;
  publishedAt: string | null;
};

type ManualDraft = {
  scope: Scope;
  title: string;
  summary: string;
  category: string;
  knowledgeCategory: string;
  severity: number;
  location: string;
  tags: string;
};

const initialManualDraft: ManualDraft = {
  scope: "public",
  title: "",
  summary: "",
  category: "water",
  knowledgeCategory: "agriculture",
  severity: 2,
  location: "",
  tags: "",
};

function uploadRecording(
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
    request.onabort = () => reject(new Error("upload_cancelled"));
    request.send(audio);
  });
}

function isStructuredReport(value: unknown): value is StructuredReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const report = value as Record<string, unknown>;
  return (
    isScope(report.scope) &&
    (report.report_type === undefined ||
      report.report_type === "problem" ||
      report.report_type === "knowledge") &&
    typeof report.title === "string" &&
    typeof report.summary === "string" &&
    isCategoryForScope(report.scope, report.category) &&
    Number.isInteger(report.severity) &&
    typeof report.severity_reason === "string" &&
    (typeof report.location_text === "string" ||
      report.location_text === null) &&
    (typeof report.responsible_party === "string" ||
      report.responsible_party === null) &&
    typeof report.detected_language === "string" &&
    (typeof report.affected_people === "string" ||
      report.affected_people === null) &&
    (typeof report.required_solution === "string" ||
      report.required_solution === null) &&
    (report.subcategory === undefined ||
      typeof report.subcategory === "string" ||
      report.subcategory === null) &&
    (report.required_skills === undefined ||
      (Array.isArray(report.required_skills) &&
        report.required_skills.every((skill) => typeof skill === "string"))) &&
    (report.industry === undefined ||
      typeof report.industry === "string" ||
      report.industry === null) &&
    (report.problem_status === undefined ||
      typeof report.problem_status === "string") &&
    (report.knowledge_report === undefined ||
      (typeof report.knowledge_report === "object" &&
        report.knowledge_report !== null)) &&
    (report.missing_information === undefined ||
      (Array.isArray(report.missing_information) &&
        report.missing_information.every((item) => typeof item === "string"))) &&
    (report.occurrence_at === undefined ||
      typeof report.occurrence_at === "string" ||
      report.occurrence_at === null) &&
    Array.isArray(report.tags) &&
    report.tags.every((tag) => typeof tag === "string")
  );
}

export default function SpeakPageWithSearchParams() {
  return (
    <Suspense fallback={<main className="page-shell"><p className="center-note">Loading…</p></main>}>
      <SpeakPage />
    </Suspense>
  );
}

function isWorkflowSnapshot(value: unknown): value is WorkflowSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const snapshot = value as Record<string, unknown>;
  const report = snapshot.report;
  if (!isStructuredReport(report)) {
    return false;
  }
  const reportRecord = report as Record<string, unknown>;
  return (
    ["speak", "review", "confirm", "publish", "completed"].includes(
      String(snapshot.stage),
    ) &&
    typeof reportRecord.transcript === "string" &&
    (reportRecord.originalTranscript === undefined ||
      typeof reportRecord.originalTranscript === "string") &&
    (reportRecord.sourceTranscript === undefined ||
      typeof reportRecord.sourceTranscript === "string") &&
    (reportRecord.translatedTranscript === undefined ||
      typeof reportRecord.translatedTranscript === "string") &&
    (reportRecord.reportLanguageTranscript === undefined ||
      typeof reportRecord.reportLanguageTranscript === "string") &&
    (typeof reportRecord.lat === "number" || reportRecord.lat === null) &&
    (typeof reportRecord.lng === "number" || reportRecord.lng === null) &&
    (snapshot.visibility === "" ||
      snapshot.visibility === "private" ||
      snapshot.visibility === "community") &&
    typeof snapshot.consent === "boolean" &&
    (typeof snapshot.reportId === "string" || snapshot.reportId === null) &&
    (typeof snapshot.publishedAt === "string" ||
      snapshot.publishedAt === null)
  );
}

function SpeakPage() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { messages } = useLocale();
  const knowledgeMode = searchParams.get("mode") === "knowledge";
  const [workflowStage, setWorkflowStage] = useState<WorkflowStage>("speak");
  const [draftReport, setDraftReport] = useState<ReportDraft | null>(null);
  const [visibility, setVisibility] = useState<Visibility | "">("");
  const [consent, setConsent] = useState(false);
  const [reportId, setReportId] = useState<string | null>(null);
  const [publishedAt, setPublishedAt] = useState<string | null>(null);
  const [savingReport, setSavingReport] = useState(false);
  const [publishingReport, setPublishingReport] = useState(false);
  const [workflowError, setWorkflowError] = useState("");
  const [transcript, setTranscript] = useState("");
  const [originalTranscript, setOriginalTranscript] = useState("");
  const [language, setLanguage] = useState<VoiceLanguage>("unknown");
  const [detectedLanguage, setDetectedLanguage] =
    useState<SarvamLanguageCode | null>(null);
  const [outputLanguage, setOutputLanguage] =
    useState<SarvamLanguageCode>("en-IN");
  const [reportLanguage, setReportLanguage] =
    useState<SarvamLanguageCode>("en-IN");
  const [selectedScope, setSelectedScope] = useState<Scope>("public");
  const [translatedTranscript, setTranslatedTranscript] = useState("");
  const [correctionTranscript, setCorrectionTranscript] = useState("");
  const [correctionOriginalTranscript, setCorrectionOriginalTranscript] =
    useState("");
  const [correctionError, setCorrectionError] = useState("");
  const [correctionStatus, setCorrectionStatus] = useState("");
  const [correctionLanguage, setCorrectionLanguage] =
    useState<VoiceLanguage>("unknown");
  const [correctionTranscribing, setCorrectionTranscribing] = useState(false);
  const [correctionUploadProgress, setCorrectionUploadProgress] =
    useState<number | null>(null);
  const [applyingCorrection, setApplyingCorrection] = useState(false);
  const [correctionApplied, setCorrectionApplied] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);
  const [structuring, setStructuring] = useState(false);
  const [error, setError] = useState("");
  const [secureTranscribing, setSecureTranscribing] = useState(false);
  const [secureTranscriptionStatus, setSecureTranscriptionStatus] = useState("");
  const [secureTranscriptionError, setSecureTranscriptionError] = useState("");
  const [secureUploadProgress, setSecureUploadProgress] = useState<number | null>(
    null,
  );
  const [lowConfidence, setLowConfidence] = useState<boolean | null>(null);
  const [manual, setManual] = useState<ManualDraft>(initialManualDraft);
  const uploadedAudioBlobRef = useRef<Blob | null>(null);
  const recordingIdRef = useRef<string | null>(null);
  const correctionAudioBlobRef = useRef<Blob | null>(null);
  const correctionRecordingIdRef = useRef<string | null>(null);
  const correctionInFlightRef = useRef(false);
  const saveInFlightRef = useRef(false);
  const publishInFlightRef = useRef(false);

  useEffect(() => {
    if (knowledgeMode) {
      setSelectedScope("business");
      setManual((current) => ({
        ...current,
        scope: "business",
        category: "customers",
        location: "",
      }));
    }
  }, [knowledgeMode]);

  useEffect(() => {
    const savedWorkflow = window.sessionStorage.getItem("rec-report-workflow");
    if (savedWorkflow) {
      try {
        const parsed: unknown = JSON.parse(savedWorkflow);
        if (isWorkflowSnapshot(parsed)) {
          const snapshotType =
            parsed.report.report_type ??
            "problem";
          if (
            (knowledgeMode && snapshotType === "knowledge") ||
            (!knowledgeMode && snapshotType !== "knowledge")
          ) {
            setWorkflowStage(parsed.stage);
            setDraftReport(parsed.report);
            setVisibility(parsed.visibility);
            setConsent(parsed.consent);
            setReportId(parsed.reportId);
            setPublishedAt(parsed.publishedAt);
          }
        } else {
          setWorkflowError("The saved report draft could not be restored.");
        }
      } catch {
        setWorkflowError("The saved report draft could not be restored.");
      }
    }

    const scope = new URLSearchParams(window.location.search).get("scope");
    if (scope === "personal" || scope === "public" || scope === "business") {
      setSelectedScope(scope);
      setManual((current) => ({
        ...current,
        scope,
        category: categoriesByScope[scope][0],
        location: scope === "public" ? current.location : "",
      }));
    }
  }, [knowledgeMode]);

  useEffect(() => {
    if (!draftReport) {
      return;
    }
    const snapshot: WorkflowSnapshot = {
      stage: workflowStage,
      report: draftReport,
      visibility,
      consent,
      reportId,
      publishedAt,
    };
    window.sessionStorage.setItem(
      "rec-report-workflow",
      JSON.stringify(snapshot),
    );
    window.sessionStorage.setItem(
      "rec-report-draft",
      JSON.stringify(draftReport),
    );
  }, [
    consent,
    draftReport,
    publishedAt,
    reportId,
    visibility,
    workflowStage,
  ]);

  async function transcribeSecurely(
    audio: Blob,
    durationMs: number,
    languageHint: string,
  ) {
    if (saveInFlightRef.current) {
      return;
    }
    saveInFlightRef.current = true;
    setSecureTranscribing(true);
    setDetectedLanguage(null);
    setSecureTranscriptionStatus("");
    setSecureTranscriptionError("");
    setSecureUploadProgress(null);
    setLowConfidence(false);
    try {
      const token = await getAccessToken();
      if (!token) {
        throw new Error(messages.speak.secureLoginRequired);
      }

      if (uploadedAudioBlobRef.current !== audio) {
        uploadedAudioBlobRef.current = audio;
        recordingIdRef.current = null;
      }

      if (!recordingIdRef.current) {
        setSecureTranscriptionStatus(messages.speak.uploadingAudio);
        const uploadResponse = await uploadRecording(
          audio,
          durationMs,
          token,
          setSecureUploadProgress,
        );
        if (uploadResponse.status === 401) {
          throw new Error(messages.speak.secureLoginRequired);
        }
        if (uploadResponse.status === 403) {
          const errorCode = await readApiErrorCode(uploadResponse);
          throw new Error(
            errorCode === "registration_incomplete"
              ? messages.speak.secureRegistrationRequired
              : messages.speak.privateAudioSaveFailed,
          );
        }
        if (uploadResponse.status === 413) {
          throw new Error(messages.speak.recordingTooLarge);
        }
        if (uploadResponse.status === 422) {
          throw new Error(messages.speak.recordingInvalid);
        }
        if (uploadResponse.status === 502 || uploadResponse.status === 503) {
          throw new Error(messages.speak.secureBackendUnavailable);
        }
        if (!uploadResponse.ok) {
          throw new Error(messages.speak.privateAudioSaveFailed);
        }
        const uploadResult: unknown = await uploadResponse.json();
        if (
          !uploadResult ||
          typeof uploadResult !== "object" ||
          !("recording" in uploadResult) ||
          !isSavedRecording(uploadResult.recording)
        ) {
          throw new Error(messages.speak.privateAudioSaveFailed);
        }
        recordingIdRef.current = uploadResult.recording.recording_id;
        setSecureUploadProgress(null);
        setSecureTranscriptionStatus(messages.speak.privateAudioSaved);
      }

      const response = await fetch("/api/speech/transcribe", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          audio_id: recordingIdRef.current,
          language_hint: languageHint,
        }),
      });
      if (response.status === 401) {
        throw new Error(messages.speak.secureLoginRequired);
      }
      if (response.status === 403) {
        const errorCode = await readApiErrorCode(response);
        throw new Error(
          errorCode === "registration_incomplete"
            ? messages.speak.secureRegistrationRequired
            : messages.speak.secureTranscriptionFailed,
        );
      }
      if (response.status === 503) {
        throw new Error(messages.speak.secureProviderUnavailable);
      }
      if (response.status === 413) {
        throw new Error(messages.speak.secureAudioTooLong);
      }
      if (!response.ok) {
        throw new Error(messages.speak.secureTranscriptionFailed);
      }
      const result: unknown = await response.json();
      if (!isEngine03SpeechResult(result)) {
        throw new Error(messages.speak.secureTranscriptionFailed);
      }

      setOriginalTranscript(result.original_transcript);
      setTranscript(result.normalised_transcript);
      setLowConfidence(result.low_confidence);
      setDetectedLanguage(
        isSarvamLanguageCode(result.detected_language)
          ? result.detected_language
          : null,
      );
      setSecureTranscriptionStatus(
        result.overall_confidence === null
          ? interpolate(messages.speak.secureTranscriptNoConfidence, {
              language: result.detected_language,
            })
          : interpolate(messages.speak.secureTranscriptComplete, {
              language: result.detected_language,
              confidence: Math.round(result.overall_confidence * 100),
            }),
      );
      if (result.normalised_transcript.trim().length >= 5) {
        const sourceLanguageCode =
          (isSarvamLanguageCode(language)
            ? language
            : isSarvamLanguageCode(result.detected_language)
              ? result.detected_language
              : "en-IN");
        await generateAiDraft(
          result.normalised_transcript,
          sourceLanguageCode,
          result.original_transcript,
        );
      }
    } catch (reason) {
      const errorMessage =
        reason instanceof Error && reason.message === "upload_timeout"
          ? messages.speak.uploadTimedOut
          : reason instanceof Error && reason.message === "upload_network_error"
            ? messages.speak.uploadUnconfirmed
            : reason instanceof Error
              ? reason.message
              : messages.speak.secureTranscriptionFailed;
      setSecureTranscriptionError(
        errorMessage,
      );
    } finally {
      saveInFlightRef.current = false;
      setSecureUploadProgress(null);
      setSecureTranscribing(false);
    }
  }

  async function translateTranscript(
    text: string,
    sourceLanguageCode: SarvamLanguageCode,
    targetLanguageCode: SarvamLanguageCode,
    token: string,
  ) {
    if (sourceLanguageCode === targetLanguageCode) {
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
        source_language_code: sourceLanguageCode,
        target_language_code: targetLanguageCode,
      }),
    });
    const result: unknown = await response.json().catch(() => null);
    if (!response.ok) {
      const errorCode =
        result && typeof result === "object" && "error" in result
          ? result.error
          : null;
      if (errorCode === "sarvam_quota_exceeded") {
        throw new Error(messages.speak.translationQuotaExceeded);
      }
      if (response.status === 401) {
        throw new Error(messages.speak.secureLoginRequired);
      }
      throw new Error(messages.speak.translationFailed);
    }
    if (
      !result ||
      typeof result !== "object" ||
      !("translated_text" in result) ||
      typeof result.translated_text !== "string" ||
      !result.translated_text.trim()
    ) {
      throw new Error(messages.speak.translationFailed);
    }
    return result.translated_text;
  }

  async function transcribeCorrection(
    audio: Blob,
    durationMs: number,
    languageHint: string,
  ) {
    if (correctionInFlightRef.current) {
      return;
    }

    correctionInFlightRef.current = true;
    setCorrectionTranscribing(true);
    setCorrectionStatus("");
    setCorrectionError("");
    setCorrectionUploadProgress(null);
    try {
      const token = await getAccessToken();
      if (!token) {
        throw new Error(messages.speak.secureLoginRequired);
      }

      if (correctionAudioBlobRef.current !== audio) {
        correctionAudioBlobRef.current = audio;
        correctionRecordingIdRef.current = null;
      }
      if (!correctionRecordingIdRef.current) {
        setCorrectionStatus("Uploading correction audio...");
        const uploadResponse = await uploadRecording(
          audio,
          durationMs,
          token,
          setCorrectionUploadProgress,
        );
        if (uploadResponse.status === 401) {
          throw new Error(messages.speak.secureLoginRequired);
        }
        if (uploadResponse.status === 403) {
          throw new Error(messages.speak.secureRegistrationRequired);
        }
        if (uploadResponse.status === 413) {
          throw new Error(messages.speak.recordingTooLarge);
        }
        if (uploadResponse.status === 422) {
          throw new Error(messages.speak.recordingInvalid);
        }
        if (uploadResponse.status === 502 || uploadResponse.status === 503) {
          throw new Error(messages.speak.secureBackendUnavailable);
        }
        if (!uploadResponse.ok) {
          throw new Error(messages.speak.privateAudioSaveFailed);
        }

        const uploadResult: unknown = await uploadResponse.json();
        if (
          !uploadResult ||
          typeof uploadResult !== "object" ||
          !("recording" in uploadResult) ||
          !isSavedRecording(uploadResult.recording)
        ) {
          throw new Error(messages.speak.privateAudioSaveFailed);
        }
        correctionRecordingIdRef.current =
          uploadResult.recording.recording_id;
      }

      setCorrectionStatus("Transcribing correction audio...");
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
      if (!response.ok || !isEngine03SpeechResult(result)) {
        throw new Error(
          response.status === 503
            ? messages.speak.secureProviderUnavailable
            : messages.speak.secureTranscriptionFailed,
        );
      }

      setCorrectionTranscript(result.normalised_transcript);
      setCorrectionOriginalTranscript(result.original_transcript);
      setCorrectionApplied(false);
      setCorrectionStatus("Correction instruction transcribed.");
    } catch (reason) {
      setCorrectionError(
        reason instanceof Error && reason.message === "upload_timeout"
          ? messages.speak.uploadTimedOut
          : reason instanceof Error && reason.message === "upload_network_error"
            ? messages.speak.uploadUnconfirmed
            : reason instanceof Error
              ? reason.message
              : messages.speak.secureTranscriptionFailed,
      );
    } finally {
      correctionInFlightRef.current = false;
      setCorrectionUploadProgress(null);
      setCorrectionTranscribing(false);
    }
  }

  async function applyVoiceCorrection() {
    if (!draftReport || !correctionTranscript.trim()) {
      setCorrectionError("Record a correction instruction first.");
      return;
    }

    setApplyingCorrection(true);
    setCorrectionError("");
    setConsent(false);
    try {
      const token = await getAccessToken();
      if (!token) {
        throw new Error("Sign in before applying a correction.");
      }

      const response = await fetch("/api/voice/correction", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          instruction: correctionTranscript,
          report: {
            report_type: knowledgeMode ? "knowledge" : "problem",
            scope: draftReport.scope,
            title:
              knowledgeMode && draftReport.knowledge_report
                ? draftReport.knowledge_report.knowledge_title
                : draftReport.title,
            summary: draftReport.summary,
            category: draftReport.category,
            severity: draftReport.severity,
            severity_reason: draftReport.severity_reason,
            location_text: draftReport.location_text,
            responsible_party: draftReport.responsible_party,
            detected_language: draftReport.detected_language,
            report_language_code: draftReport.reportLanguageCode ?? "en-IN",
            target_language_code: draftReport.targetLanguageCode ?? "en-IN",
            tags: draftReport.tags,
            affected_people: draftReport.affected_people,
            required_solution: draftReport.required_solution,
          },
        }),
      });
      const patch: unknown = await response.json().catch(() => null);
      if (
        !response.ok ||
        !patch ||
        typeof patch !== "object" ||
        Array.isArray(patch) ||
        Object.keys(patch).length === 0
      ) {
        throw new Error("The correction could not be understood. Repeat it.");
      }

      const next = { ...draftReport };
      const patchRecord = patch as Partial<ReportDraft> & {
        report_language_code?: unknown;
        target_language_code?: unknown;
      };
      const correctionFields = [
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
      ] as const;
      const allowedFields = new Set<string>([
        ...correctionFields,
        "report_language_code",
        "target_language_code",
      ]);
      if (Object.keys(patchRecord).some((key) => !allowedFields.has(key))) {
        throw new Error("The correction response was invalid. Please try again.");
      }
      for (const key of correctionFields) {
        if (Object.hasOwn(patchRecord, key)) {
          if (key === "title" && knowledgeMode) {
            if (
              !next.knowledge_report ||
              typeof patchRecord.title !== "string" ||
              patchRecord.title.trim().length < 3 ||
              patchRecord.title.trim().length > 120
            ) {
              throw new Error("The correction response was invalid. Please try again.");
            }
            next.knowledge_report = {
              ...next.knowledge_report,
              knowledge_title: patchRecord.title,
            };
          } else {
            Object.assign(next, { [key]: patchRecord[key] });
          }
        }
      }

      const targetLanguage = isSarvamLanguageCode(
        patchRecord.target_language_code,
      )
        ? patchRecord.target_language_code
        : next.targetLanguageCode;
      const nextReportLanguage = isSarvamLanguageCode(
        patchRecord.report_language_code,
      )
        ? patchRecord.report_language_code
        : next.reportLanguageCode;
      if (
        targetLanguage &&
        nextReportLanguage &&
        (targetLanguage !== next.targetLanguageCode ||
          nextReportLanguage !== next.reportLanguageCode)
      ) {
        const sourceLanguage = next.reportLanguageCode ?? "en-IN";
        const originalLanguage = next.originalLanguageCode ?? sourceLanguage;
        const currentReportTranscript =
          next.reportLanguageTranscript ?? next.transcript;
        const translatedFields = await Promise.all([
          translateTranscript(next.title, sourceLanguage, nextReportLanguage, token),
          translateTranscript(next.summary, sourceLanguage, nextReportLanguage, token),
          translateTranscript(
            next.severity_reason,
            sourceLanguage,
            nextReportLanguage,
            token,
          ),
          next.location_text
            ? translateTranscript(
                next.location_text,
                sourceLanguage,
                nextReportLanguage,
                token,
              )
            : Promise.resolve(next.location_text),
          next.responsible_party
            ? translateTranscript(
                next.responsible_party,
                sourceLanguage,
                nextReportLanguage,
                token,
              )
            : Promise.resolve(next.responsible_party),
          next.affected_people
            ? translateTranscript(
                next.affected_people,
                sourceLanguage,
                nextReportLanguage,
                token,
              )
            : Promise.resolve(next.affected_people),
          next.required_solution
            ? translateTranscript(
                next.required_solution,
                sourceLanguage,
                nextReportLanguage,
                token,
              )
            : Promise.resolve(next.required_solution),
          translateTranscript(
            currentReportTranscript,
            sourceLanguage,
            nextReportLanguage,
            token,
          ),
          translateTranscript(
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
        next.reportLanguageCode = nextReportLanguage;
      }

      setDraftReport(next);
      setSelectedScope(next.scope);
      setConsent(false);
      setCorrectionApplied(true);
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

  async function generateAiDraft(
    sourceTranscript: string,
    sourceLanguageCode: SarvamLanguageCode,
    providerOriginalTranscript: string,
  ) {
    setError("");
    setStructuring(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        setManualOpen(true);
        throw new Error(messages.speak.secureLoginRequired);
      }

      const preservedOriginal = originalTranscriptForReport(
        providerOriginalTranscript,
        sourceTranscript,
      );
      const outputTranscript = await translateTranscript(
        sourceTranscript,
        sourceLanguageCode,
        outputLanguage,
        token,
      );
      const reportTranscript =
        reportLanguage === outputLanguage
          ? outputTranscript
          : await translateTranscript(
              sourceTranscript,
              sourceLanguageCode,
              reportLanguage,
              token,
            );
      setTranslatedTranscript(outputTranscript);

      const response = await fetch("/api/structure", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          transcript: reportTranscript,
          source_language_code: sourceLanguageCode,
          target_language_code: outputLanguage,
          report_language_code: reportLanguage,
          scope_hint: knowledgeMode ? "business" : selectedScope,
          report_type: knowledgeMode ? "knowledge" : "problem",
        }),
      });
      if (!response.ok) {
        setManualOpen(true);
        throw new Error(
          response.status === 503
            ? messages.speak.aiUnavailable
            : messages.speak.aiFailed,
        );
      }
      const result: unknown = await response.json();
      if (!isStructuredReport(result)) {
        throw new Error(messages.speak.aiFailed);
      }
      const category =
        isCategoryForScope(selectedScope, result.category)
          ? result.category
          : categoriesByScope[selectedScope][0];
      continueToReview({
        ...result,
        scope: selectedScope,
        category,
        transcript: reportTranscript,
        originalTranscript: preservedOriginal,
        sourceTranscript,
        translatedTranscript: outputTranscript,
        reportLanguageTranscript: reportTranscript,
        originalLanguageCode: sourceLanguageCode,
        targetLanguageCode: outputLanguage,
        reportLanguageCode: reportLanguage,
        lat: null,
        lng: null,
        source: "ai",
      });
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : messages.speak.aiFailed,
      );
    } finally {
      setStructuring(false);
    }
  }

  function continueToReview(report: ReportDraft) {
    setDraftReport(report);
    setCorrectionTranscript("");
    setCorrectionOriginalTranscript("");
    setCorrectionError("");
    setCorrectionStatus("");
    setCorrectionApplied(false);
    correctionAudioBlobRef.current = null;
    correctionRecordingIdRef.current = null;
    setVisibility(report.scope === "personal" ? "private" : "community");
    setConsent(false);
    setReportId(null);
    setPublishedAt(null);
    setWorkflowError("");
    setWorkflowStage("review");
  }

  function updateManual<K extends keyof ManualDraft>(
    key: K,
    value: ManualDraft[K],
  ) {
    setManual((current) => ({ ...current, [key]: value }));
  }

  function updateManualScope(scope: Scope) {
    setManual((current) => ({
      ...current,
      scope,
      category: categoriesByScope[scope][0],
      location: scope === "public" ? current.location : "",
    }));
  }

  function createManualDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (manual.title.trim().length < 3 || manual.summary.trim().length < 10) {
      setError("Record a report title and description before continuing.");
      return;
    }
    const tags = manual.tags
      .split(",")
      .map((tag) => tag.trim().toLowerCase())
      .filter(Boolean);
    if (
      tags.length < 3 ||
      tags.length > 6 ||
      new Set(tags).size !== tags.length ||
      tags.some((tag) => !/^[a-z0-9][a-z0-9_-]{0,30}$/.test(tag))
    ) {
      setError(messages.speak.tagsError);
      return;
    }
    if (manual.scope === "public" && manual.location.trim().length < 2) {
      setError(messages.speak.locationRequired);
      return;
    }
    const category = categoriesByScope[manual.scope].find(
      (value) => value === manual.category,
    );
    if (!category) {
      setError(messages.common.unknownError);
      return;
    }

    const report: ReportDraft = {
      report_type: knowledgeMode ? "knowledge" : "problem",
      scope: manual.scope,
      title: manual.title.trim(),
      summary: manual.summary.trim(),
      category,
      severity: manual.severity,
      severity_reason: messages.speak.manualSeverityReason,
      location_text:
        manual.scope === "public" ? manual.location.trim() : null,
      responsible_party: null,
      detected_language: isSarvamLanguageCode(language)
        ? voiceLanguageName(language)
        : detectedLanguage
          ? voiceLanguageName(detectedLanguage)
          : "English",
      tags,
      affected_people: null,
      required_solution: null,
      knowledge_report: {
        knowledge_title: manual.title.trim(),
        introduction: manual.summary.trim(),
        category: knowledgeMode ? manual.knowledgeCategory : manual.category,
        topic: manual.knowledgeCategory,
        contributor_expertise: "",
        main_topic: knowledgeMode ? manual.knowledgeCategory : manual.category,
        background_context: "",
        detailed_explanation: manual.summary.trim(),
        core_concepts: [],
        key_insights: [manual.summary.trim()],
        experiences_shared: [],
        problems_identified: knowledgeMode ? [] : [manual.summary.trim()],
        methods_approaches: [],
        step_by_step_process: [],
        tools_resources: [],
        best_practices: [],
        common_mistakes: [],
        challenges_limitations: [],
        solutions_discussed: [],
        results_reported: [],
        lessons_learned: [],
        important_warnings: [],
        different_perspectives: [],
        unanswered_questions: [],
        recommendations: [],
        original_transcript: originalTranscript.trim() || manual.summary.trim(),
        ai_summary: manual.summary.trim(),
      },
      transcript: `${manual.title.trim()}. ${manual.summary.trim()}`,
      sourceTranscript: manual.summary.trim(),
      translatedTranscript: manual.summary.trim(),
      reportLanguageTranscript: manual.summary.trim(),
      originalLanguageCode: isSarvamLanguageCode(language)
        ? language
        : detectedLanguage ?? "en-IN",
      targetLanguageCode: outputLanguage,
      reportLanguageCode: reportLanguage,
      ...(originalTranscript.trim()
        ? { originalTranscript: originalTranscript.trim() }
        : {}),
      lat: null,
      lng: null,
      source: "manual",
    };
    continueToReview(report);
  }

  function updateReviewTitle(value: string) {
    setDraftReport((current) => current ? { ...current, title: value } : current);
  }

  function updateReviewSummary(value: string) {
    setDraftReport((current) =>
      current
        ? {
            ...current,
            summary: value,
            transcript: value,
            translatedTranscript: value,
            reportLanguageTranscript: value,
          }
        : current,
    );
  }

  function updateKnowledgeText(
    field:
      | "knowledge_title"
      | "introduction"
      | "category"
      | "topic"
      | "contributor_expertise"
      | "main_topic"
      | "background_context"
      | "detailed_explanation"
      | "ai_summary",
    value: string,
  ) {
    setDraftReport((current) => {
      if (!current?.knowledge_report) return current;
      const next = {
        ...current,
        knowledge_report: {
          ...current.knowledge_report,
          [field]: value,
        },
      };
      if (field === "knowledge_title") {
        next.title = value;
      }
      if (field === "introduction" || field === "ai_summary") {
        next.summary = value || next.summary;
        next.transcript = next.originalTranscript ?? next.transcript;
        next.reportLanguageTranscript =
          next.reportLanguageTranscript ?? value;
      }
      return next;
    });
  }

  function updateKnowledgeList(
    field:
      | "core_concepts"
      | "key_insights"
      | "experiences_shared"
      | "problems_identified"
      | "methods_approaches"
      | "step_by_step_process"
      | "tools_resources"
      | "best_practices"
      | "common_mistakes"
      | "challenges_limitations"
      | "solutions_discussed"
      | "results_reported"
      | "lessons_learned"
      | "important_warnings"
      | "different_perspectives"
      | "unanswered_questions"
      | "recommendations",
    value: string,
  ) {
    setDraftReport((current) => {
      if (!current?.knowledge_report) return current;
      return {
        ...current,
        knowledge_report: {
          ...current.knowledge_report,
          [field]: value
            .split("\n")
            .map((item) => item.trim())
            .filter(Boolean),
        },
      };
    });
  }

  function updateDraftScope(scope: Scope) {
    setSelectedScope(scope);
    setDraftReport((current) =>
      current
        ? {
            ...current,
            scope,
            category: categoriesByScope[scope][0],
            location_text: scope === "public" ? current.location_text : null,
            lat: scope === "public" ? current.lat : null,
            lng: scope === "public" ? current.lng : null,
          }
        : current,
    );
    setVisibility(scope === "personal" ? "private" : "community");
  }

  function reportRequestBody(report: ReportDraft, selectedVisibility: Visibility) {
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
    const knowledgeReport =
      report.report_type === "knowledge" && report.knowledge_report
        ? {
            ...report.knowledge_report,
            original_transcript:
              report.originalTranscript ??
              report.sourceTranscript ??
              report.transcript,
          }
        : undefined;
    return {
      ...reportData,
      knowledge_report: knowledgeReport,
      transcript: report.originalTranscript ?? report.transcript,
      source_transcript:
        report.sourceTranscript ?? report.originalTranscript ?? report.transcript,
      translated_transcript: report.translatedTranscript ?? report.transcript,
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
      visibility: selectedVisibility,
      consent: true,
    };
  }

  async function confirmReport() {
    if (!draftReport || saveInFlightRef.current || savingReport) {
      return;
    }
    if (!consent) {
      setWorkflowError("Please confirm that this report is accurate before continuing.");
      return;
    }
    if (
      draftReport.title.trim().length < 3 ||
      draftReport.summary.trim().length < 10
    ) {
      setWorkflowError("Add a report title and description before continuing.");
      return;
    }
    if (draftReport.scope === "public" && !draftReport.location_text?.trim()) {
      setWorkflowError("Add the affected area before continuing with a public report.");
      return;
    }
    if (
      draftReport.tags.length < 3 ||
      draftReport.tags.length > 6 ||
      new Set(draftReport.tags).size !== draftReport.tags.length ||
      draftReport.tags.some((tag) => !/^[a-z0-9][a-z0-9_-]{0,30}$/.test(tag))
    ) {
      setWorkflowError("This report needs 3–6 valid matching keywords before it can be saved.");
      return;
    }
    if (!visibility) {
      setWorkflowError("Choose who can see this report.");
      return;
    }

    saveInFlightRef.current = true;
    setSavingReport(true);
    setWorkflowError("");
    try {
      const token = await getAccessToken();
      if (!token) {
        router.push("/login?next=/speak");
        return;
      }
      const response = await fetch("/api/reports", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(reportRequestBody(draftReport, visibility)),
      });
      const result: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 401) {
          router.push("/login?next=/speak");
          return;
        }
        if (
          response.status === 403 &&
          result &&
          typeof result === "object" &&
          "error" in result &&
          result.error === "registration_incomplete"
        ) {
          router.push("/profile/setup?next=/speak");
          return;
        }
        throw new Error(
          response.status === 503
            ? messages.confirm.serviceUnavailable
            : "The report draft could not be saved. Please try again.",
        );
      }
      if (
        !result ||
        typeof result !== "object" ||
        !("report_id" in result) ||
        typeof result.report_id !== "string" ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
          result.report_id,
        )
      ) {
        throw new Error(
          "This report matches an existing report and cannot be published as a new one.",
        );
      }
      setReportId(result.report_id);
      setWorkflowStage("publish");
    } catch (reason) {
      setWorkflowError(
        reason instanceof Error
          ? reason.message
          : "The report draft could not be saved. Please try again.",
      );
    } finally {
      saveInFlightRef.current = false;
      setSavingReport(false);
    }
  }

  async function publishReport() {
    if (!reportId || publishingReport || publishInFlightRef.current) {
      return;
    }
    publishInFlightRef.current = true;
    setPublishingReport(true);
    setWorkflowError("");
    try {
      const token = await getAccessToken();
      if (!token) {
        router.push("/login?next=/speak");
        return;
      }
      const response = await fetch(
        `/api/reports/${encodeURIComponent(reportId)}/publish`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({}),
        },
      );
      const result: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 401) {
          router.push("/login?next=/speak");
          return;
        }
        if (response.status === 403) {
          throw new Error(
            "Your account or report visibility does not permit publication. Review your account and visibility settings.",
          );
        }
        throw new Error("The report could not be published. Please try again.");
      }
      if (
        !result ||
        typeof result !== "object" ||
        !("report_id" in result) ||
        result.report_id !== reportId ||
        !("publication_status" in result) ||
        result.publication_status !== "PUBLISHED" ||
        !("published_at" in result) ||
        typeof result.published_at !== "string" ||
        !("visibility" in result) ||
        (result.visibility !== "private" && result.visibility !== "community")
      ) {
        throw new Error("The server did not confirm publication. Please try again.");
      }
      setVisibility(result.visibility);
      setPublishedAt(result.published_at);
      setWorkflowStage("completed");
    } catch (reason) {
      setWorkflowError(
        reason instanceof Error
          ? reason.message
          : "The report could not be published. Please try again.",
      );
    } finally {
      publishInFlightRef.current = false;
      setPublishingReport(false);
    }
  }

  function resetWorkflow() {
    window.sessionStorage.removeItem("rec-report-workflow");
    window.sessionStorage.removeItem("rec-report-draft");
    setWorkflowStage("speak");
    setDraftReport(null);
    setVisibility("");
    setConsent(false);
    setReportId(null);
    setPublishedAt(null);
    setWorkflowError("");
    setTranscript("");
    setOriginalTranscript("");
    setCorrectionTranscript("");
    setCorrectionOriginalTranscript("");
    setCorrectionError("");
    setCorrectionStatus("");
    setCorrectionApplied(false);
    correctionAudioBlobRef.current = null;
    correctionRecordingIdRef.current = null;
    setError("");
    setManual(initialManualDraft);
    setManualOpen(false);
    setSelectedScope("public");
  }

  return (
    <main className="page-shell report-workflow-shell">
      <nav className="report-workflow-progress" aria-label="Reporting progress">
        {(["speak", "review", "confirm", "publish"] as const).map(
          (step, index) => {
            const activeIndex =
              workflowStage === "completed"
                ? 3
                : (["speak", "review", "confirm", "publish"] as const).indexOf(
                    workflowStage,
                  );
            const complete = index < activeIndex || workflowStage === "completed";
            return (
              <div
                className={`report-workflow-step${complete ? " done" : ""}${index === activeIndex ? " active" : ""}`}
                key={step}
                aria-current={index === activeIndex ? "step" : undefined}
              >
                <span className="report-workflow-dot" aria-hidden="true">
                  {complete ? "✓" : index + 1}
                </span>
                <span>{step.toUpperCase()}</span>
              </div>
            );
          },
        )}
      </nav>

      <section className="report-workflow-stage">
        {workflowStage === "speak" && (
          <div className="report-workflow-card">
            <p className="eyebrow">{messages.speak.eyebrow}</p>
            <h1 className="page-title">
              {knowledgeMode ? "Share Your Knowledge" : "Speak your problem"}
            </h1>
            <p className="page-description">
              {knowledgeMode
                ? "Speak from your experience in your preferred language."
                : "Tell us what happened in your preferred language."}
            </p>
            <div className="report-workflow-options">
              {!knowledgeMode && <div className="form-field">
                <label className="field-label" htmlFor="workflow-scope">
                  Report scope
                </label>
                <select
                  className="select-input"
                  id="workflow-scope"
                  value={selectedScope}
                  onChange={(event) => {
                    const scope = event.target.value;
                    if (isScope(scope)) {
                      setSelectedScope(scope);
                      setManual((current) => ({
                        ...current,
                        scope,
                        category: categoriesByScope[scope][0],
                        location: scope === "public" ? current.location : "",
                      }));
                    }
                  }}
                  disabled={secureTranscribing || structuring}
                >
                  {(["personal", "public", "business"] as const).map((scope) => (
                    <option key={scope} value={scope}>
                      {scope === "personal" ? "SELF" : scope.toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>}
              <div className="form-field">
                <label className="field-label" htmlFor="workflow-language">
                  {messages.speak.reportLanguage}
                </label>
                <select
                  className="select-input"
                  id="workflow-language"
                  value={reportLanguage}
                  onChange={(event) => {
                    const selected = event.target.value as SarvamLanguageCode;
                    setReportLanguage(selected);
                    setOutputLanguage(selected);
                  }}
                  disabled={secureTranscribing || structuring}
                >
                  {sarvamLanguages.map((option) => (
                    <option key={option.value} value={option.value}>
                      {messages.speak.languages[option.label]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            <CentralVoiceEngine
              language={language}
              browserDictationEnabled={!knowledgeMode}
              onLanguageChange={setLanguage}
              transcript={transcript}
              onTranscriptChange={setTranscript}
              originalTranscript={originalTranscript}
              onOriginalTranscriptChange={setOriginalTranscript}
              transcribing={secureTranscribing || structuring}
              transcriptionStatus={
                structuring ? messages.speak.understanding : secureTranscriptionStatus
              }
              transcriptionError={secureTranscriptionError}
              uploadProgress={secureUploadProgress}
              lowConfidence={lowConfidence}
              transcriptLabel={
                knowledgeMode
                  ? "Share what you know"
                  : undefined
              }
              transcriptHint={
                knowledgeMode
                  ? "Describe your professional expertise, practical experience, methods, lessons learned, or useful knowledge. Avoid invented facts."
                  : undefined
              }
              transcriptPlaceholder={
                knowledgeMode
                  ? "For example: In my experience growing crops, ... "
                  : undefined
              }
              onSecureTranscribe={transcribeSecurely}
            />
            {error && <p className="error-message" role="alert">{error}</p>}
            <details
              className="report-workflow-manual"
              open={manualOpen}
              onToggle={(event) => setManualOpen(event.currentTarget.open)}
            >
              <summary>
                {knowledgeMode ? "Create Knowledge Report manually" : messages.speak.manualInstead}
              </summary>
              <p className="card-note">{messages.speak.manualDescription}</p>
              <form onSubmit={createManualDraft}>
                <div className="form-grid">
                  <div className="form-field">
                    <label className="field-label" htmlFor="manual-title">
                      {knowledgeMode ? "Knowledge title" : messages.confirm.titleLabel}
                    </label>
                    <input
                      className="text-input"
                      id="manual-title"
                      value={manual.title}
                      onChange={(event) =>
                        updateManual("title", event.target.value)
                      }
                      minLength={3}
                      maxLength={120}
                      required
                    />
                  </div>
                  <div className="form-field">
                    <label className="field-label" htmlFor="manual-category">
                      {knowledgeMode ? "Knowledge category" : messages.confirm.category}
                    </label>
                    {knowledgeMode ? (
                      <select
                        className="select-input"
                        id="manual-category"
                        value={manual.knowledgeCategory}
                        onChange={(event) =>
                          updateManual("knowledgeCategory", event.target.value)
                        }
                      >
                        {[
                          "agriculture",
                          "technology",
                          "health",
                          "education",
                          "craft",
                          "business",
                          "environment",
                          "community",
                          "other",
                        ].map((value) => (
                          <option key={value} value={value}>
                            {value[0].toUpperCase() + value.slice(1)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <select
                        className="select-input"
                        id="manual-category"
                        value={manual.category}
                        onChange={(event) =>
                          updateManual("category", event.target.value)
                        }
                      >
                        {categoriesByScope[manual.scope].map((value) => (
                          <option key={value} value={value}>
                            {messages.categories[value]}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                  <div className="form-field full">
                    <label className="field-label" htmlFor="manual-summary">
                      {knowledgeMode ? "What you want to share" : messages.confirm.summary}
                    </label>
                    <textarea
                      className="text-area"
                      id="manual-summary"
                      value={manual.summary}
                      onChange={(event) =>
                        updateManual("summary", event.target.value)
                      }
                      minLength={10}
                      maxLength={800}
                      required
                      rows={3}
                    />
                  </div>
                  {manual.scope === "public" && (
                    <div className="form-field">
                      <label className="field-label" htmlFor="manual-location">
                        {messages.confirm.location}
                      </label>
                      <input
                        className="text-input"
                        id="manual-location"
                        value={manual.location}
                        onChange={(event) =>
                          updateManual("location", event.target.value)
                        }
                        maxLength={160}
                        required
                      />
                    </div>
                  )}
                  <div className="form-field">
                    <label className="field-label" htmlFor="manual-tags">
                      {knowledgeMode ? "Knowledge keywords" : messages.speak.tags}
                    </label>
                    <input
                      className="text-input"
                      id="manual-tags"
                      value={manual.tags}
                      onChange={(event) =>
                        updateManual("tags", event.target.value)
                      }
                      maxLength={200}
                      required
                    />
                  </div>
                </div>
                <button className="secondary-button" type="submit">
                  {messages.speak.reviewManual}
                </button>
              </form>
            </details>
          </div>
        )}

        {workflowStage === "review" && draftReport && (
          <div className="report-workflow-card">
            <p className="eyebrow">Stage 2 · Review</p>
            <h1 className="page-title">
              {knowledgeMode ? "Review your Knowledge Report" : "Review your report"}
            </h1>
            <div className="report-review-fields">
              <div className="form-field">
                <label className="field-label" htmlFor="review-title">
                  {messages.confirm.titleLabel}
                </label>
                <input
                  className="text-input"
                  id="review-title"
                  value={draftReport.title}
                  maxLength={120}
                  onChange={(event) => updateReviewTitle(event.target.value)}
                />
              </div>
              <div className="form-field">
                <label className="field-label" htmlFor="review-summary">
                  {messages.speak.reportLanguage}
                </label>
                <textarea
                  className="text-area report-review-summary"
                  id="review-summary"
                  value={draftReport.summary}
                  maxLength={800}
                  onChange={(event) => updateReviewSummary(event.target.value)}
                  rows={5}
                />
              </div>
            </div>
            {draftReport.originalTranscript && (
              <details className="report-original-transcript">
                <summary>View original transcript</summary>
                <p>{draftReport.originalTranscript}</p>
              </details>
            )}
            <section
              className="content-card"
              aria-labelledby="voice-correction-heading"
            >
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
                browserDictationEnabled={!knowledgeMode}
                onLanguageChange={setCorrectionLanguage}
                transcript={correctionTranscript}
                onTranscriptChange={(value) => {
                  setCorrectionTranscript(value);
                  setCorrectionApplied(false);
                }}
                originalTranscript={correctionOriginalTranscript}
                onOriginalTranscriptChange={setCorrectionOriginalTranscript}
                transcribing={correctionTranscribing}
                transcriptionStatus={correctionStatus}
                transcriptionError={correctionError}
                uploadProgress={correctionUploadProgress}
                lowConfidence={null}
                transcriptId="report-voice-correction"
                transcriptLabel="Recognized correction"
                transcriptHint="Say the specific change you want to make to this report."
                onSecureTranscribe={transcribeCorrection}
              />
              {correctionError && (
                <p className="error-message" role="alert">
                  {correctionError}
                </p>
              )}
              <button
                className="primary-button"
                type="button"
                onClick={() => void applyVoiceCorrection()}
                disabled={
                  applyingCorrection ||
                  correctionApplied ||
                  !correctionTranscript.trim()
                }
              >
                {applyingCorrection
                  ? "Applying correction…"
                  : correctionApplied
                    ? "Correction applied"
                    : "Apply voice correction"}
              </button>
            </section>
            {knowledgeMode && draftReport.knowledge_report && (
              <section className="knowledge-report-preview" aria-label="Knowledge Report review">
                <h2>Edit Knowledge Report</h2>
                {([
                  ["Knowledge title", "knowledge_title", 120],
                  ["Introduction", "introduction", 800],
                  ["Knowledge category", "category", 120],
                  ["Knowledge topic", "topic", 120],
                  ["Contributor expertise", "contributor_expertise", 500],
                  ["Main topic", "main_topic", 120],
                  ["Background and context", "background_context", 2000],
                  ["Detailed explanation", "detailed_explanation", 2000],
                  ["AI-generated summary", "ai_summary", 800],
                ] as const).map(([label, field, maxLength]) => (
                  <div className="form-field" key={field}>
                    <label className="field-label" htmlFor={`knowledge-${field}`}>
                      {label}
                    </label>
                    <textarea
                      className="text-area"
                      id={`knowledge-${field}`}
                      value={draftReport.knowledge_report?.[field] ?? ""}
                      maxLength={maxLength}
                      rows={field === "detailed_explanation" ? 5 : 2}
                      onChange={(event) => updateKnowledgeText(field, event.target.value)}
                    />
                  </div>
                ))}
                {([
                  ["Core concepts", "core_concepts"],
                  ["Key insights", "key_insights"],
                  ["Real-world experiences", "experiences_shared"],
                  ["Problems identified", "problems_identified"],
                  ["Methods and approaches", "methods_approaches"],
                  ["Step-by-step process", "step_by_step_process"],
                  ["Tools and resources", "tools_resources"],
                  ["Best practices", "best_practices"],
                  ["Common mistakes", "common_mistakes"],
                  ["Challenges and limitations", "challenges_limitations"],
                  ["Solutions discussed", "solutions_discussed"],
                  ["Results and outcomes", "results_reported"],
                  ["Lessons learned", "lessons_learned"],
                  ["Important warnings", "important_warnings"],
                  ["Different perspectives", "different_perspectives"],
                  ["Unanswered questions", "unanswered_questions"],
                  ["Recommendations", "recommendations"],
                ] as const).map(([label, field]) => (
                  <div className="form-field" key={field}>
                    <label className="field-label" htmlFor={`knowledge-list-${field}`}>
                      {label}
                    </label>
                    <textarea
                      className="text-area"
                      id={`knowledge-list-${field}`}
                      value={(draftReport.knowledge_report?.[field] ?? []).join("\n")}
                      rows={3}
                      placeholder="Add one item per line"
                      onChange={(event) => updateKnowledgeList(field, event.target.value)}
                    />
                  </div>
                ))}
              </section>
            )}
            {workflowError && (
              <p className="error-message" role="alert">{workflowError}</p>
            )}
            <div className="report-workflow-actions">
              <button
                className="secondary-button"
                type="button"
                onClick={() => setWorkflowStage("speak")}
              >
                Back
              </button>
              <button
                className="primary-button"
                type="button"
                disabled={
                  draftReport.title.trim().length < 3 ||
                  draftReport.summary.trim().length < 10
                }
                onClick={() => {
                  setWorkflowError("");
                  setWorkflowStage("confirm");
                }}
              >
                Continue
              </button>
            </div>
          </div>
        )}

        {workflowStage === "confirm" && draftReport && (
          <div className="report-workflow-card">
            <p className="eyebrow">Stage 3 · Confirm</p>
            <h1 className="page-title">
              {knowledgeMode ? "Approve your Knowledge Report" : "Confirm your report"}
            </h1>
            <article className="report-confirm-preview">
              <p className="field-label">
                {messages.categories[draftReport.category]} · {messages.scope[draftReport.scope]}
              </p>
              <h2>{draftReport.title}</h2>
              <p>{draftReport.summary}</p>
              {draftReport.scope === "public" && (
                <div className="form-field">
                  <label className="field-label" htmlFor="confirm-location">
                    {messages.confirm.location}
                  </label>
                  <input
                    className="text-input"
                    id="confirm-location"
                    value={draftReport.location_text ?? ""}
                    maxLength={160}
                    onChange={(event) =>
                      setDraftReport((current) =>
                        current
                          ? { ...current, location_text: event.target.value }
                          : current,
                      )
                    }
                  />
                </div>
              )}
            </article>
            {knowledgeMode && draftReport.knowledge_report && (
              <section className="knowledge-report-preview" aria-label="Knowledge Report approval preview">
                <h2>{draftReport.knowledge_report.knowledge_title || "Knowledge Report"}</h2>
                {draftReport.knowledge_report.introduction && (
                  <p><strong>Introduction:</strong> {draftReport.knowledge_report.introduction}</p>
                )}
                {draftReport.knowledge_report.detailed_explanation && (
                  <p><strong>Detailed explanation:</strong> {draftReport.knowledge_report.detailed_explanation}</p>
                )}
              </section>
            )}
            <fieldset className="report-workflow-visibility">
              <legend className="field-label">{messages.confirm.visibility}</legend>
              {draftReport.scope === "personal" ? (
                <p className="form-hint">
                  SELF reports remain private and are never shown in public discovery.
                </p>
              ) : (
                <>
                  <label className="visibility-option selected">
                    <input
                      type="radio"
                      name="workflow-visibility"
                      value="community"
                      checked={visibility === "community"}
                      onChange={() => setVisibility("community")}
                    />
                    <span>
                      <strong>{messages.confirm.community}</strong>
                      <small>{messages.confirm.communityHelp}</small>
                    </span>
                  </label>
                  <p className="form-hint">
                    Public and business reports must use Community visibility to be published.
                  </p>
                </>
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
            {workflowError && (
              <p className="error-message" role="alert">{workflowError}</p>
            )}
            <div className="report-workflow-actions">
              <button
                className="secondary-button"
                type="button"
                disabled={savingReport}
                onClick={() => setWorkflowStage("review")}
              >
                Back
              </button>
              <button
                className="primary-button"
                type="button"
                disabled={
                  savingReport ||
                  !consent ||
                  !visibility ||
                  (draftReport.scope !== "personal" &&
                    visibility !== "community") ||
                  draftReport.title.trim().length < 3 ||
                  draftReport.summary.trim().length < 10 ||
                  (draftReport.scope === "public" &&
                    !draftReport.location_text?.trim())
                }
                onClick={() => void confirmReport()}
              >
                {savingReport ? "Saving report…" : "Confirm report"}
              </button>
            </div>
          </div>
        )}

        {(workflowStage === "publish" || workflowStage === "completed") &&
          draftReport && (
            <div className="report-workflow-card">
              <p className="eyebrow">
                {workflowStage === "completed"
                  ? "Publication complete"
                  : knowledgeMode
                    ? "Stage 4 · Publish Knowledge"
                    : "Stage 4 · Publish"}
              </p>
              <h1 className="page-title">{draftReport.title}</h1>
              <p
                className="report-publication-status"
                role="status"
                aria-live="polite"
              >
                {workflowStage === "completed"
                  ? `Published successfully${publishedAt ? ` · ${new Date(publishedAt).toLocaleString()}` : ""}`
                  : "Draft saved · Not published"}
              </p>
              {workflowError && (
                <p className="error-message" role="alert">{workflowError}</p>
              )}
              {workflowStage === "publish" && (
                <>
                  {draftReport.scope !== "personal" && visibility !== "community" && (
                    <p className="form-hint" role="status">
                      Public and business reports must use Community visibility to be published.
                    </p>
                  )}
                  <div className="report-workflow-actions">
                    {draftReport.scope !== "personal" && visibility !== "community" && (
                      <button
                        className="secondary-button"
                        type="button"
                        onClick={() => setWorkflowStage("confirm")}
                      >
                        Change visibility
                      </button>
                    )}
                    <button
                      className="primary-button"
                      type="button"
                      disabled={
                        publishingReport ||
                        (draftReport.scope !== "personal" &&
                          visibility !== "community")
                      }
                      onClick={() => void publishReport()}
                    >
                      {publishingReport ? "Publishing…" : "Publish Report"}
                    </button>
                  </div>
                </>
              )}
              {workflowStage === "completed" && reportId && (
                <div className="report-workflow-actions">
                  <a
                    className="primary-button"
                    href={`/reports/${encodeURIComponent(reportId)}`}
                  >
                    View report
                  </a>
                  <button
                    className="secondary-button"
                    type="button"
                    onClick={resetWorkflow}
                  >
                    Start another report
                  </button>
                </div>
              )}
            </div>
          )}
      </section>
    </main>
  );
}
