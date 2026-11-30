"use client";

import { createContext, useContext, useEffect, useState } from "react";
import en from "@/messages/en.json";
import hi from "@/messages/hi.json";

export type Locale = "en" | "hi";
export type Messages = typeof en;

const dictionaries = { en, hi } satisfies Record<Locale, Messages>;
const LocaleContext = createContext<{
  locale: Locale;
  messages: Messages;
  setLocale: (locale: Locale) => void;
} | null>(null);

export function LocaleProvider({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>("en");

  useEffect(() => {
    const savedLocale = window.localStorage.getItem("rec-locale");
    if (savedLocale === "hi" || savedLocale === "en") {
      setLocaleState(savedLocale);
    }
  }, []);

  useEffect(() => {
    window.document.documentElement.lang = locale;
    window.localStorage.setItem("rec-locale", locale);
    window.document.title = dictionaries[locale].metaTitle;
    window.document
      .querySelector('meta[name="description"]')
      ?.setAttribute("content", dictionaries[locale].metaDescription);
  }, [locale]);

  function setLocale(nextLocale: Locale) {
    setLocaleState(nextLocale);
  }

  return (
    <LocaleContext.Provider
      value={{ locale, messages: dictionaries[locale], setLocale }}
    >
      {children}
    </LocaleContext.Provider>
  );
}

export function useLocale() {
  const context = useContext(LocaleContext);
  if (!context) {
    throw new Error("useLocale must be used within LocaleProvider");
  }
  return context;
}

export function interpolate(
  template: string,
  values: Record<string, string | number>,
) {
  return template.replace(/\{(\w+)\}/g, (_, key: string) =>
    String(values[key] ?? ""),
  );
}
