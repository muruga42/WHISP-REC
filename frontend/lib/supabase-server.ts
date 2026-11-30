import "server-only";

import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import type { Database } from "@/lib/database.types";
import {
  getSupabasePublicConfig,
  getSupabaseServerConfig,
} from "@/lib/supabase-config";

export async function createSupabaseServerClient() {
  const { url, key, authCookieName } = getSupabaseServerConfig();
  const cookieStore = await cookies();

  return createServerClient<Database>(url, key, {
    cookieOptions: { name: authCookieName },
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, options),
          );
        } catch {
          // Server Components cannot write cookies; proxy.ts refreshes sessions.
        }
      },
    },
  });
}

export function createSupabasePublicClient() {
  const { url, key } = getSupabaseServerConfig();
  return createClient<Database>(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

export function createSupabaseUserClient(accessToken: string) {
  const { url, key } = getSupabaseServerConfig();
  return createClient<Database>(url, key, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
    },
    global: {
      headers: { Authorization: `Bearer ${accessToken}` },
    },
  });
}

export function getBearerToken(request: Request) {
  const match = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return null;
  }
  return match[1].trim() || null;
}
