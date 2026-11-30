"use client";

import Link from "next/link";
import { useLocale } from "@/components/locale-provider";
import { useIdentity } from "@/lib/auth-client";

export function SiteHeader() {
  const { locale, messages, setLocale } = useLocale();
  const { identity } = useIdentity();

  return (
    <header className="site-header">
      <Link className="brand" href="/" aria-label={messages.brand}>
        <span className="brand-mark" aria-hidden="true">
          R
        </span>
        <span className="brand-name">{messages.brand}</span>
        <span className="brand-tagline">{messages.brandTagline}</span>
      </Link>
      <nav className="primary-nav" aria-label="Main navigation">
        <Link href="/discover">{messages.navigation.discover}</Link>
        <Link href="/reports">{messages.navigation.reports}</Link>
        <Link href="/community">{messages.navigation.community}</Link>
        <Link href="/speak?mode=knowledge">{messages.navigation.shareKnowledge}</Link>
        <Link href="/speak">{messages.navigation.speak}</Link>
      </nav>
      <div className="header-actions">
        {identity ? (
          <Link className="header-account" href="/dashboard">Account</Link>
        ) : (
          <Link className="header-account" href="/login">Log in</Link>
        )}
        <button
          className="language-toggle"
          type="button"
          onClick={() => setLocale(locale === "en" ? "hi" : "en")}
          aria-label={messages.switchLanguage}
        >
          {messages.switchLanguage}
        </button>
      </div>
    </header>
  );
}
