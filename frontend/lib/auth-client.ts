"use client";

import { useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase-browser";
import type { Identity } from "@/lib/identity";

export function useIdentity() {
  const [identity, setIdentity] = useState<Identity | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const supabase = createSupabaseBrowserClient();

    async function load() {
      const { data } = await supabase.auth.getSession();
      if (!data.session) {
        setIdentity(null);
        setLoading(false);
        return;
      }
      const response = await fetch("/api/identity", {
        headers: { Authorization: `Bearer ${data.session.access_token}` },
        cache: "no-store",
      });
      if (!response.ok) {
        setIdentity(null);
      } else {
        setIdentity((await response.json()) as Identity);
      }
      setLoading(false);
    }

    void load();
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(() => void load());
    return () => subscription.unsubscribe();
  }, []);

  return { identity, loading };
}

export async function getAccessToken() {
  const supabase = createSupabaseBrowserClient();
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? null;
}
