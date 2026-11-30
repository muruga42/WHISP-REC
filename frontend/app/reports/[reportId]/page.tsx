"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { useLocale } from "@/components/locale-provider";
import { getAccessToken } from "@/lib/auth-client";
import {
  isSarvamLanguageCode,
  sarvamLanguages,
  type SarvamLanguageCode,
} from "@/lib/voice";
import type { KnowledgeReport } from "@/lib/types";

type ReportTranslation = {
  language_code: SarvamLanguageCode;
  title: string;
  summary: string;
  translated_transcript: string;
  affected_people: string | null;
  required_solution: string | null;
};

type ReportDetails = {
  report_id: string;
  user_id: string | null;
  scope: "public" | "personal" | "business";
  title: string;
  summary: string;
  category: string;
  status: string;
  publication_status?: "DRAFT" | "READY_TO_PUBLISH" | "PUBLISHED";
  published_at?: string | null;
  visibility?: "private" | "community";
  consent?: boolean;
  location_text: string | null;
  original_language_code: SarvamLanguageCode;
  target_language_code: SarvamLanguageCode;
  report_language_code: SarvamLanguageCode;
  transcript: string;
  source_transcript: string;
  translated_transcript: string;
  report_language_transcript: string;
  translations: ReportTranslation[];
  created_at: string;
  knowledge_report?: KnowledgeReport;
  report_type?: "problem" | "knowledge";
};

function isReportTranslation(value: unknown): value is ReportTranslation {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const translation = value as Record<string, unknown>;
  return (
    isSarvamLanguageCode(translation.language_code) &&
    typeof translation.title === "string" &&
    typeof translation.summary === "string" &&
    typeof translation.translated_transcript === "string" &&
    (translation.affected_people === null ||
      typeof translation.affected_people === "string") &&
    (translation.required_solution === null ||
      typeof translation.required_solution === "string")
  );
}

function isReportDetails(value: unknown): value is ReportDetails {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const report = value as Record<string, unknown>;
  return (
    typeof report.report_id === "string" &&
    (typeof report.user_id === "string" || report.user_id === null) &&
    (report.scope === "public" ||
      report.scope === "personal" ||
      report.scope === "business") &&
    typeof report.title === "string" &&
    typeof report.summary === "string" &&
    typeof report.category === "string" &&
    typeof report.status === "string" &&
    (report.publication_status === undefined ||
      report.publication_status === "DRAFT" ||
      report.publication_status === "READY_TO_PUBLISH" ||
      report.publication_status === "PUBLISHED") &&
    (report.published_at === undefined ||
      report.published_at === null ||
      typeof report.published_at === "string") &&
    (report.visibility === undefined ||
      report.visibility === "private" ||
      report.visibility === "community") &&
    (report.consent === undefined || typeof report.consent === "boolean") &&
    (typeof report.location_text === "string" ||
      report.location_text === null) &&
    isSarvamLanguageCode(report.original_language_code) &&
    isSarvamLanguageCode(report.target_language_code) &&
    isSarvamLanguageCode(report.report_language_code) &&
    typeof report.transcript === "string" &&
    typeof report.source_transcript === "string" &&
    typeof report.translated_transcript === "string" &&
    typeof report.report_language_transcript === "string" &&
    typeof report.created_at === "string" &&
    (report.knowledge_report === undefined ||
      (typeof report.knowledge_report === "object" &&
        report.knowledge_report !== null)) &&
    (report.report_type === undefined ||
      report.report_type === "problem" ||
      report.report_type === "knowledge") &&
    Array.isArray(report.translations) &&
    report.translations.every(isReportTranslation)
  );
}

export default function ReportDetailPage() {
  const params = useParams<{ reportId: string }>();
  const { messages } = useLocale();
  const [report, setReport] = useState<ReportDetails | null>(null);
  const [displayLanguage, setDisplayLanguage] =
    useState<SarvamLanguageCode>("en-IN");
  const [loading, setLoading] = useState(true);
  const [publishing, setPublishing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();

    async function loadReport() {
      setLoading(true);
      setError("");
      try {
        const token = await getAccessToken();
        const response = await fetch(
          `/api/reports/${encodeURIComponent(params.reportId)}`,
          {
            signal: controller.signal,
            cache: "no-store",
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
          },
        );
        if (!response.ok) {
          throw new Error("report_load_failed");
        }
        const result: unknown = await response.json();
        if (!isReportDetails(result)) {
          throw new Error("invalid_report_response");
        }
        setReport(result);
        setDisplayLanguage(result.report_language_code);
      } catch {
        if (!controller.signal.aborted) {
          setError(messages.reports.loadError);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadReport();
    return () => controller.abort();
  }, [messages.reports.loadError, params.reportId]);

  const selectedTranslation = useMemo(
    () =>
      report?.translations.find(
        (translation) => translation.language_code === displayLanguage,
      ) ?? null,
    [displayLanguage, report],
  );

  const translatedTitle =
    displayLanguage === report?.report_language_code
      ? report?.title
      : selectedTranslation?.title;
  const translatedDescription =
    displayLanguage === report?.report_language_code
      ? report?.summary
      : selectedTranslation?.summary;

  async function publishReport() {
    if (!report || publishing) {
      return;
    }
    setPublishing(true);
    setError("");
    setNotice("");
    try {
      const token = await getAccessToken();
      if (!token) {
        setError("Sign in before publishing this report.");
        return;
      }
      if (report.consent !== true) {
        setError("Review and consent are required before publishing.");
        return;
      }
      if (
        report.scope !== "personal" &&
        report.visibility !== "community"
      ) {
        setError("Choose Community visibility before publishing.");
        return;
      }
      const response = await fetch(
        `/api/reports/${encodeURIComponent(report.report_id)}/publish`,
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
        setError("The report could not be published. Please try again.");
        return;
      }
      const publishedAt =
        result &&
        typeof result === "object" &&
        "published_at" in result &&
        typeof result.published_at === "string"
          ? result.published_at
          : new Date().toISOString();
      const publishedVisibility =
        result &&
        typeof result === "object" &&
        "visibility" in result &&
        (result.visibility === "private" || result.visibility === "community")
          ? result.visibility
          : report.visibility;
      setReport((current) =>
        current
          ? {
              ...current,
              publication_status: "PUBLISHED",
              published_at: publishedAt,
              visibility: publishedVisibility,
            }
          : current,
      );
      setNotice("Report published successfully.");
    } catch {
      setError("The report could not be published. Please try again.");
    } finally {
      setPublishing(false);
    }
  }

  if (loading) {
    return (
      <main className="page-shell">
        <p className="center-note">{messages.common.loading}</p>
      </main>
    );
  }

  if (!report) {
    return (
      <main className="page-shell">
        <p className="error-message" role="alert">
          {error || messages.reports.loadError}
        </p>
        <Link className="secondary-button" href="/reports">
          {messages.common.back}
        </Link>
      </main>
    );
  }

  const isPublished =
    report.publication_status === "PUBLISHED";
  const canPublish =
    report.user_id !== null &&
    !isPublished;

  return (
    <main className="page-shell">
      <article className="flow-card report-preview">
        <Link className="text-button" href="/reports">
          {messages.common.back}
        </Link>

        <header className="report-preview-header">
          <p className="discover-category-pill">
            {messages.categories[report.category as keyof typeof messages.categories] ??
              report.category}
          </p>
          <p className={`discover-status ${report.status}`}>
            {isPublished ? "Published" : "Draft"}
          </p>
        </header>

        <h1 className="page-title">
          {report.report_type === "knowledge"
            ? report.knowledge_report?.knowledge_title || translatedTitle || report.title
            : translatedTitle || report.title}
        </h1>
        <p className="page-description">
          {translatedDescription || report.summary}
        </p>

        {report.knowledge_report && (
          <section className="knowledge-report-preview" aria-labelledby="knowledge-report-heading">
            <h2 id="knowledge-report-heading">
              {report.knowledge_report.knowledge_title || "Knowledge Report"}
            </h2>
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

        <details className="original-transcript-details">
          <summary>View original transcript</summary>
          <blockquote className="transcript-quote">
            {report.transcript}
          </blockquote>
        </details>

        {error && (
          <p className="error-message" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="confirmation-message" role="status">
            {notice}
          </p>
        )}

        {canPublish && (
          <button
            className="primary-button"
            type="button"
            onClick={() => void publishReport()}
            disabled={publishing}
          >
            {publishing ? "Publishing…" : "Publish Report"}
          </button>
        )}
        {isPublished && (
          <p className="form-hint" role="status">
            This report is published.
          </p>
        )}
      </article>
    </main>
  );
}
