"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocale, interpolate } from "@/components/locale-provider";
import { categoriesByScope } from "@/lib/categories";
import { getAccessToken } from "@/lib/auth-client";
import type { KnowledgeReport } from "@/lib/types";

const pageSize = 20;

type ReportScope = "public" | "personal" | "business" | "knowledge";
type CommunityReport = {
  report_id: string;
  scope: ReportScope;
  title: string;
  description: string;
  category: string;
  location_text: string | null;
  original_language_code: string;
  report_language_code: string;
  publication_status: "PUBLISHED";
  status: string;
  created_at: string;
  published_at: string | null;
  knowledge_report?: KnowledgeReport;
  contributor_label?: string;
  report_type?: "problem" | "knowledge";
};

type ReportFilters = {
  query: string;
  scope: "all" | ReportScope;
  category: string;
  location: string;
  status: "all" | "open" | "in_progress" | "resolved" | "closed";
  sort: "newest" | "oldest";
};

function isCommunityReport(value: unknown): value is CommunityReport {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const report = value as Record<string, unknown>;
  return (
    typeof report.report_id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      report.report_id,
    ) &&
    (report.scope === "public" ||
      report.scope === "knowledge" ||
      report.scope === "personal" ||
      report.scope === "business") &&
    typeof report.title === "string" &&
    typeof report.description === "string" &&
    typeof report.category === "string" &&
    (typeof report.location_text === "string" ||
      report.location_text === null) &&
    typeof report.original_language_code === "string" &&
    typeof report.report_language_code === "string" &&
    report.publication_status === "PUBLISHED" &&
    typeof report.status === "string" &&
    typeof report.created_at === "string" &&
    (typeof report.published_at === "string" ||
      report.published_at === null) &&
    (report.knowledge_report === undefined ||
      (typeof report.knowledge_report === "object" &&
        report.knowledge_report !== null)) &&
    (report.contributor_label === undefined ||
      typeof report.contributor_label === "string") &&
    (report.report_type === undefined ||
      report.report_type === "problem" ||
      report.report_type === "knowledge")
  );
}

function isReportList(value: unknown): value is {
  reports: CommunityReport[];
  total: number;
} {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "reports" in value &&
    Array.isArray(value.reports) &&
    value.reports.every(isCommunityReport) &&
    "total" in value &&
    Number.isInteger(value.total) &&
    Number(value.total) >= value.reports.length
  );
}

async function fetchReportPage(
  filters: ReportFilters,
  offset: number,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    limit: String(pageSize),
    offset: String(offset),
    sort: filters.sort,
  });
  if (filters.query) params.set("q", filters.query);
  if (filters.scope !== "all") params.set("scope", filters.scope);
  if (filters.location) params.set("location", filters.location);
  if (filters.category) params.set("category", filters.category);
  if (filters.status !== "all") params.set("status", filters.status);

  const token = await getAccessToken();
  const response = await fetch(`/api/community-reports?${params}`, {
    signal,
    cache: "no-store",
    headers: token ? { Authorization: `Bearer ${token}` } : undefined,
  });
  if (!response.ok) {
    throw new Error("community_reports_load_failed");
  }
  const result: unknown = await response.json();
  if (!isReportList(result)) {
    throw new Error("invalid_community_reports_response");
  }
  return result;
}

const categories = [...new Set(Object.values(categoriesByScope).flat())];

function scopeFilter(value: string): ReportFilters["scope"] {
  return value === "public" || value === "personal" || value === "business"
    ? value
    : "all";
}

function statusFilter(value: string): ReportFilters["status"] {
  return value === "open" ||
    value === "in_progress" ||
    value === "resolved" ||
    value === "closed"
    ? value
    : "all";
}

function sortFilter(value: string): ReportFilters["sort"] {
  return value === "oldest" ? "oldest" : "newest";
}

export default function CommunityPage() {
  const { locale, messages } = useLocale();
  const [reports, setReports] = useState<CommunityReport[]>([]);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [queryInput, setQueryInput] = useState("");
  const [scopeInput, setScopeInput] = useState<ReportFilters["scope"]>("all");
  const [categoryInput, setCategoryInput] = useState("");
  const [locationInput, setLocationInput] = useState("");
  const [statusInput, setStatusInput] = useState<ReportFilters["status"]>("all");
  const [sortInput, setSortInput] = useState<ReportFilters["sort"]>("newest");
  const [filters, setFilters] = useState<ReportFilters>({
    query: "",
    scope: "all",
    category: "",
    location: "",
    status: "all",
    sort: "newest",
  });
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);
  const requestInFlight = useRef(false);
  const requestGeneration = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    const generation = ++requestGeneration.current;
    requestInFlight.current = false;
    setLoadingMore(false);
    setReports([]);
    setTotal(0);
    setNextOffset(null);
    setLoading(true);
    setError("");

    async function loadInitialReports() {
      try {
        const firstPage = await fetchReportPage(filters, 0, controller.signal);
        setReports(firstPage.reports);
        setTotal(firstPage.total);
        setNextOffset(pageSize < firstPage.total ? pageSize : null);
      } catch {
        if (!controller.signal.aborted) {
          setError(messages.community.loadError);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadInitialReports();
    return () => {
      controller.abort();
      if (requestGeneration.current === generation) {
        requestGeneration.current += 1;
      }
    };
  }, [filters, messages.community.loadError, reloadKey]);

  async function loadMore() {
    if (nextOffset === null || requestInFlight.current) return;

    const offset = nextOffset;
    const generation = requestGeneration.current;
    const controller = new AbortController();
    requestInFlight.current = true;
    setLoadingMore(true);
    setError("");
    try {
      const result = await fetchReportPage(filters, offset, controller.signal);
      if (generation !== requestGeneration.current) return;
      setReports((current) => {
        const knownIds = new Set(current.map((report) => report.report_id));
        return [
          ...current,
          ...result.reports.filter((report) => !knownIds.has(report.report_id)),
        ];
      });
      setNextOffset(
        offset + pageSize < result.total ? offset + pageSize : null,
      );
    } catch {
      if (generation === requestGeneration.current) {
        setError(messages.community.loadError);
      }
    } finally {
      if (generation === requestGeneration.current) {
        requestInFlight.current = false;
        setLoadingMore(false);
      }
    }
  }

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFilters({
      query: queryInput.trim(),
      scope: scopeInput,
      category: categoryInput,
      location: locationInput.trim(),
      status: statusInput,
      sort: sortInput,
    });
  }

  const visibleReports = reports.filter(
    (report) => report.publication_status === "PUBLISHED",
  );
  const dateLocale = locale === "hi" ? "hi-IN" : "en-IN";

  return (
    <main className="page-shell discover-shell">
      <section className="discover-hero">
        <div>
          <h1 className="page-title">{messages.community.title}</h1>
          <p className="page-description discover-description">
            {messages.community.subtitle}
          </p>
        </div>
      </section>

      <form id="community-filter-form" className="discover-filters community-filters" onSubmit={applyFilters}>
        <label>
          <span className="field-label">{messages.community.search}</span>
          <input
            className="text-input"
            type="search"
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            maxLength={120}
          />
        </label>
        <label>
          <span className="field-label">{messages.community.scope}</span>
          <select
            className="select-input"
            value={scopeInput}
            onChange={(event) => setScopeInput(scopeFilter(event.target.value))}
          >
            <option value="all">{messages.community.allScopes}</option>
            <option value="personal">{messages.community.selfScope}</option>
            <option value="public">{messages.community.publicScope}</option>
            <option value="business">{messages.community.businessScope}</option>
          </select>
        </label>
        <label>
          <span className="field-label">{messages.community.category}</span>
          <select
            className="select-input"
            value={categoryInput}
            onChange={(event) => setCategoryInput(event.target.value)}
          >
            <option value="">{messages.community.allCategories}</option>
            {categories.map((category) => (
              <option key={category} value={category}>
                {messages.categories[category as keyof typeof messages.categories] ??
                  category}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="field-label">{messages.community.location}</span>
          <input
            className="text-input"
            type="search"
            value={locationInput}
            onChange={(event) => setLocationInput(event.target.value)}
            maxLength={160}
          />
        </label>
        <label>
          <span className="field-label">{messages.community.status}</span>
          <select
            className="select-input"
            value={statusInput}
            onChange={(event) => setStatusInput(statusFilter(event.target.value))}
          >
            <option value="all">{messages.community.allStatuses}</option>
            <option value="open">{messages.community.openStatus}</option>
            <option value="in_progress">{messages.community.inProgressStatus}</option>
            <option value="resolved">{messages.community.resolvedStatus}</option>
            <option value="closed">{messages.community.closedStatus}</option>
          </select>
        </label>
        <label>
          <span className="field-label">{messages.community.sort}</span>
          <select
            className="select-input"
            value={sortInput}
            onChange={(event) => setSortInput(sortFilter(event.target.value))}
          >
            <option value="newest">{messages.community.newestFirst}</option>
            <option value="oldest">{messages.community.oldestFirst}</option>
          </select>
        </label>
      </form>

      <p className="community-privacy-note">{messages.community.privacyNote}</p>

      <div className="discover-results-heading">
        <p>
          {interpolate(messages.community.reportCount, { count: total })}
        </p>
        <button
          className="primary-button community-apply-filter-button"
          type="submit"
          form="community-filter-form"
        >
          {messages.community.applyFilters}
        </button>
      </div>

      {error && (
        <div className="community-error" role="alert">
          <p className="error-message">{error}</p>
          <button
            className="secondary-button small-button"
            type="button"
            onClick={() => setReloadKey((current) => current + 1)}
          >
            {messages.community.retry}
          </button>
        </div>
      )}

      {loading ? (
        <div className="discover-grid" role="status" aria-label={messages.community.loading}>
          {Array.from({ length: 4 }, (_, index) => (
            <div className="content-card community-skeleton" key={index} aria-hidden="true">
              <span />
              <span />
              <span />
            </div>
          ))}
        </div>
      ) : visibleReports.length === 0 ? (
        <section className="content-card discover-empty">
          <h2>{messages.community.emptyTitle}</h2>
          <p>{messages.community.emptyDescription}</p>
        </section>
      ) : (
        <div className="discover-grid">
          {visibleReports.map((report) => (
            <article
              className="content-card discover-card community-report-card"
              key={report.report_id}
            >
              <div className="discover-card-top">
                <span className="discover-category-pill">
                  {report.report_type === "knowledge"
                    ? "Knowledge"
                    : (messages.categories[report.category as keyof typeof messages.categories] ??
                        report.category)}
                </span>
                <span className="discover-status">
                  {messages.community.published}
                </span>
              </div>
              <h3>
                {report.report_type === "knowledge"
                  ? report.knowledge_report?.knowledge_title || report.title
                  : report.title}
              </h3>
              <p className="community-report-summary">
                {report.knowledge_report?.ai_summary ||
                  report.knowledge_report?.detailed_explanation ||
                  report.description}
              </p>
              {report.knowledge_report?.key_insights &&
                report.knowledge_report.key_insights.length > 0 && (
                  <div className="community-key-insights">
                    <strong>Key insights</strong>
                    <ul>
                      {report.knowledge_report.key_insights.slice(0, 3).map((insight) => (
                        <li key={insight}>{insight}</li>
                      ))}
                    </ul>
                  </div>
                )}
              <div className="discover-card-meta">
                <span>
                  Contributor: {report.contributor_label ?? "Community contributor"}
                </span>
                <span>
                  {report.report_type === "knowledge"
                    ? "Knowledge sharing"
                    : `${messages.community.scopeLabel}: ${messages.community.publicScope}`}
                </span>
                {report.location_text && (
                  <span>
                    {messages.community.locationLabel}: {report.location_text}
                  </span>
                )}
                <span>
                  {messages.community.reportStatus}:{" "}
                  {report.status.replaceAll("_", " ")}
                </span>
                <span>
                  {messages.community.reportedOn}:{" "}
                  {new Date(report.created_at).toLocaleDateString(dateLocale)}
                </span>
                <span>
                  {messages.community.originalLanguage}:{" "}
                  {report.original_language_code}
                </span>
                <span>
                  {messages.community.translatedLanguage}:{" "}
                  {report.report_language_code}
                </span>
              </div>
              <p className="community-report-id">
                {messages.community.reportId}: <code>{report.report_id}</code>
              </p>
              <div className="discover-card-actions">
                <Link
                  className="secondary-button small-button"
                  href={`/reports/${report.report_id}`}
                >
                  {messages.community.viewFullReport}
                </Link>
              </div>
            </article>
          ))}
        </div>
      )}

      {nextOffset !== null && (
        <div className="discover-more">
          <button
            className="secondary-button"
            type="button"
            onClick={() => void loadMore()}
            disabled={loadingMore}
          >
            {loadingMore
              ? messages.community.loadingMore
              : messages.community.loadMore}
          </button>
        </div>
      )}
    </main>
  );
}
