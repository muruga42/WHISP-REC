"use client";

import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useState } from "react";
import { getAccessToken, useIdentity } from "@/lib/auth-client";
import { VoiceTextInput } from "@/components/voice-text-input";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import {
  REGISTRATION_DRAFT_KEY,
  USER_CAPABILITIES,
  USER_ROLES,
} from "@/lib/identity";

type RegistrationDraft = {
  fullName: string;
  roles: string[];
  capabilities: string[];
  reportingPrivacy: "public" | "private" | "anonymous";
  acceptedTerms: true;
};

function isRegistrationRole(value: unknown): value is (typeof USER_ROLES)[number] {
  return typeof value === "string" && USER_ROLES.some((role) => role === value);
}

function isRegistrationCapability(
  value: unknown,
): value is (typeof USER_CAPABILITIES)[number] {
  return (
    typeof value === "string" &&
    USER_CAPABILITIES.some((capability) => capability === value)
  );
}

function readRegistrationDraft(): RegistrationDraft | null {
  const stored = window.localStorage.getItem(REGISTRATION_DRAFT_KEY);
  if (!stored) {
    return null;
  }
  try {
    const value: unknown = JSON.parse(stored);
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return null;
    }
    const draft = value as Record<string, unknown>;
    const roles = Array.isArray(draft.roles)
      ? draft.roles.filter(isRegistrationRole)
      : [];
    const capabilities = Array.isArray(draft.capabilities)
      ? draft.capabilities.filter(isRegistrationCapability)
      : ["citizen"];
    if (
      typeof draft.fullName !== "string" ||
      draft.fullName.trim().length < 2 ||
      draft.fullName.trim().length > 100 ||
      roles.length < 1 ||
      !Array.isArray(draft.roles) ||
      roles.length !== draft.roles.length ||
      capabilities.length < 1 ||
      (Array.isArray(draft.capabilities) &&
        capabilities.length !== draft.capabilities.length) ||
      (draft.reportingPrivacy !== "public" &&
        draft.reportingPrivacy !== "private" &&
        draft.reportingPrivacy !== "anonymous") ||
      draft.acceptedTerms !== true
    ) {
      return null;
    }
    return {
      fullName: draft.fullName.trim(),
      roles: [...new Set(roles)],
      capabilities: [...new Set(capabilities)],
      reportingPrivacy: draft.reportingPrivacy,
      acceptedTerms: true,
    };
  } catch {
    return null;
  }
}

export default function ProfileSetupPage() {
  const router = useRouter();
  const { identity, loading } = useIdentity();
  const [fullName, setFullName] = useState("");
  const [bio, setBio] = useState("");
  const [language, setLanguage] = useState<"en" | "hi">("en");
  const [privacy, setPrivacy] = useState<"public" | "private" | "anonymous">("private");
  const [profilePicture, setProfilePicture] = useState<string | null>(null);
  const [profilePicturePath, setProfilePicturePath] = useState<string | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [capabilities, setCapabilities] = useState<string[]>(["citizen"]);
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [hasPendingRegistration, setHasPendingRegistration] = useState<boolean | null>(null);
  const [uploading, setUploading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("registration_error")) {
      setError("Account confirmed, but registration details were not saved. Review your profile and submit again.");
    }
    const registrationDraft = readRegistrationDraft();
    setHasPendingRegistration(registrationDraft !== null);
    if (identity) {
      setFullName(identity.user.fullName);
      setBio(identity.profile.bio ?? "");
      setLanguage(identity.profile.preferredLanguage);
      setPrivacy(identity.profile.reportingPrivacy);
      setProfilePicture(identity.profile.profilePicture);
      setProfilePicturePath(identity.profile.profilePicturePath);
      setRoles(identity.roles.filter((role) => role !== "Administrator"));
      setCapabilities(identity.capabilities);
      setAcceptedTerms(
        identity.user.termsAcceptedAt !== null ||
          registrationDraft?.acceptedTerms === true,
      );
      if (registrationDraft) {
        setFullName(registrationDraft.fullName);
        setPrivacy(registrationDraft.reportingPrivacy);
        setRoles(registrationDraft.roles);
        setCapabilities(registrationDraft.capabilities);
      }
    } else if (registrationDraft) {
      setFullName(registrationDraft.fullName);
      setPrivacy(registrationDraft.reportingPrivacy);
      setRoles(registrationDraft.roles);
      setCapabilities(registrationDraft.capabilities);
      setAcceptedTerms(registrationDraft.acceptedTerms);
    }
  }, [identity]);

  async function uploadPicture(file: File) {
    if (!identity) return;
    setUploading(true);
    setError("");
    try {
      const supabase = createSupabaseBrowserClient();
      const extensions: Record<string, string> = {
        "image/jpeg": "jpg",
        "image/png": "png",
        "image/webp": "webp",
      };
      const extension = extensions[file.type];
      if (!extension || file.size > 2 * 1024 * 1024) {
        setError("Choose a PNG, JPEG, or WebP image up to 2 MB.");
        return;
      }
      const path = `${identity.user.id}/${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await supabase.storage
        .from("profile-pictures")
        .upload(path, file, { upsert: false, contentType: file.type });
      if (uploadError) throw uploadError;
      const { data } = supabase.storage.from("profile-pictures").getPublicUrl(path);
      setProfilePicture(data.publicUrl);
      setProfilePicturePath(path);
    } catch {
      setError("Profile picture upload failed.");
    } finally {
      setUploading(false);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (fullName.trim().length < 2) {
      setError("Record a name with at least two characters before saving.");
      return;
    }
    setSaving(true);
    setError("");
    try {
      const token = await getAccessToken();
      if (!token) {
        setError("Your session has expired.");
        return;
      }
      const localDraft = readRegistrationDraft();
      if (window.localStorage.getItem(REGISTRATION_DRAFT_KEY) && !localDraft) {
        setError("Your registration details could not be loaded. Please contact support.");
        return;
      }
      const registrationDraft =
        localDraft ??
        (identity?.user.termsAcceptedAt === null
          ? {
              fullName,
              roles,
              capabilities,
              reportingPrivacy: privacy,
              acceptedTerms,
            }
          : null);
      if (registrationDraft) {
        if (!registrationDraft.acceptedTerms) {
          setError("Accept the Terms and Conditions to finish registration.");
          return;
        }
        const registrationResponse = await fetch("/api/auth/register", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(registrationDraft),
        });
        if (!registrationResponse.ok) {
          setError("Registration could not be completed. Please try again.");
          return;
        }
        window.localStorage.removeItem(REGISTRATION_DRAFT_KEY);
      }
      const response = await fetch("/api/profile", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          fullName,
          bio,
          preferredLanguage: language,
          reportingPrivacy: privacy,
          profilePicturePath,
          roles,
          capabilities,
        }),
      });
      if (!response.ok) {
        setError("Profile changes could not be saved.");
        return;
      }
      const next = new URLSearchParams(window.location.search).get("next");
      const destination =
        next === "/confirm" ||
        (next !== null &&
          /^\/solve\/[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            next,
          ))
          ? next
          : "/dashboard";
      window.location.assign(destination);
    } catch {
      setError("Profile changes could not be saved.");
    } finally {
      setSaving(false);
    }
  }

  if (loading || hasPendingRegistration === null) {
    return <main className="page-shell"><p className="center-note">Loading profile...</p></main>;
  }
  if (!identity && !hasPendingRegistration) {
    router.replace("/login");
    return null;
  }

  return (
    <main className="page-shell auth-shell">
      <section className="auth-card profile-card">
        <p className="eyebrow">My profile</p>
        <h1 className="card-title">Profile setup</h1>
        <form className="auth-form" onSubmit={save}>
          <div className="profile-picture-row">
            <div className="avatar large">
              {profilePicture ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={profilePicture} alt="Profile" />
              ) : (
                <span>{fullName.slice(0, 1).toUpperCase()}</span>
              )}
            </div>
            <label className="secondary-button upload-button">
              {uploading ? "Uploading..." : "Upload photo"}
              <input type="file" accept="image/png,image/jpeg,image/webp" onChange={(event) => event.target.files?.[0] && void uploadPicture(event.target.files[0])} />
            </label>
          </div>
          <VoiceTextInput
            id="profile-name"
            label="Name"
            value={fullName}
            onChange={setFullName}
            maxLength={100}
            required
          />
          <div className="form-field">
            <label className="field-label" htmlFor="language">Preferred language</label>
            <select id="language" className="select-input" value={language} onChange={(event) => setLanguage(event.target.value as "en" | "hi")}>
              <option value="en">English</option>
              <option value="hi">Hindi</option>
            </select>
          </div>
          <VoiceTextInput
            id="bio"
            label="Bio"
            value={bio}
            onChange={setBio}
            maxLength={500}
          />
          <fieldset className="role-field">
            <legend className="field-label">Assigned roles</legend>
            <div className="role-grid">
              {USER_ROLES.map((role) => (
                <label className={`role-choice${roles.includes(role) ? " selected" : ""}`} key={role}>
                  <input
                    type="checkbox"
                    checked={roles.includes(role)}
                    onChange={() =>
                      setRoles((current) =>
                        current.includes(role)
                          ? current.filter((item) => item !== role)
                          : [...current, role],
                      )
                    }
                  />
                  {role}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="role-field">
            <legend className="field-label">Your capabilities</legend>
            <p className="form-hint">These profile labels describe how you participate. They do not grant administrative or organization-verification access.</p>
            <div className="role-grid">
              {USER_CAPABILITIES.map((capability) => (
                <label className={`role-choice${capabilities.includes(capability) ? " selected" : ""}`} key={capability}>
                  <input
                    type="checkbox"
                    checked={capabilities.includes(capability)}
                    onChange={() =>
                      setCapabilities((current) =>
                        current.includes(capability)
                          ? current.filter((item) => item !== capability)
                          : [...current, capability],
                      )
                    }
                  />
                  {capability.replaceAll("_", " ")}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="form-field">
            <label className="field-label" htmlFor="privacy">Reporting privacy</label>
            <select id="privacy" className="select-input" value={privacy} onChange={(event) => setPrivacy(event.target.value as "public" | "private" | "anonymous")}>
              <option value="public">Public</option>
              <option value="private">Private</option>
              <option value="anonymous">Anonymous</option>
            </select>
          </div>
          {identity?.user.termsAcceptedAt === null && !hasPendingRegistration && (
            <label className="consent-row">
              <input
                type="checkbox"
                checked={acceptedTerms}
                onChange={(event) => setAcceptedTerms(event.target.checked)}
              />
              I accept the Terms and Conditions.
            </label>
          )}
          {error && <p className="error-message" role="alert">{error}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={saving || uploading || capabilities.length === 0}>{saving ? "Saving..." : "Save profile"}</button>
        </form>
      </section>
    </main>
  );
}
