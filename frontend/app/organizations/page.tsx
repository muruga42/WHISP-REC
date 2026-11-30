"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { getAccessToken, useIdentity } from "@/lib/auth-client";
import { VoiceTextInput } from "@/components/voice-text-input";

type Organization = {
  id: string;
  name: string;
  organization_type: "ngo" | "government" | "company";
  description: string;
  website: string | null;
  region: string;
  verification_status: "unverified" | "pending" | "verified" | "rejected";
  verification_submitted_at: string | null;
  verification_reviewed_at: string | null;
  verification_note: string | null;
  member_role: "owner" | "admin" | "member";
  created_at: string;
};

const ORGANIZATION_TYPES = [
  { value: "ngo", label: "NGO" },
  { value: "government", label: "Government" },
  { value: "company", label: "Company" },
] as const;

export default function OrganizationsPage() {
  const router = useRouter();
  const { identity, loading } = useIdentity();
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [name, setName] = useState("");
  const [type, setType] = useState<(typeof ORGANIZATION_TYPES)[number]["value"]>("ngo");
  const [description, setDescription] = useState("");
  const [website, setWebsite] = useState("");
  const [region, setRegion] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadOrganizations() {
    const token = await getAccessToken();
    if (!token) {
      setError("Your session has expired.");
      return;
    }
    const response = await fetch("/api/organizations", {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (!response.ok) {
      setError("Organization profiles could not be loaded.");
      return;
    }
    const body = await response.json();
    setOrganizations(body.organizations);
  }

  useEffect(() => {
    if (!loading && !identity) {
      router.replace("/login");
      return;
    }
    if (identity) void loadOrganizations();
  }, [identity, loading, router]);

  async function createOrganization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    if (
      name.trim().length < 2 ||
      description.trim().length < 20 ||
      region.trim().length < 2 ||
      (website.trim().length > 0 &&
        (website.trim().length < 9 ||
          website.trim().length > 500 ||
          !website.trim().startsWith("https://") ||
          /\s/.test(website.trim())))
    ) {
      setError("Record a valid organization name, description, region, and HTTPS website if provided.");
      return;
    }
    setBusy(true);
    try {
      const token = await getAccessToken();
      if (!token) {
        setError("Your session has expired.");
        return;
      }
      const response = await fetch("/api/organizations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          name,
          organizationType: type,
          description,
          website: website.trim() || null,
          region,
        }),
      });
      if (!response.ok) {
        setError("The organization profile could not be created. Check the fields and try again.");
        return;
      }
      setName("");
      setDescription("");
      setWebsite("");
      setRegion("");
      setNotice("Organization profile created. It is not verified.");
      await loadOrganizations();
    } catch {
      setError("The organization profile could not be created.");
    } finally {
      setBusy(false);
    }
  }

  async function requestProviderAuthorization(organization: Organization) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const token = await getAccessToken();
      if (!token) {
        setError("Your session has expired.");
        return;
      }
      const providerRole =
        organization.organization_type === "government"
          ? "VERIFIED_GOVERNMENT_ORGANIZATION"
          : "VERIFIED_NGO";
      const response = await fetch("/api/provider-authorizations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          providerRole,
          organizationId: organization.id,
          scopes: ["public"],
          categories: [],
          skills: [],
        }),
      });
      if (!response.ok) {
        setError("Provider authorization could not be requested.");
        return;
      }
      setNotice("Provider authorization submitted for administrator review.");
    } catch {
      setError("Provider authorization could not be requested.");
    } finally {
      setBusy(false);
    }
  }

  async function submitForVerification(organizationId: string) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const token = await getAccessToken();
      if (!token) {
        setError("Your session has expired.");
        return;
      }
      const response = await fetch(
        `/api/organizations/${encodeURIComponent(organizationId)}/verification`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${token}` },
        },
      );
      if (!response.ok) {
        setError("Verification could not be requested. Only organization owners and admins can submit it.");
        return;
      }
      setNotice("Verification request submitted for manual review.");
      await loadOrganizations();
    } catch {
      setError("Verification could not be requested.");
    } finally {
      setBusy(false);
    }
  }

  if (loading || !identity) {
    return <main className="page-shell"><p className="center-note">Loading organizations...</p></main>;
  }

  return (
    <main className="page-shell admin-shell">
      <section className="dashboard-header">
        <div>
          <p className="eyebrow">Organization access</p>
          <h1 className="card-title">Organization profiles</h1>
          <p className="form-hint">NGO, government, and company profiles start unverified. A platform administrator must review each request.</p>
        </div>
        <Link className="secondary-button" href="/dashboard">Back to dashboard</Link>
      </section>

      {error && <p className="error-message" role="alert">{error}</p>}
      {notice && <p className="confirmation-message" role="status">{notice}</p>}

      <section className="dashboard-grid">
        <article className="content-card dashboard-card">
          <h2>Create an organization profile</h2>
          <form className="auth-form" onSubmit={createOrganization}>
            <VoiceTextInput
              id="organization-name"
              label="Organization name"
              value={name}
              onChange={setName}
              maxLength={160}
              required
            />
            <label className="field-label" htmlFor="organization-type">Organization type</label>
            <select id="organization-type" className="select-input" value={type} onChange={(event) => setType(event.target.value as typeof type)}>
              {ORGANIZATION_TYPES.map((option) => <option value={option.value} key={option.value}>{option.label}</option>)}
            </select>
            <VoiceTextInput
              id="organization-description"
              label="About the organization"
              value={description}
              onChange={setDescription}
              minLength={20}
              maxLength={2000}
              required
            />
            <VoiceTextInput
              id="organization-website"
              label="Official website (optional, HTTPS)"
              value={website}
              onChange={setWebsite}
              maxLength={500}
              translate={false}
            />
            <VoiceTextInput
              id="organization-region"
              label="Region"
              value={region}
              onChange={setRegion}
              maxLength={160}
              required
            />
            <button className="primary-button auth-submit" type="submit" disabled={busy}>{busy ? "Saving..." : "Create profile"}</button>
          </form>
        </article>

        <article className="content-card dashboard-card">
          <h2>Your organizations</h2>
          {organizations.length === 0 ? (
            <p className="form-hint">No organization profiles are linked to your account yet.</p>
          ) : (
            <div className="organization-list">
              {organizations.map((organization) => (
                <section className="organization-card" key={organization.id}>
                  <div className="organization-card-heading">
                    <h3>{organization.name}</h3>
                    <span className={`status-pill ${organization.verification_status}`}>{organization.verification_status}</span>
                  </div>
                  <p>{organization.organization_type} · {organization.region} · {organization.member_role}</p>
                  <p>{organization.description}</p>
                  {organization.website && <a href={organization.website} target="_blank" rel="noreferrer">{organization.website}</a>}
                  {organization.verification_note && <p className="form-hint">Review note: {organization.verification_note}</p>}
                  {(organization.verification_status === "unverified" || organization.verification_status === "rejected") &&
                    (organization.member_role === "owner" || organization.member_role === "admin") && (
                      <button className="secondary-button" type="button" disabled={busy} onClick={() => void submitForVerification(organization.id)}>
                        Request manual verification
                      </button>
                    )}
                  {organization.verification_status === "verified" &&
                    (organization.member_role === "owner" || organization.member_role === "admin") &&
                    organization.organization_type !== "company" && (
                      <button
                        className="secondary-button"
                        type="button"
                        disabled={busy}
                        onClick={() => void requestProviderAuthorization(organization)}
                      >
                        Request public-provider authorization
                      </button>
                    )}
                </section>
              ))}
            </div>
          )}
        </article>
      </section>
    </main>
  );
}
