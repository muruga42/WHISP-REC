"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import {
  REGISTRATION_DRAFT_KEY,
  USER_CAPABILITIES,
  USER_ROLES,
} from "@/lib/identity";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import { VoiceTextInput } from "@/components/voice-text-input";

export default function RegisterPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [roles, setRoles] = useState<string[]>(["Citizen"]);
  const [capabilities, setCapabilities] = useState<string[]>(["citizen"]);
  const [privacy, setPrivacy] = useState("private");
  const [acceptedTerms, setAcceptedTerms] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [confirmationSent, setConfirmationSent] = useState(false);

  function toggleRole(role: string) {
    setRoles((current) =>
      current.includes(role)
        ? current.filter((item) => item !== role)
        : [...current, role],
    );
  }

  function toggleCapability(capability: string) {
    setCapabilities((current) =>
      current.includes(capability)
        ? current.filter((item) => item !== capability)
        : [...current, capability],
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setConfirmationSent(false);
    if (fullName.trim().length < 2 || fullName.trim().length > 100) {
      setError("Record your full name before creating the account.");
      return;
    }
    const normalizedEmail = email.trim().toLowerCase();
    if (fullName.trim().length < 2) {
      setError("Enter your full name.");
      return;
    }
    if (password.length < 8) {
      setError("Use a password with at least 8 characters.");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match.");
      return;
    }
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error: signupError } = await supabase.auth.signUp({
        email: normalizedEmail,
        password,
        options: {
          data: {
            full_name: fullName.trim(),
            roles,
            capabilities,
            reporting_privacy: privacy,
            accepted_terms: acceptedTerms,
          },
          emailRedirectTo: `${window.location.origin}/auth/callback`,
        },
      });
      if (signupError) {
        const message = signupError.message.toLowerCase();
        if (
          signupError.code === "weak_password" ||
          message.includes("weak") ||
          message.includes("password")
        ) {
          setError("Use a stronger password with at least 8 characters.");
        } else if (
          signupError.code === "user_already_exists" ||
          message.includes("already") ||
          message.includes("registered")
        ) {
          setError("An account already exists with this email.");
        } else if (message.includes("email")) {
          setError("Enter a valid email address.");
        } else {
          setError("We could not create your account.");
        }
        return;
      }

      if (data.session) {
        window.localStorage.setItem(
          REGISTRATION_DRAFT_KEY,
          JSON.stringify({
            fullName: fullName.trim(),
            roles,
            capabilities,
            reportingPrivacy: privacy,
            acceptedTerms: true,
          }),
        );
        router.push("/profile/setup");
      } else {
        setConfirmationSent(true);
      }
    } catch {
      setError("We could not create your account.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="page-shell auth-shell">
      <section className="auth-card">
        <p className="eyebrow">Create account</p>
        <h1 className="card-title">Join Whisp</h1>
        <form className="auth-form" onSubmit={handleSubmit}>
          <VoiceTextInput
            id="full-name"
            label="Full name"
            value={fullName}
            onChange={setFullName}
            maxLength={100}
            required
            translate={false}
            browserDictationOnly
            voiceHint="Speak your full name. Before you sign in, speech is recognized by your browser and is not sent to Sarvam."
          />
          <div className="form-field">
            <label className="field-label" htmlFor="email">Email</label>
            <input id="email" className="text-input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required />
          </div>
          <div className="form-field">
            <label className="field-label" htmlFor="password">Password</label>
            <input id="password" className="text-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} maxLength={72} autoComplete="new-password" required />
          </div>
          <div className="form-field">
            <label className="field-label" htmlFor="confirm-password">Confirm password</label>
            <input id="confirm-password" className="text-input" type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={8} maxLength={72} autoComplete="new-password" required />
          </div>
          <fieldset className="role-field">
            <legend className="field-label">I am a...</legend>
            <div className="role-grid">
              {USER_ROLES.map((role) => (
                <label className={`role-choice${roles.includes(role) ? " selected" : ""}`} key={role}>
                  <input type="checkbox" checked={roles.includes(role)} onChange={() => toggleRole(role)} />
                  {role}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="role-field">
            <legend className="field-label">Your capabilities</legend>
            <p className="form-hint">Choose all that describe how you participate. These are profile labels, not verification or administrative permissions.</p>
            <div className="role-grid">
              {USER_CAPABILITIES.map((capability) => (
                <label className={`role-choice${capabilities.includes(capability) ? " selected" : ""}`} key={capability}>
                  <input
                    type="checkbox"
                    checked={capabilities.includes(capability)}
                    onChange={() => toggleCapability(capability)}
                  />
                  {capability.replaceAll("_", " ")}
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset className="role-field">
            <legend className="field-label">Report identity preference</legend>
            <select className="select-input" value={privacy} onChange={(event) => setPrivacy(event.target.value)}>
              <option value="public">Public</option>
              <option value="private">Private</option>
              <option value="anonymous">Anonymous</option>
            </select>
          </fieldset>
          <label className="consent-row">
            <input type="checkbox" checked={acceptedTerms} onChange={(event) => setAcceptedTerms(event.target.checked)} />
            I accept the Terms and Conditions.
          </label>
          {error && <p className="error-message" role="alert">{error}</p>}
          {confirmationSent && (
            <p className="confirmation-message" role="status">
              Check your email to confirm your account, then finish profile setup.
            </p>
          )}
          <button className="primary-button auth-submit" type="submit" disabled={loading || roles.length === 0 || capabilities.length === 0 || !acceptedTerms}>
            {loading ? "Creating account..." : "Create account"}
          </button>
        </form>
        <p className="auth-footer">Already have an account? <Link href="/login">Log in</Link></p>
      </section>
    </main>
  );
}
