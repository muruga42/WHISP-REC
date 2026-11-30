"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useLocale } from "@/components/locale-provider";
import { categoriesByScope } from "@/lib/categories";
import { getAccessToken } from "@/lib/auth-client";
import { sarvamLanguages } from "@/lib/voice";
import { VoiceTextInput } from "@/components/voice-text-input";

type PublicReport = {
  report_id: string;
  title: string;
  summary: string;
  category: string;
  location_text: string | null;
  original_language_code: string;
  report_language_code: string;
  status: string;
  created_at: string;
};

function isPublicReport(value: unknown): value is PublicReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const report = value as Record<string, unknown>;
  return (
    typeof report.report_id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      report.report_id,
    ) &&
    typeof report.title === "string" &&
    typeof report.summary === "string" &&
    typeof report.category === "string" &&
    (typeof report.location_text === "string" ||
      report.location_text === null) &&
    typeof report.original_language_code === "string" &&
    typeof report.report_language_code === "string" &&
    typeof report.status === "string" &&
    typeof report.created_at === "string"
  );
}

function isReportList(value: unknown): value is {
  reports: PublicReport[];
  total: number;
} {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "reports" in value &&
    Array.isArray(value.reports) &&
    value.reports.every(isPublicReport) &&
    "total" in value &&
    Number.isInteger(value.total) &&
    Number(value.total) >= value.reports.length
  );
}

const categories = [...new Set(Object.values(categoriesByScope).flat())];

export default function ReportsPage() {
  const { locale, messages } = useLocale();
  const [reports, setReports] = useState<PublicReport[]>([]);
  const [total, setTotal] = useState(0);
  const [queryInput, setQueryInput] = useState("");
  const [locationInput, setLocationInput] = useState("");
  const [categoryInput, setCategoryInput] = useState("");
  const [languageInput, setLanguageInput] = useState("");
  const [filters, setFilters] = useState({
    query: "",
    location: "",
    category: "",
    language: "",
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function loadReports() {
      setLoading(true);
      setError("");
      const params = new URLSearchParams({ limit: "50", offset: "0" });
      if (filters.query) params.set("q", filters.query);
      if (filters.location) params.set("location", filters.location);
      if (filters.category) params.set("category", filters.category);
      if (filters.language) params.set("language", filters.language);
      try {
        const token = await getAccessToken();
        const response = await fetch(`/api/reports?${params}`, {
          signal: controller.signal,
          cache: "no-store",
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!response.ok) {
          throw new Error("report_discovery_failed");
        }
        const result: unknown = await response.json();
        if (!isReportList(result)) {
          throw new Error("invalid_report_discovery_response");
        }
        setReports(result.reports);
        setTotal(result.total);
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

    void loadReports();
    return () => controller.abort();
  }, [filters, locale, messages.reports.loadError]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({
      query: queryInput.trim(),
      location: locationInput.trim(),
      category: categoryInput,
      language: languageInput,
    });
  }

  const dateLocale = locale === "hi" ? "hi-IN" : "en-IN";

  return (
    <main className="page-shell discover-shell">
      <section className="discover-hero">
        <div>
          <p className="eyebrow">{total} {messages.reports.created}</p>
          <h1 className="page-title">{messages.reports.title}</h1>
          <p className="page-description discover-description">
            {messages.reports.description}
          </p>
        </div>
        <Link className="primary-button" href="/speak">
          {messages.discover.shareProblem}
        </Link>
      </section>

      <form className="discover-filters" onSubmit={applyFilters}>
        <VoiceTextInput
          id="reports-search"
          label={messages.reports.search}
          value={queryInput}
          onChange={setQueryInput}
          maxLength={120}
          translate={false}
          browserDictationOnly
          editable
          voiceHint="Speak a keyword or phrase to search reports."
        />
        <VoiceTextInput
          id="reports-location-search"
          label={messages.reports.location}
          value={locationInput}
          onChange={setLocationInput}
          maxLength={160}
          translate={false}
          browserDictationOnly
          editable
          voiceHint="Speak the location to filter reports."
        />
        <label>
          <span className="field-label">{messages.reports.category}</span>
          <select
            className="select-input"
            value={categoryInput}
            onChange={(event) => setCategoryInput(event.target.value)}
          >
            <option value="">{messages.reports.allCategories}</option>
            {categories.map((category) => (
              <option key={category} value={category}>
                {messages.categories[category as keyof typeof messages.categories] ??
                  category}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="field-label">{messages.reports.language}</span>
          <select
            className="select-input"
            value={languageInput}
            onChange={(event) => setLanguageInput(event.target.value)}
          >
            <option value="">{messages.reports.allLanguages}</option>
            {sarvamLanguages.map((language) => (
              <option key={language.value} value={language.value}>
                {messages.speak.languages[language.label]}
              </option>
            ))}
          </select>
        </label>
        <button className="primary-button discover-filter-button" type="submit">
          {messages.reports.searchButton}
        </button>
      </form>

      {error && <p className="error-message" role="alert">{error}</p>}
      {loading && reports.length === 0 ? (
        <p className="center-note">{messages.common.loading}</p>
      ) : reports.length === 0 && !error ? (
        <section className="content-card discover-empty">
          <p>{messages.reports.empty}</p>
        </section>
      ) : (
        <div className="discover-grid">
          {reports.map((report) => (
            <article className="content-card discover-card" key={report.report_id}>
              <div className="discover-card-top">
                <span className="discover-category-pill">
                  {messages.categories[report.category as keyof typeof messages.categories] ??
                    report.category}
                </span>
                <span className={`discover-status ${report.status}`}>
                  {report.status.replaceAll("_", " ")}
                </span>
              </div>
              <h2>{report.title}</h2>
              <p>{report.summary}</p>
              <div className="discover-card-meta">
                {report.location_text && <span>{report.location_text}</span>}
                <span>{report.original_language_code}</span>
                <span>
                  {new Date(report.created_at).toLocaleDateString(dateLocale)}
                </span>
              </div>
              <div className="discover-card-actions">
                <Link
                  className="secondary-button small-button"
                  href={`/reports/${report.report_id}`}
                >
                  {messages.reports.viewReport}
                </Link>
              </div>
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
