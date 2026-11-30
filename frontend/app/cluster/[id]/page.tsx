"use client";

import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { useLocale, interpolate } from "@/components/locale-provider";
import { isCategoryForScope, isScope } from "@/lib/categories";
import { getAccessToken } from "@/lib/auth-client";
import type { ClusterDetails } from "@/lib/types";

function isClusterDetails(value: unknown): value is ClusterDetails {
  if (!value || typeof value !== "object" || !("cluster" in value)) {
    return false;
  }
  const details = value as Record<string, unknown>;
  const cluster = details.cluster;
  if (!cluster || typeof cluster !== "object") {
    return false;
  }
  return (
    "id" in cluster &&
    typeof cluster.id === "string" &&
    "scope" in cluster &&
    isScope(cluster.scope) &&
    "category" in cluster &&
    isCategoryForScope(cluster.scope, cluster.category) &&
    "label" in cluster &&
    typeof cluster.label === "string" &&
    "report_count" in cluster &&
    typeof cluster.report_count === "number" &&
    "unique_contributor_count" in cluster &&
    typeof cluster.unique_contributor_count === "number" &&
    "created_at" in cluster &&
    typeof cluster.created_at === "string" &&
    Array.isArray(details.reports) &&
    details.reports.every(
      (report) =>
        report &&
        typeof report === "object" &&
        "summary" in report &&
        typeof report.summary === "string" &&
        "location_text" in report &&
        (typeof report.location_text === "string" ||
          report.location_text === null) &&
        "created_at" in report &&
        typeof report.created_at === "string",
    )
  );
}

export default function ClusterPage() {
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const { locale, messages } = useLocale();
  const [details, setDetails] = useState<ClusterDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    async function loadCluster() {
      try {
        const token = await getAccessToken();
        const response = await fetch(`/api/clusters/${params.id}`, {
          signal: controller.signal,
          headers: token ? { Authorization: `Bearer ${token}` } : undefined,
        });
        if (!response.ok) {
          if (response.status === 503) {
            setError(messages.common.serviceUnavailable);
            return;
          }
          throw new Error("cluster_not_found");
        }
        const result: unknown = await response.json();
        if (!isClusterDetails(result)) {
          throw new Error("invalid_cluster_response");
        }
        setDetails(result);
      } catch {
        if (!controller.signal.aborted) {
          setError(messages.cluster.loadError);
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    }

    void loadCluster();
    return () => controller.abort();
  }, [messages.cluster.loadError, params.id]);

  if (loading) {
    return (
      <main className="page-shell">
        <p className="center-note">{messages.cluster.loading}</p>
      </main>
    );
  }

  if (error || !details) {
    return (
      <main className="page-shell">
        <p className="error-message" role="alert">
          {error || messages.cluster.notFound}
        </p>
        <p className="center-note">
          <Link className="text-button" href="/">
            {messages.cluster.backToSpeak}
          </Link>
        </p>
      </main>
    );
  }

  const { cluster, reports } = details;
  const isPublic = cluster.scope === "public";
  const category = messages.categories[cluster.category];
  const subline = isPublic
    ? cluster.label || messages.cluster.publicAreaPrivate
    : cluster.scope === "personal"
      ? interpolate(messages.cluster.personalSubline, { category })
      : interpolate(messages.cluster.businessSubline, { category });
  const duplicate = searchParams.get("duplicate") === "1";
  const dateLocale = locale === "hi" ? "hi-IN" : "en-IN";
  const solveLabel =
    cluster.scope === "personal"
      ? messages.cluster.solvePersonal
      : messages.cluster.solvePublicBusiness;

  return (
    <main className="page-shell">
      {duplicate && (
        <p className="confirmation-message error-message" role="status">
          {messages.confirm.duplicate}
        </p>
      )}
      <section className="flow-card">
        <p className="eyebrow">{messages.scope[cluster.scope]}</p>
        <h1 className="page-title">
          {interpolate(messages.cluster.headline, {
            contributors: interpolate(messages.cluster.contributors, {
              count: cluster.unique_contributor_count,
            }),
            reports: interpolate(messages.cluster.reports, {
              count: cluster.report_count,
            }),
          })}
        </h1>
        <p className="cluster-subline">{subline}</p>
        <div className="cluster-count" aria-label={messages.cluster.relatedReports}>
          <span>
            <strong>{cluster.unique_contributor_count}</strong>{" "}
            {messages.cluster.contributors.replace("{count}", "").trim()}
          </span>
          <span>
            <strong>{cluster.report_count}</strong>{" "}
            {messages.cluster.reports.replace("{count}", "").trim()}
          </span>
        </div>

        {isPublic && (
          <section className="cluster-section" aria-labelledby="map-title">
            <h2 className="cluster-section-title" id="map-title">
              {messages.cluster.mapTitle}
            </h2>
            <div className="map-placeholder">{messages.cluster.mapPlaceholder}</div>
          </section>
        )}

        <section className="cluster-section" aria-labelledby="related-title">
          <h2 className="cluster-section-title" id="related-title">
            {messages.cluster.relatedReports}
          </h2>
          {reports.length === 0 ? (
            <p className="card-note">{messages.cluster.noRelatedReports}</p>
          ) : (
            reports.map((report, index) => (
              <article className="related-report" key={`${report.created_at}-${index}`}>
                <p>{report.summary}</p>
                <small>
                  {report.location_text && isPublic
                    ? `${report.location_text} · `
                    : ""}
                  {interpolate(messages.cluster.reportDate, {
                    date: new Date(report.created_at).toLocaleDateString(
                      dateLocale,
                    ),
                  })}
                </small>
              </article>
            ))
          )}
        </section>

        <Link
          className="primary-button solve-cta"
          href={`/solve/${cluster.id}`}
        >
          {solveLabel}
        </Link>
      </section>
      <p className="center-note">
        <Link className="text-button" href="/">
          {messages.cluster.backToSpeak}
        </Link>
      </p>
    </main>
  );
}
