"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { getAccessToken, useIdentity } from "@/lib/auth-client";
import { VoiceTextInput } from "@/components/voice-text-input";

type VerificationRequest = {
  id: string;
  name: string;
  organization_type: "ngo" | "government" | "company";
  description: string;
  website: string | null;
  region: string;
  created_by: string;
  verification_submitted_at: string;
};

type ProviderAuthorization = {
  authorization_id: string;
  organization_id: string | null;
  user_id: string | null;
  provider_role: string;
  scopes: string[];
  categories: string[];
  skills: string[];
  status: string;
};

export default function OrganizationVerificationPage() {
  const router = useRouter();
  const { identity, loading } = useIdentity();
  const [organizations, setOrganizations] = useState<VerificationRequest[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [providers, setProviders] = useState<ProviderAuthorization[]>([]);

  const loadQueue = useCallback(async () => {
    const token = await getAccessToken();
    if (!token) {
      setError("Your session has expired.");
      return;
    }
    const response = await fetch("/api/admin/organizations", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!response.ok) {
      setError("The verification queue could not be loaded.");
      return;
    }
    const body = await response.json();
    setOrganizations(body.organizations);
    const providerResponse = await fetch("/api/admin/provider-authorizations", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (providerResponse.ok) {
      const providerBody = await providerResponse.json();
      setProviders(providerBody.authorizations);
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    if (!identity) {
      router.replace("/login");
      return;
    }
    if (!identity.isAdministrator) {
      router.replace("/dashboard");
      return;
    }
    void loadQueue();
  }, [identity, loading, loadQueue, router]);

  async function review(organizationId: string, decision: "verified" | "rejected") {
    const note = notes[organizationId]?.trim() ?? "";
    if (note.length < 5) {
      setError("Add a review note of at least five characters before deciding.");
      return;
    }
    setBusyId(organizationId);
    setError("");
    setNotice("");
    try {
      const token = await getAccessToken();
      if (!token) {
        setError("Your session has expired.");
        return;
      }
      const response = await fetch(
        `/api/admin/organizations/${encodeURIComponent(organizationId)}/verification`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ decision, note }),
        },
      );
      if (!response.ok) {
        setError("This request could not be reviewed. It may have already been handled.");
        return;
      }
      setNotice(`Organization marked ${decision}.`);
      await loadQueue();
    } catch {
      setError("This request could not be reviewed.");
    } finally {
      setBusyId("");
    }
  }

  async function reviewProvider(
    authorizationId: string,
    decision: "approved" | "rejected" | "revoked",
  ) {
    const note = notes[authorizationId]?.trim() ?? "";
    if (note.length < 5) {
      setError("Add a provider review note of at least five characters.");
      return;
    }
    setBusyId(authorizationId);
    setError("");
    setNotice("");
    try {
      const token = await getAccessToken();
      if (!token) {
        setError("Your session has expired.");
        return;
      }
      const response = await fetch(
        `/api/admin/provider-authorizations/${encodeURIComponent(authorizationId)}/review`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({ decision, note }),
        },
      );
      if (!response.ok) {
        setError("The provider authorization could not be reviewed.");
        return;
      }
      setNotice(`Provider authorization marked ${decision}.`);
      await loadQueue();
    } catch {
      setError("The provider authorization could not be reviewed.");
    } finally {
      setBusyId("");
    }
  }

  if (loading || !identity?.isAdministrator) {
    return <main className="page-shell"><p className="center-note">Loading verification queue...</p></main>;
  }

  return (
    <main className="page-shell admin-shell">
      <section className="dashboard-header">
        <div>
          <p className="eyebrow">Platform administration</p>
          <h1 className="card-title">Organization verification</h1>
          <p className="form-hint">Review organization claims manually. A submission never verifies itself.</p>
        </div>
        <Link className="secondary-button" href="/admin">Back to user management</Link>
      </section>
      {error && <p className="error-message" role="alert">{error}</p>}
      {notice && <p className="confirmation-message" role="status">{notice}</p>}
      {organizations.length === 0 ? (
        <p className="center-note">No organization requests are awaiting review.</p>
      ) : (
        <section className="organization-list">
          {organizations.map((organization) => (
            <article className="content-card verification-card" key={organization.id}>
              <div className="organization-card-heading">
                <h2>{organization.name}</h2>
                <span className="status-pill pending">pending review</span>
              </div>
              <p>{organization.organization_type} · {organization.region}</p>
              <p>{organization.description}</p>
              {organization.website && <p><a href={organization.website} target="_blank" rel="noreferrer">{organization.website}</a></p>}
              <p className="form-hint">Submitted {new Date(organization.verification_submitted_at).toLocaleString()}</p>
              <VoiceTextInput
                id={`review-note-${organization.id}`}
                label="Reviewer note"
                value={notes[organization.id] ?? ""}
                onChange={(value) =>
                  setNotes((current) => ({
                    ...current,
                    [organization.id]: value,
                  }))
                }
                minLength={5}
                maxLength={1000}
                required
              />
              <div className="verification-actions">
                <button className="primary-button" type="button" disabled={busyId === organization.id} onClick={() => void review(organization.id, "verified")}>
                  Verify organization
                </button>
                <button className="secondary-button" type="button" disabled={busyId === organization.id} onClick={() => void review(organization.id, "rejected")}>
                  Reject request
                </button>
              </div>
            </article>
          ))}
        </section>
      )}
      <section className="organization-list" aria-labelledby="provider-authorizations-heading">
        <h2 className="card-title" id="provider-authorizations-heading">
          Provider authorizations
        </h2>
        {providers.length === 0 ? (
          <p className="center-note">No provider authorization requests exist yet.</p>
        ) : (
          providers.map((provider) => (
            <article className="content-card verification-card" key={provider.authorization_id}>
              <div className="organization-card-heading">
                <h3>{provider.provider_role.replaceAll("_", " ")}</h3>
                <span className={`status-pill ${provider.status}`}>{provider.status}</span>
              </div>
              <p>Scopes: {provider.scopes.join(", ") || "all"}</p>
              <p>Categories: {provider.categories.join(", ") || "all"}</p>
              <p>Skills: {provider.skills.join(", ") || "none declared"}</p>
              {provider.status === "pending" && (
                <VoiceTextInput
                  id={`provider-review-note-${provider.authorization_id}`}
                  label="Provider review note"
                  value={notes[provider.authorization_id] ?? ""}
                  onChange={(value) =>
                    setNotes((current) => ({
                      ...current,
                      [provider.authorization_id]: value,
                    }))
                  }
                  minLength={5}
                  maxLength={1000}
                  required
                />
              )}
              {provider.status === "pending" && (
                <div className="verification-actions">
                  <button
                    className="primary-button"
                    type="button"
                    disabled={busyId === provider.authorization_id}
                    onClick={() =>
                      void reviewProvider(provider.authorization_id, "approved")
                    }
                  >
                    Approve provider
                  </button>
                  <button
                    className="secondary-button"
                    type="button"
                    disabled={busyId === provider.authorization_id}
                    onClick={() =>
                      void reviewProvider(provider.authorization_id, "rejected")
                    }
                  >
                    Reject provider
                  </button>
                </div>
              )}
            </article>
          ))
        )}
      </section>
    </main>
  );
}
