"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";

export default function UpdatePasswordPage() {
  const router = useRouter();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (password.length < 8 || password.length > 72) {
      setError("Password must be between 8 and 72 characters.");
      return;
    }
    if (password !== confirmation) {
      setError("Passwords do not match.");
      return;
    }

    setSaving(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { error: updateError } = await supabase.auth.updateUser({ password });
      if (updateError) {
        setError("Your password could not be updated. Request a new reset link.");
        return;
      }
      router.push("/dashboard");
    } catch {
      setError("Your password could not be updated. Request a new reset link.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <main className="page-shell auth-shell">
      <section className="auth-card">
        <p className="eyebrow">Account security</p>
        <h1 className="card-title">Choose a new password</h1>
        <form className="auth-form" onSubmit={submit}>
          <div className="form-field">
            <label className="field-label" htmlFor="new-password">New password</label>
            <input
              id="new-password"
              className="text-input"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={72}
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          <div className="form-field">
            <label className="field-label" htmlFor="confirm-password">Confirm password</label>
            <input
              id="confirm-password"
              className="text-input"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={72}
              required
              value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
            />
          </div>
          {error && <p className="error-message" role="alert">{error}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={saving}>
            {saving ? "Updating..." : "Update password"}
          </button>
        </form>
        <p className="auth-footer"><Link href="/login">Return to login</Link></p>
      </section>
    </main>
  );
}
