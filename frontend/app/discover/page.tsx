"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { useLocale } from "@/components/locale-provider";
import { categoriesByScope } from "@/lib/categories";
import { VoiceTextInput } from "@/components/voice-text-input";

const pageSize = 24;

type DiscoverableCluster = {
  id: string;
  scope: "public";
  category: string;
  label: string;
  report_count: number;
  unique_contributor_count: number;
  status: "open" | "closed";
  created_at: string;
  updated_at: string;
};

function isDiscoverableCluster(value: unknown): value is DiscoverableCluster {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const cluster = value as Record<string, unknown>;
  return (
    typeof cluster.id === "string" &&
    cluster.scope === "public" &&
    typeof cluster.category === "string" &&
    typeof cluster.label === "string" &&
    Number.isInteger(cluster.report_count) &&
    Number(cluster.report_count) >= 0 &&
    Number.isInteger(cluster.unique_contributor_count) &&
    Number(cluster.unique_contributor_count) >= 0 &&
    (cluster.status === "open" || cluster.status === "closed") &&
    typeof cluster.created_at === "string" &&
    typeof cluster.updated_at === "string"
  );
}

function isDiscoveryResponse(
  value: unknown,
): value is { clusters: DiscoverableCluster[]; total: number } {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    "clusters" in value &&
    Array.isArray(value.clusters) &&
    value.clusters.every(isDiscoverableCluster) &&
    "total" in value &&
    Number.isInteger(value.total) &&
    Number(value.total) >= value.clusters.length
  );
}

export default function DiscoverPage() {
  const { locale, messages } = useLocale();
  const [clusters, setClusters] = useState<DiscoverableCluster[]>([]);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [categoryInput, setCategoryInput] = useState("");
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function loadClusters() {
      setLoading(true);
      setError("");
      const params = new URLSearchParams({
        limit: String(pageSize),
        offset: String(offset),
      });
      if (search) params.set("q", search);
      if (category) params.set("category", category);

      try {
        const response = await fetch(`/api/clusters?${params}`, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!response.ok) {
          throw new Error("discovery_failed");
        }
        const result: unknown = await response.json();
        if (!isDiscoveryResponse(result)) {
          throw new Error("invalid_discovery_response");
        }
        setClusters((current) =>
          offset === 0 ? result.clusters : [...current, ...result.clusters],
        );
        setTotal(result.total);
      } catch {
        if (!controller.signal.aborted) {
          setError(messages.discover.loadError);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadClusters();
    return () => controller.abort();
  }, [category, messages.discover.loadError, offset, search]);

  function applyFilters(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setClusters([]);
    setOffset(0);
    setSearch(searchInput.trim());
    setCategory(categoryInput);
  }

  const dateLocale = locale === "hi" ? "hi-IN" : "en-IN";

  return (
    <main className="page-shell discover-shell">
      <section className="discover-hero">
        <div>
          <p className="eyebrow">{messages.discover.eyebrow}</p>
          <h1 className="page-title">{messages.discover.title}</h1>
          <p className="page-description discover-description">
            {messages.discover.description}
          </p>
        </div>
        <Link className="primary-button" href="/speak">
          {messages.discover.shareProblem}
        </Link>
      </section>

      <section className="discover-stats" aria-label={messages.discover.summary}>
        <div>
          <strong>{total}</strong>
          <span>{messages.discover.challenges}</span>
        </div>
        <div>
          <strong>{clusters.reduce((sum, item) => sum + item.unique_contributor_count, 0)}</strong>
          <span>{messages.discover.contributorsOnPage}</span>
        </div>
        <div>
          <strong>{new Set(clusters.map((item) => item.category)).size}</strong>
          <span>{messages.discover.categoriesOnPage}</span>
        </div>
      </section>

      <form className="discover-filters" onSubmit={applyFilters}>
        <VoiceTextInput
          id="discover-search"
          label={messages.discover.searchLabel}
          value={searchInput}
          onChange={setSearchInput}
          maxLength={80}
          translate={false}
          browserDictationOnly
          editable
          voiceHint="Speak a keyword or phrase to search challenges."
        />
        <label className="discover-category">
          <span className="field-label">{messages.discover.categoryLabel}</span>
          <select
            className="select-input"
            value={categoryInput}
            onChange={(event) => setCategoryInput(event.target.value)}
          >
            <option value="">{messages.discover.allCategories}</option>
            {categoriesByScope.public.map((value) => (
              <option key={value} value={value}>
                {messages.categories[value]}
              </option>
            ))}
          </select>
        </label>
        <button className="primary-button discover-filter-button" type="submit">
          {messages.discover.searchButton}
        </button>
      </form>

      <div className="discover-results-heading">
        <div>
          <h2>{messages.discover.resultsTitle}</h2>
          <p>{messages.discover.resultsNote}</p>
        </div>
        <span className="discover-live-label">{messages.discover.publicOnly}</span>
      </div>

      {error && <p className="error-message" role="alert">{error}</p>}

      {clusters.length === 0 && loading ? (
        <p className="center-note">{messages.common.loading}</p>
      ) : clusters.length === 0 && !error ? (
        <section className="content-card discover-empty">
          <p className="eyebrow">{messages.discover.emptyEyebrow}</p>
          <h2>{messages.discover.emptyTitle}</h2>
          <p>{messages.discover.emptyDescription}</p>
          <Link className="secondary-button" href="/speak">
            {messages.discover.startFirst}
          </Link>
        </section>
      ) : (
        <div className="discover-grid">
          {clusters.map((cluster) => (
            <article className="content-card discover-card" key={cluster.id}>
              <div className="discover-card-top">
                <span className="discover-category-pill">
                  {messages.categories[cluster.category as keyof typeof messages.categories] ??
                    cluster.category}
                </span>
                <span className={`discover-status ${cluster.status}`}>
                  {cluster.status === "open"
                    ? messages.discover.open
                    : messages.discover.closed}
                </span>
              </div>
              <h3>{cluster.label}</h3>
              <div className="discover-card-meta">
                <span>
                  {cluster.unique_contributor_count}{" "}
                  {messages.discover.people}
                </span>
                <span>{cluster.report_count} {messages.discover.reports}</span>
                <span>
                  {new Date(cluster.updated_at).toLocaleDateString(dateLocale)}
                </span>
              </div>
              <div className="discover-card-actions">
                <Link
                  className="secondary-button small-button"
                  href={`/cluster/${cluster.id}`}
                >
                  {messages.discover.viewCommunity}
                </Link>
                <Link
                  className="text-button"
                  href={`/solve/${cluster.id}`}
                >
                  {messages.discover.proposeSolution}
                </Link>
              </div>
            </article>
          ))}
        </div>
      )}

      {clusters.length > 0 && clusters.length < total && (
        <div className="discover-more">
          <button
            className="secondary-button"
            type="button"
            onClick={() => setOffset((current) => current + pageSize)}
            disabled={loading}
          >
            {loading ? messages.discover.loadingMore : messages.discover.loadMore}
          </button>
        </div>
      )}
      <p className="discover-trust-note">{messages.discover.trustNote}</p>
    </main>
  );
}
