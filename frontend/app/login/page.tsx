"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";

function getLoginDestination() {
  const next = new URLSearchParams(window.location.search).get("next");
  return next?.startsWith("/") && !next.startsWith("//") ? next : "/dashboard";
}

export default function LoginPage() {
  const router = useRouter();
  const emailInput = useRef<HTMLInputElement>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [resetLoading, setResetLoading] = useState(false);
  const [resetStatus, setResetStatus] = useState("");

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("auth_error")) {
      setError("The authentication link could not be verified. Request a new link and try again.");
    }
    let active = true;
    const supabase = createSupabaseBrowserClient();
    void supabase.auth.getSession().then(({ data, error: sessionError }) => {
      if (!active) return;
      if (sessionError) {
        setError("Unable to verify your current session. Please try again.");
      } else if (data.session) {
        router.replace(getLoginDestination());
      }
    }).catch(() => {
      if (active) {
        setError("Unable to verify your current session. Please try again.");
      }
    });
    return () => {
      active = false;
    };
  }, [router]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setResetStatus("");
    setLoading(true);
    try {
      const supabase = createSupabaseBrowserClient();
      const { data, error: loginError } = await supabase.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (loginError) {
        if (loginError.code === "email_not_confirmed") {
          setError(
            "Please confirm your email before logging in. Check the confirmation message.",
          );
        } else if (
          loginError.code === "invalid_credentials" ||
          loginError.message === "Invalid login credentials"
        ) {
          setError("Incorrect email or password.");
        } else {
          setError("Unable to log in. Please try again.");
        }
        return;
      }
      if (!data.session) {
        setError("Unable to establish a session. Please try again.");
        return;
      }
      router.push(getLoginDestination());
    } catch {
      setError("Unable to log in.");
    } finally {
      setLoading(false);
    }
  }

  async function forgotPassword() {
    setError("");
    setResetStatus("");
    const normalizedEmail = email.trim().toLowerCase();
    if (!normalizedEmail || !emailInput.current?.checkValidity()) {
      setError("Enter a valid email address.");
      return;
    }

    setResetLoading(true);
    try {
      const redirectTo = new URL("/auth/callback", window.location.origin);
      redirectTo.searchParams.set("next", "/auth/update-password");
      const supabase = createSupabaseBrowserClient();
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(
        normalizedEmail,
        { redirectTo: redirectTo.toString() },
      );
      if (resetError) {
        setError("Password reset could not be requested. Please try again.");
        return;
      }
      setResetStatus(
        "If an account exists for this address, password reset instructions will be sent.",
      );
    } catch {
      setError("Password reset could not be requested. Please try again.");
    } finally {
      setResetLoading(false);
    }
  }

  return (
    <main className="page-shell auth-shell">
      <section className="auth-card">
        <p className="eyebrow">Welcome back</p>
        <h1 className="card-title">Log in</h1>
        <form className="auth-form" onSubmit={handleSubmit}>
          <div className="form-field">
            <label className="field-label" htmlFor="email">Email</label>
            <input
              ref={emailInput}
              id="email"
              className="text-input"
              type="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value);
                setError("");
                setResetStatus("");
              }}
              autoComplete="email"
              required
            />
          </div>
          <div className="form-field">
            <label className="field-label" htmlFor="password">Password</label>
            <input id="password" className="text-input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required />
          </div>
          {error && <p className="error-message" role="alert">{error}</p>}
          <button className="primary-button auth-submit" type="submit" disabled={loading}> {loading ? "Logging in..." : "Log in"} </button>
        </form>
        {resetStatus && <p className="confirmation-message" role="status">{resetStatus}</p>}
        <button className="text-button forgot-button" type="button" onClick={forgotPassword} disabled={resetLoading}>
          {resetLoading ? "Requesting reset..." : "Forgot password?"}
        </button>
        <p className="auth-footer">New to Whisp? <Link href="/register">Create an account</Link></p>
      </section>
    </main>
  );
}
