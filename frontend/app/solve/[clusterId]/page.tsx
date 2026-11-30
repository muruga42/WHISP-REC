"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { useLocale } from "@/components/locale-provider";
import { getAccessToken } from "@/lib/auth-client";
import { VoiceTextInput } from "@/components/voice-text-input";

const stages = [
  "discovered",
  "matched",
  "proposed",
  "developed",
  "securityReview",
  "delivered",
] as const;

type Solution = {
  expertise: string;
  approach: string;
  resources: string;
  timeline: string;
  impact: string;
};

const emptySolution: Solution = {
  expertise: "",
  approach: "",
  resources: "",
  timeline: "",
  impact: "",
};

export default function SolvePage() {
  const params = useParams<{ clusterId: string }>();
  const router = useRouter();
  const { messages } = useLocale();
  const [solution, setSolution] = useState(emptySolution);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const key = `whisperflow-solution-draft:${params.clusterId}`;
    const stored = window.sessionStorage.getItem(key);
    if (!stored) return;
    try {
      const value: unknown = JSON.parse(stored);
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const draft = value as Record<string, unknown>;
        if (
          typeof draft.expertise === "string" &&
          typeof draft.approach === "string" &&
          typeof draft.resources === "string" &&
          typeof draft.timeline === "string" &&
          typeof draft.impact === "string"
        ) {
          setSolution({
            expertise: draft.expertise,
            approach: draft.approach,
            resources: draft.resources,
            timeline: draft.timeline,
            impact: draft.impact,
          });
        }
      }
    } catch {
      window.sessionStorage.removeItem(key);
    }
  }, [params.clusterId]);

  function updateSolution<K extends keyof Solution>(
    field: K,
    value: Solution[K],
  ) {
    setSolution((current) => ({ ...current, [field]: value }));
  }

  async function submitSolution(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      solution.expertise.trim().length < 2 ||
      solution.approach.trim().length < 5 ||
      solution.resources.trim().length < 2 ||
      solution.timeline.trim().length < 2 ||
      solution.impact.trim().length < 5
    ) {
      setError("Record expertise, approach, resources, timeline, and expected impact before submitting.");
      return;
    }
    setSaving(true);
    setError("");

    try {
      const token = await getAccessToken();
      if (!token) {
        window.sessionStorage.setItem(
          `whisperflow-solution-draft:${params.clusterId}`,
          JSON.stringify(solution),
        );
        router.push(`/login?next=${encodeURIComponent(`/solve/${params.clusterId}`)}`);
        return;
      }
      const response = await fetch("/api/solutions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          cluster_id: params.clusterId,
          ...solution,
        }),
      });
      if (!response.ok) {
        if (response.status === 401) {
          window.sessionStorage.setItem(
            `whisperflow-solution-draft:${params.clusterId}`,
            JSON.stringify(solution),
          );
          router.push(`/login?next=${encodeURIComponent(`/solve/${params.clusterId}`)}`);
          return;
        }
        if (response.status === 403) {
          const result = (await response.json()) as { error?: string };
          if (result.error === "registration_incomplete") {
            window.sessionStorage.setItem(
              `whisperflow-solution-draft:${params.clusterId}`,
              JSON.stringify(solution),
            );
            router.push(
              `/profile/setup?next=${encodeURIComponent(`/solve/${params.clusterId}`)}`,
            );
            return;
          }
          throw new Error("account_not_authorized");
        }
        if (response.status === 503) {
          setError(messages.common.serviceUnavailable);
          return;
        }
        throw new Error("solution_submission_failed");
      }

      const result = (await response.json()) as {
        status: string;
        stage: string;
      };
      if (result.status !== "proposed" || result.stage !== "discovered") {
        throw new Error("invalid_solution_response");
      }
      setSaved(true);
      window.sessionStorage.removeItem(
        `whisperflow-solution-draft:${params.clusterId}`,
      );
    } catch (error) {
      setError(
        error instanceof Error && error.message === "account_not_authorized"
          ? error.message
          : messages.solve.error,
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="page-shell">
      <section className="flow-card">
        <p className="eyebrow">
          {saved ? messages.solve.proposed : messages.solve.eyebrow}
        </p>
        <h1 className="page-title">{messages.solve.title}</h1>
        <p className="page-description">{messages.solve.description}</p>

        <form className="cluster-section" onSubmit={submitSolution}>
          <VoiceTextInput
            id="expertise"
            label={messages.solve.expertise}
            value={solution.expertise}
            onChange={(value) => updateSolution("expertise", value)}
            maxLength={300}
            required
          />
          <VoiceTextInput
            id="approach"
            label={messages.solve.approach}
            value={solution.approach}
            onChange={(value) => updateSolution("approach", value)}
            minLength={5}
            maxLength={2000}
            required
          />
          <VoiceTextInput
            id="resources"
            label={messages.solve.resources}
            value={solution.resources}
            onChange={(value) => updateSolution("resources", value)}
            maxLength={1000}
            required
          />
          <div className="form-grid">
            <VoiceTextInput
              id="timeline"
              label={messages.solve.timeline}
              value={solution.timeline}
              onChange={(value) => updateSolution("timeline", value)}
              maxLength={200}
              required
            />
            <VoiceTextInput
              id="impact"
              label={messages.solve.impact}
              value={solution.impact}
              onChange={(value) => updateSolution("impact", value)}
              minLength={5}
              maxLength={1000}
              required
            />
          </div>

          {error && (
            <p className="error-message" role="alert">
              {error === "account_not_authorized"
                ? "Your account is not permitted to propose a solution."
                : error}
            </p>
          )}
          {saved && <p className="confirmation-message" role="status">{messages.solve.saved}</p>}

          <button
            className="primary-button"
            type="submit"
            disabled={saving || saved}
          >
            {saving ? messages.solve.submitting : messages.solve.submit}
          </button>
        </form>

        <section className="cluster-section" aria-labelledby="tracker-title">
          <h2 className="cluster-section-title" id="tracker-title">
            {messages.solve.trackerTitle}
          </h2>
          <ol className="tracker">
            {stages.map((stage, index) => (
              <li className={index === 0 ? "active" : ""} key={stage}>
                {messages.solve.stages[stage]}
              </li>
            ))}
          </ol>
        </section>
      </section>
      <p className="center-note">
        <Link className="text-button" href={`/cluster/${params.clusterId}`}>
          {messages.common.back}
        </Link>
      </p>
    </main>
  );
}
